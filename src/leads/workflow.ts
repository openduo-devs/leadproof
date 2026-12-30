/** The steps of a run. The CLI is a thin layer over these functions. */
import { mkdir, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { CheckOptions, CheckResult } from '../checks/website.ts';
import {
  AddedBusinesses, APP, Draft, RuleError, suggestProblems, validateDraft, WebSearchNote,
  type Competitor, type Evidence, type Lead, type Problem, type Run, type WebsiteStatus,
} from '../shared/index.ts';
import { cleanBusinesses, cleanPhone, contactScore, distanceMeters, isBusinessEmail, isDirectoryUrl, isGoogleUrl, isSocialUrl, normalizeUrl } from './clean.ts';
import { ProviderError, type FoundBusiness, type LeadProvider } from './provider.ts';
import { rankLead } from './rank.ts';
import type { SearchLog } from './search-log.ts';
import { now, summarize, type Store } from './store.ts';

/** An expected failure with a message for the person or for Claude. */
export class StepError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StepError';
  }
}

export interface FindSummary {
  place: string | null;
  added: Lead[];
  removed: { duplicates: number; chains: number; closed: number };
  notes: string[];
}

/** More candidates than needed, because some will turn out fine or impossible to check. */
const poolSize = (limit: number): number => Math.min(limit * 3 + 5, 60);

export async function findLeads(store: Store, run: Run, providers: LeadProvider[], tags?: string[]): Promise<FindSummary> {
  const notes: string[] = [];
  const found: FoundBusiness[] = [];
  let place: string | null = null;
  let offline = 0;
  for (const provider of providers) {
    try {
      const result = await provider.search({ city: run.input.city, businessType: run.input.businessType, ...(tags ? { tags } : {}) });
      place ??= result.place;
      found.push(...result.businesses);
      await store.addEvent(run.id, { type: 'businesses_found', count: result.businesses.length, provider: provider.label });
    } catch (err) {
      if (!(err instanceof ProviderError)) throw err;
      if (err.code === 'NO_INTERNET') offline++;
      notes.push(`${provider.label}: ${err.message}`);
      await store.addEvent(run.id, { type: 'progress', message: `${provider.label}: ${err.message}` });
    }
  }
  if (offline === providers.length && !found.length) notes.push('No source could be reached. Businesses can still be added from a web search.');
  if (place) await store.saveRun({ ...(await store.run(run.id)), place });
  const { kept, removed } = cleanBusinesses(found, (await store.leads(run.id)).map(comparable));
  const sorted = kept.sort((a, b) => contactScore(b) - contactScore(a));
  const noSiteOnly = run.input.leadType === 'no_website';
  // Businesses with a listed website cannot be leads in this mode. A few stay as nearby competitors.
  const pool = noSiteOnly
    ? [...sorted.filter((b) => !b.websiteUrl).slice(0, poolSize(run.input.limit)), ...sorted.filter((b) => b.websiteUrl).slice(0, 10)]
    : sorted.slice(0, poolSize(run.input.limit));
  return { place, added: await createLeads(store, run, pool), removed, notes };
}

export async function addBusinesses(store: Store, run: Run, json: unknown, log?: SearchLog): Promise<FindSummary> {
  const parsed = AddedBusinesses.safeParse(json);
  if (!parsed.success) throw new StepError(`The file does not match the expected format:\n${zodLines(parsed.error)}`);
  requireSeen(log, parsed.data.map((b) => b.sourceUrl));
  const google = parsed.data.filter((b) => isGoogleUrl(b.sourceUrl));
  if (google.length) throw new StepError(`Google does not allow its Maps details to be saved. Give another source for: ${google.map((b) => b.name).join(', ')}`);
  const notes: string[] = [];
  const found = parsed.data.map((b): FoundBusiness => {
    const { sourceUrl, websiteUrl, email, phone, ...rest } = b;
    const keepEmail = email && isBusinessEmail(email, b.name, websiteUrl);
    if (email && !keepEmail) notes.push(`${b.name}: the email looked personal and was left out.`);
    const usable = websiteUrl && !isSocialUrl(websiteUrl) && !isDirectoryUrl(websiteUrl) ? websiteUrl : undefined;
    const clean = cleanPhone(phone);
    return {
      ...rest, ...(clean ? { phone: clean } : {}), ...(keepEmail ? { email } : {}),
      ...(usable ? { websiteUrl: usable } : {}),
      ...(websiteUrl && isSocialUrl(websiteUrl) ? { socialUrls: [websiteUrl] } : {}),
      source: { provider: 'web_search', url: sourceUrl, retrievedAt: now() },
    };
  });
  const { kept, removed } = cleanBusinesses(found, (await store.leads(run.id)).map(comparable));
  const room = Math.max(0, 85 - (await store.leads(run.id)).length);
  const added = await createLeads(store, run, kept.slice(0, room));
  await store.addEvent(run.id, { type: 'businesses_found', count: added.length, provider: 'Web search' });
  return { place: null, added, removed, notes };
}

/** Refuses links that no search returned. */
function requireSeen(log: SearchLog | undefined, urls: string[]): void {
  const unseen = log ? urls.filter((u) => !log.hasLink(u)) : [];
  if (unseen.length) throw new StepError(`These links were not in any search result of this run:\n${unseen.join('\n')}\nCopy links exactly from the results. Never write one from memory.`);
}

const comparable = (l: Lead): Pick<FoundBusiness, 'name' | 'phone' | 'location' | 'websiteUrl'> => ({
  name: l.name,
  ...(l.phone ? { phone: l.phone } : {}), ...(l.location ? { location: l.location } : {}),
  ...(l.website.url || l.website.listedUrl ? { websiteUrl: l.website.url ?? l.website.listedUrl! } : {}),
});

async function createLeads(store: Store, run: Run, businesses: FoundBusiness[]): Promise<Lead[]> {
  const used = (await store.leads(run.id)).map((l) => Number(l.id.split('-').at(-1)));
  let next = Math.max(0, ...used) + 1;
  const leads: Lead[] = [];
  for (const b of businesses) {
    leads.push(
      await store.saveLead({
        id: `${run.id}-${String(next++).padStart(2, '0')}`,
        runId: run.id, name: b.name, businessType: run.input.businessType, city: run.input.city,
        ...(b.address ? { address: b.address } : {}), ...(b.phone ? { phone: b.phone } : {}),
        ...(b.email ? { email: b.email } : {}), ...(b.location ? { location: b.location } : {}),
        stage: 'found', sources: [b.source],
        website: { status: 'unknown', searches: [], socialUrls: b.socialUrls ?? [], ...(b.websiteUrl ? { listedUrl: b.websiteUrl } : {}) },
        problems: [], message: '', messageEvidenceIds: [], status: 'not_sent', createdAt: now(), updatedAt: now(),
      }),
    );
  }
  return leads;
}

export interface VerifyInput {
  status: WebsiteStatus;
  url?: string | undefined;
  socialUrls?: string[] | undefined;
  search?: { query: string; found: string; urls: string[] } | undefined;
}

const nextEvidenceNumber = (evidence: Evidence[]): number => Math.max(0, ...evidence.map((e) => Number(e.id.slice(1)))) + 1;

/** Records whether a business has a website. "none_found" and "social_only" need a recorded web search. */
export async function verifyWebsite(store: Store, lead: Lead, input: VerifyInput, log?: SearchLog): Promise<Lead> {
  requireOpen(lead);
  const url = normalizeUrl(input.url) ?? undefined;
  if (input.status === 'has_website') {
    if (!url) throw new StepError('has_website needs --url with the web address.');
    if (isSocialUrl(url)) throw new StepError('That is a social page. Use --status social_only.');
    if (isDirectoryUrl(url)) throw new StepError('That is a listing site, not the business website. Keep looking or use none_found.');
  }
  const searches = [...lead.website.searches];
  if (input.search) {
    const note = WebSearchNote.safeParse(input.search);
    if (!note.success) throw new StepError(`The search details are not valid:\n${zodLines(note.error)}`);
    const missing = log ? note.data.query.split(';').map((q) => q.trim()).filter((q) => q && !log.hasQuery(q)) : [];
    if (missing.length) throw new StepError(`This run made no web search for: ${missing.join(' and ')}. Pass --query with the exact words you searched, with ; between two searches.`);
    requireSeen(log, note.data.urls);
    searches.push(note.data);
  }
  requireSeen(log, (input.socialUrls ?? []).filter((u) => !lead.website.socialUrls.includes(u)));
  const socialUrls = [...new Set([...lead.website.socialUrls, ...(input.socialUrls ?? [])])].filter(isSocialUrl).slice(0, 6);
  if (input.status === 'none_found' || input.status === 'social_only') {
    if (!searches.length) throw new StepError('Search the web for the name and city first, then pass --query, --found and any --result links.');
    if (input.status === 'social_only' && !socialUrls.length) throw new StepError('social_only needs --social with the page address.');
    if (input.status === 'none_found' && socialUrls.length) throw new StepError('A social page is known for this business. Use --status social_only.');
  }
  const verified = await store.saveLead({
    ...lead, stage: 'verified',
    website: { ...lead.website, status: input.status, searches, socialUrls, verifiedAt: now(), ...(url && input.status === 'has_website' ? { url } : {}) },
  });
  if (input.status === 'none_found' || input.status === 'social_only') {
    // Only the search evidence describes this lead now. Ids are never reused.
    const old = await store.evidence(lead.id);
    const first = nextEvidenceNumber(old);
    const display = input.status === 'none_found'
      ? `We searched for the business name and town and couldn't find a website.`
      : `We searched for the business name and town. We found a social page, but couldn't find a website.`;
    await store.saveEvidence(lead.id, searches.map((s, i): Evidence => ({
      id: `E${String(first + i).padStart(2, '0')}`, check: 'website_search', status: 'problem', value: input.status,
      display, method: 'web_search', capturedAt: now(), details: [`Search: ${s.query}`, s.found, ...s.urls, ...socialUrls],
    })));
  }
  await store.addEvent(lead.runId, { type: 'website_verified', leadId: lead.id, name: lead.name, status: input.status });
  return verified;
}

export type Checker = (url: string, options: CheckOptions) => Promise<CheckResult>;

export async function checkLead(store: Store, lead: Lead, checker: Checker, options: Partial<CheckOptions> = {}): Promise<{ lead: Lead; result: CheckResult; suggested: Problem[] }> {
  requireOpen(lead);
  if (lead.website.status !== 'has_website' || !lead.website.url) throw new StepError('Set the website status to has_website with a --url before checking.');
  if ((await store.run(lead.runId)).input.leadType === 'no_website') throw new StepError('This run is only for businesses without a website. Skip this one.');
  const old = await store.evidence(lead.id);
  await store.addEvent(lead.runId, { type: 'check_started', leadId: lead.id, name: lead.name });
  const result = await checker(lead.website.url, { shotsDir: store.shotsDir(lead.id), firstId: nextEvidenceNumber(old), ...options });
  await store.saveEvidence(lead.id, result.evidence);
  // The site's own public contact details fill gaps in the listing.
  const phone = lead.phone ?? cleanPhone(safeDecode(result.phones[0]));
  const email = lead.email ?? result.emails.find((e) => isBusinessEmail(e, lead.name, lead.website.url));
  const saved = await store.saveLead({ ...lead, stage: 'checked', ...(phone ? { phone } : {}), ...(email ? { email } : {}) });
  const suggested = suggestProblems(result.evidence);
  await store.addEvent(lead.runId, {
    type: 'check_finished', leadId: lead.id, name: lead.name,
    problems: result.evidence.filter((e) => e.status === 'problem').length,
    unknown: result.evidence.filter((e) => e.status === 'unknown').length,
  });
  return { lead: saved, result, suggested };
}
const safeDecode = (s: string | undefined): string | undefined => {
  try {
    return s === undefined ? undefined : decodeURIComponent(s);
  } catch {
    return s;
  }
};

export type ReportMaker = (lead: Lead, evidence: Evidence[]) => Promise<void>;

/** Validates a draft, ranks the lead, builds the PDF and only then marks the lead as saved. */
export async function saveDraft(store: Store, lead: Lead, json: unknown, makeReport: ReportMaker): Promise<Lead> {
  if (lead.stage === 'skipped') throw new StepError('This lead was skipped.');
  const run = await store.run(lead.runId);
  const others = await store.leads(lead.runId);
  const savedCount = others.filter((l) => l.stage === 'saved' && l.id !== lead.id).length;
  if (savedCount >= run.input.limit) throw new StepError(`This run already has its ${run.input.limit} leads. Run "finish".`);
  const draft = Draft.safeParse(json);
  if (!draft.success) throw new RuleError(zodLines(draft.error).split('\n'));
  if (run.input.leadType === 'no_website' && draft.data.type !== 'no_website') throw new StepError('This run is only for businesses without a website. Skip this one.');
  const evidence = await store.evidence(lead.id);
  const settings = await store.settings();
  const problems = validateDraft(draft.data, {
    businessName: lead.name, websiteStatus: lead.website.status, evidence,
    ownText: [run.input.service, run.input.city, settings.name, settings.business, settings.service, settings.contact, lead.address ?? ''],
  });
  const d = draft.data;
  const rank = rankLead({
    problems, phone: lead.phone, email: lead.email, websiteStatus: lead.website.status,
    hasContactForm: evidence.some((e) => e.check === 'contact_form' && e.status === 'ok'),
    service: run.input.service, fit: d.fit,
  });
  const base = { ...lead, problems, rank, message: d.message.text, messageEvidenceIds: d.message.evidenceIds };
  const next: Lead = d.type === 'website'
    ? { ...base, fixFirst: d.fixFirst }
    : { ...base, noWebsite: { summary: d.summary, outline: d.outline, competitors: nearbyCompetitors(lead, others) } };
  await makeReport(next, evidence);
  const saved = await store.saveLead({ ...next, stage: 'saved' });
  await store.addEvent(run.id, { type: 'lead_saved', lead: summarize(saved), saved: savedCount + 1, target: run.input.limit });
  return saved;
}

/** Up to three businesses of the same kind with a website, nearest first. Picked by code from recorded sources. */
export function nearbyCompetitors(lead: Lead, others: Lead[]): Competitor[] {
  return others
    .filter((o) => o.id !== lead.id && (o.website.status === 'has_website' || (o.website.status === 'unknown' && o.website.listedUrl)))
    .map((o) => ({
      name: o.name, websiteUrl: o.website.url ?? o.website.listedUrl!, sourceUrl: o.sources[0]!.url,
      ...(lead.location && o.location ? { distanceMeters: distanceMeters(lead.location, o.location) } : {}),
    }))
    .sort((a, b) => (a.distanceMeters ?? Infinity) - (b.distanceMeters ?? Infinity))
    .slice(0, 3);
}

export async function skipLead(store: Store, lead: Lead, reason: string): Promise<Lead> {
  if (lead.stage === 'saved') throw new StepError('This lead is already saved.');
  const skipped = await store.saveLead({ ...lead, stage: 'skipped', skipReason: reason.slice(0, 300) });
  await store.addEvent(lead.runId, { type: 'lead_skipped', leadId: lead.id, name: lead.name, reason: skipped.skipReason! });
  return skipped;
}

export async function finishRun(store: Store, runId: string): Promise<Run> {
  const saved = (await store.leads(runId)).filter((l) => l.stage === 'saved');
  if (!saved.length) return store.finishRun(runId, 'failed', { code: 'NO_LEADS_FOUND', message: 'No leads were found. Try a larger area or a different type of business.' });
  return store.finishRun(runId, 'completed');
}

function requireOpen(lead: Lead): void {
  if (lead.stage === 'saved') throw new StepError('This lead is already saved.');
  if (lead.stage === 'skipped') throw new StepError('This lead was skipped.');
}

/** Reads a JSON file that Claude wrote. It must really be inside this run's work folder, links included. */
export async function readWorkFile(store: Store, runId: string, file: string): Promise<unknown> {
  const work = store.workDir(runId);
  await mkdir(work, { recursive: true });
  const wanted = path.isAbsolute(file) ? file : path.resolve(store.runDir(runId), file);
  let real: string;
  try {
    real = await realpath(wanted);
  } catch {
    throw new StepError(`File not found: ${file}. Write it to ${work}`);
  }
  if (!real.startsWith((await realpath(work)) + path.sep)) throw new StepError(`Files must be inside ${work}`);
  const text = await readFile(real, 'utf8');
  if (text.length > 200_000) throw new StepError('The file is too large.');
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new StepError(`The file is not valid JSON: ${(err as Error).message}`);
  }
}

export const zodLines = (error: { issues: { path: PropertyKey[]; message: string }[] }): string =>
  error.issues.slice(0, 12).map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('\n');

export const DEFAULT_LIMIT = APP.leads.default;
