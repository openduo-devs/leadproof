/** Commands used by the skill, plus "check-url" and "doctor" for people. */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { GuardError } from '../checks/guard.ts';
import { checkWebsite } from '../checks/website.ts';
import { googleKey, googleSuggestions } from '../leads/google-places.ts';
import { ProviderError } from '../leads/provider.ts';
import { createProviders } from '../leads/providers.ts';
import { readSearchLog } from '../leads/search-log.ts';
import { NotFoundError, Store } from '../leads/store.ts';
import {
  addBusinesses, checkLead, findLeads, finishRun, readWorkFile, saveDraft, skipLead, StepError, verifyWebsite, zodLines, type FindSummary,
} from '../leads/workflow.ts';
import { getHealth } from '../server/health.ts';
import { APP, RuleError, RunInput, WebsiteStatus, type Evidence, type Lead, type Run } from '../shared/index.ts';
import { checkUrlReport } from './check-url.ts';

const store = new Store();
/** Set by the server. A server run may touch only its own run. */
const onlyRun = process.env.APP_RUN_ID;
/** Server runs must prove their searches. */
const searchLog = (runId: string) => (onlyRun ? readSearchLog(store, runId) : undefined);
const print = (value: unknown): void => void process.stdout.write(`${typeof value === 'string' ? value : JSON.stringify(value, null, 1)}\n`);

const HELP = `${APP.name} commands
  start   --city C --type T --service S [--limit N] [--no-website]
                                                         begin a run (not used in server runs)
  info    --run R                                        input, progress and leads of a run
  find    --run R [--tags craft=plumber,shop=trade]      look up businesses in OpenStreetMap
  suggest --run R                                        live Google Maps hints, once per run, needs a key
  add     --run R --file work/add.json                   add businesses found with web search
  verify  --lead L --status has_website --url U
          --lead L --status none_found|social_only --query Q --found F [--result U]... [--social U]...
          --lead L --status unknown [--query Q --found F]
  check   --lead L                                       test the website and list evidence
  save    --lead L --file work/L.json                    validate the draft, rank, write the PDF
  skip    --lead L --reason R                            leave a business out
  finish  --run R                                        close the run and show the ranking
  check-url URL                                          one website, no Claude, with a PDF
  doctor                                                 check that everything is installed`;

const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    run: { type: 'string' }, lead: { type: 'string' }, city: { type: 'string' }, type: { type: 'string' }, service: { type: 'string' },
    limit: { type: 'string' }, tags: { type: 'string' }, file: { type: 'string' }, status: { type: 'string' }, url: { type: 'string' },
    query: { type: 'string' }, found: { type: 'string' }, result: { type: 'string', multiple: true }, social: { type: 'string', multiple: true },
    reason: { type: 'string' }, 'no-website': { type: 'boolean' }, 'skip-speed': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  },
});

const need = (name: 'run' | 'lead' | 'file' | 'status' | 'reason'): string => {
  const value = v[name];
  if (!value) throw new StepError(`--${name} is required.`);
  return value;
};
async function openRun(id: string): Promise<Run> {
  if (onlyRun && id !== onlyRun) throw new StepError(`Only run ${onlyRun} can be used here.`);
  const run = await store.run(id);
  if (run.status !== 'running') throw new StepError(`Run ${id} is already ${run.status}.`);
  return run;
}
async function openLead(): Promise<Lead> {
  const id = need('lead');
  await openRun(id.slice(0, id.lastIndexOf('-')));
  return store.lead(id);
}
const brief = (l: Lead) => ({
  id: l.id, name: l.name, stage: l.stage, address: l.address, phone: l.phone, email: l.email,
  listedWebsite: l.website.listedUrl, social: l.website.socialUrls.length ? l.website.socialUrls : undefined,
  website: l.website.status === 'unknown' ? undefined : `${l.website.status} ${l.website.url ?? ''}`.trim(),
});
const found = (s: FindSummary) => ({ place: s.place, notes: s.notes, removed: s.removed, businesses: s.added.map(brief) });
const evidenceLine = (e: Evidence): string =>
  `${e.id} [${e.status}] ${e.check}: ${e.display}${e.check === 'broken_links' && e.details?.length ? ` Links: ${e.details.join(' ')}` : ''}`;

async function main(command: string | undefined): Promise<void> {
  switch (command) {
    case 'start': {
      if (onlyRun) throw new StepError(`This is a server run. Use --run ${onlyRun}.`);
      const settings = await store.settings();
      const input = RunInput.parse({ city: v.city, businessType: v.type, service: v.service ?? (settings.service || undefined), ...(v.limit ? { limit: Number(v.limit) } : {}), leadType: v['no-website'] ? 'no_website' : 'any' });
      const run = await store.createRun(input, 'terminal');
      return print({ run: run.id, input, folder: store.runDir(run.id), workFolder: store.workDir(run.id), sender: settings });
    }
    case 'info': {
      const run = await openRun(need('run'));
      const leads = await store.leads(run.id);
      return print({
        run: run.id, input: run.input, place: run.place, workFolder: store.workDir(run.id), sender: await store.settings(),
        saved: leads.filter((l) => l.stage === 'saved').length, leads: leads.map(brief),
      });
    }
    case 'find': {
      const run = await openRun(need('run'));
      const tags = v.tags?.split(',').map((t) => t.trim()).filter(Boolean);
      return print(found(await findLeads(store, run, createProviders(store.cacheDir()), tags)));
    }
    case 'suggest': {
      const run = await openRun(need('run'));
      const key = googleKey();
      if (!key) return print('Google Maps is not set up. This is optional, so carry on without it.');
      const used = path.join(store.runDir(run.id), 'google-used.json');
      if (existsSync(used)) throw new StepError('Google Maps was already asked in this run. Carry on without it.');
      await store.write(used, { used: true });
      try {
        const all = await googleSuggestions(run.input, key);
        const list = run.input.leadType === 'no_website' ? all.filter((s) => !s.websiteListed) : all;
        return print({
          source: 'Google Maps',
          rule: 'Hints only. Never copy these details into a file. Search the web for each business and add it with what that search shows.',
          suggestions: list,
        });
      } catch (err) {
        if (err instanceof ProviderError) return print(`Google Maps: ${err.message} Carry on without it.`);
        throw err;
      }
    }
    case 'add': {
      const run = await openRun(need('run'));
      return print(found(await addBusinesses(store, run, await readWorkFile(store, run.id, need('file')), searchLog(run.id))));
    }
    case 'verify': {
      const lead = await openLead();
      const status = WebsiteStatus.safeParse(need('status'));
      if (!status.success) throw new StepError(`--status must be one of ${WebsiteStatus.options.join(', ')}.`);
      if (Boolean(v.query) !== Boolean(v.found)) throw new StepError('Pass --query and --found together.');
      const next = await verifyWebsite(store, lead, {
        status: status.data, url: v.url, socialUrls: v.social,
        search: v.query && v.found ? { query: v.query, found: v.found, urls: v.result ?? [] } : undefined,
      }, searchLog(lead.runId));
      return print({ id: next.id, website: next.website, evidence: (await store.evidence(next.id)).map(evidenceLine) });
    }
    case 'check': {
      const lead = await openLead();
      const { lead: next, result, suggested } = await checkLead(store, lead, checkWebsite, { skipLab: v['skip-speed'] ?? false });
      return print({
        id: next.id, name: next.name, phone: next.phone, email: next.email, pagesChecked: result.pages.length,
        evidence: result.evidence.map(evidenceLine),
        screenshotsToRead: result.evidence.filter((e) => e.check.startsWith('screenshot') && e.screenshot).map((e) => `${e.id} ${path.join(store.shotsDir(next.id), e.screenshot!)}`),
        suggestedProblems: suggested.slice(0, 6),
        untrustedPageTitle: result.pageTitle,
      });
    }
    case 'save': {
      const lead = await openLead();
      const { writeReport } = await import('../report/render.ts');
      const saved = await saveDraft(store, lead, await readWorkFile(store, lead.runId, need('file')), (l, e) => writeReport(store, l, e).then(() => {}));
      return print({ saved: saved.id, name: saved.name, rank: saved.rank, report: store.reportPath(saved.id) });
    }
    case 'skip': {
      const lead = await skipLead(store, await openLead(), need('reason'));
      return print({ skipped: lead.id, name: lead.name, reason: lead.skipReason });
    }
    case 'finish': {
      const run = await openRun(need('run'));
      // The server closes its own runs once the Claude process has ended.
      if (onlyRun) await store.write(path.join(store.runDir(run.id), 'finished.json'), { finished: true });
      else await finishRun(store, run.id);
      const detail = await store.runDetail(run.id);
      return print({
        run: run.id, saved: detail.leadCount, skipped: detail.skipped.map((s) => `${s.name}: ${s.reason}`),
        ranking: detail.leads.map((l) => ({ rank: l.rank.level, name: l.name, why: l.rank.reasons[0], report: store.reportPath(l.id) })),
      });
    }
    case 'check-url': {
      const url = positionals[1];
      if (!url) throw new StepError('Usage: npm run check -- https://shop.example.com');
      return checkUrlReport(store, url, { skipLab: v['skip-speed'] ?? false });
    }
    case 'doctor': {
      const h = await getHealth(false);
      for (const [name, item] of [['Node.js', h.node], ['Claude Code', h.claudeInstalled], ['Claude sign-in', h.claudeSignedIn], ['Browser', h.browser], ['Google Maps (optional)', h.googleMaps]] as const)
        print(`${item.ok ? 'ok     ' : item.ok === null ? 'unknown' : 'missing'}  ${name}: ${item.detail}`);
      print(h.ready ? 'Ready. Start with: npm run dev' : 'Not ready yet. Fix the items marked "missing".');
      return;
    }
    default:
      print(HELP);
      if (command && !v.help) process.exitCode = 1;
  }
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => process.exit(143));
try {
  await main(v.help ? undefined : positionals[0]);
} catch (err) {
  const issues = (err as { issues?: unknown }).issues;
  const message =
    err instanceof RuleError || err instanceof StepError || err instanceof NotFoundError || err instanceof GuardError
      ? err.message
      : Array.isArray(issues) ? `Not valid:\n${zodLines(err as Parameters<typeof zodLines>[0])}` : `Unexpected error: ${(err as Error).message}`;
  process.stderr.write(`${message}\n`);
  process.exit(1);
}
