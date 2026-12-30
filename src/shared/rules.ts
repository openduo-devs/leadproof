import { matchesType, PROBLEM_RULES, severityOf } from './problems.ts';
import type { Draft, Evidence, Problem, WebsiteStatus } from './schemas.ts';

/** Thrown when a draft breaks a rule. The list goes back to Claude so it can fix the draft. */
export class RuleError extends Error {
  readonly issues: string[];
  constructor(issues: string[]) {
    super(`Draft rejected:\n- ${issues.join('\n- ')}`);
    this.name = 'RuleError';
    this.issues = issues;
  }
}

export const MAX_MESSAGE_WORDS = 69;

export const countWords = (s: string): number => s.trim().split(/\s+/u).filter(Boolean).length;

const JARGON =
  /\b(lcp|fcp|cls|tbt|seo|ssl|tls|https?|html|css|javascript|viewport|metadata|meta (?:tag|description|title)|responsive(?: design)?|lighthouse|core web vitals|cta|ux|ui|serp|dom|above the fold|bounce rate|conversion(?: rate)?s?|render(?:ing)?|cache|caching|cdn|alt text|schema markup|h1|404|50[0-4])\b/i;
const HARSH =
  /\b(terrible|awful|horrible|embarrass\w*|ugly|pathetic|amateur\w*|unprofessional|disaster|shameful|outdated mess|hack(?:ed|ers?)|sued|lawsuit|losing (?:customers|money|business|sales)|costing you|going out of business)\b/i;
const FAKE_FAMILIAR =
  /\b(big fan|long[- ]?time (?:customer|fan|follower)|i love (?:your|what)|love what you|i'?ve been following|as we discussed|per our (?:chat|conversation|call)|following up|my friend|hope this finds you|i (?:visited|ate at|stopped by|dropped by))\b/i;
const NO_SITE = /\b(?:have no website|has no website|(?:do not|don'?t|does not|doesn'?t) have (?:a|any) website|without a website)\b/i;
const CERTAIN = /\b(?:will|won'?t|guarantee[sd]?|definitely|certainly|always lose|must be losing)\b/i;

/** Removes web addresses and names the user or the listing supplied, which may hold numbers or jargon. */
const strip = (text: string, names: string[]): string =>
  names.filter(Boolean).reduce((t, n) => t.replaceAll(n, ' '), text.replace(/https?:\/\/\S+/g, ' '));

/** Wording rules shared by reports and messages. */
export function lintText(where: string, original: string, opts: { impact?: boolean; names?: string[] } = {}): string[] {
  const issues: string[] = [];
  const text = strip(original, opts.names ?? []);
  if (/[\u2014\u2015]|\s\u2013\s/u.test(text)) issues.push(`${where}: do not use em dashes`);
  if (/\p{Extended_Pictographic}/u.test(text.replace(/[©®™]/gu, ''))) issues.push(`${where}: do not use emoji`);
  const jargon = JARGON.exec(text);
  if (jargon) issues.push(`${where}: "${jargon[0]}" is jargon, use plain words`);
  const harsh = HARSH.exec(text);
  if (harsh) issues.push(`${where}: "${harsh[0]}" is insulting or scary, describe what was seen instead`);
  if (NO_SITE.test(text))
    issues.push(`${where}: say "we couldn't find a website", not that there is no website`);
  if (opts.impact) {
    const certain = CERTAIN.exec(text);
    if (certain) issues.push(`${where}: "${certain[0]}" is too certain, say "may"`);
  }
  return issues;
}

/** Every number the cited evidence contains, as written or rounded. */
function numbersIn(evidence: Evidence[]): number[] {
  const text = evidence.flatMap((e) => [e.display, String(e.value ?? ''), ...(e.details ?? [])]).join(' ');
  return extractNumbers(text);
}
const extractNumbers = (s: string): number[] =>
  [...s.matchAll(/\d+(?:[.,]\d+)*/g)].map((m) => {
    const raw = m[0];
    // "1,200" is a thousands separator, "7,4" is a decimal comma
    return Number(/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(raw) ? raw.replaceAll(',', '') : raw.replace(',', '.'));
  });

/** Flags numbers that do not appear in the evidence, so measurements cannot be invented. */
export function lintNumbers(where: string, text: string, cited: Evidence[], names: string[] = []): string[] {
  const known = numbersIn(cited);
  return extractNumbers(strip(text, names))
    .filter((n) => Number.isFinite(n) && !known.some((k) => k === n || Math.round(k) === n))
    .map((n) => `${where}: the number ${n} is not in the evidence you cited`);
}

function checkCitations(where: string, ids: string[], all: Evidence[], issues: string[]): Evidence[] {
  const cited: Evidence[] = [];
  for (const id of ids) {
    const hit = all.find((e) => e.id === id);
    if (!hit) issues.push(`${where}: evidence ${id} does not exist`);
    else if (hit.status === 'unknown') issues.push(`${where}: evidence ${id} is "unknown", so it cannot support a claim`);
    else cited.push(hit);
  }
  return cited;
}

export interface DraftContext {
  businessName: string;
  websiteStatus: WebsiteStatus;
  evidence: Evidence[];
  /** Text from the user, such as their business name, that may hold numbers. */
  ownText?: string[];
}

/** Validates a draft against the evidence and wording rules. Returns problems with severity set by code. */
export function validateDraft(draft: Draft, ctx: DraftContext): Problem[] {
  const issues: string[] = [];
  const names = [ctx.businessName, ...(ctx.ownText ?? [])];
  let problems: Problem[] = [];

  if (draft.type === 'website') {
    if (ctx.websiteStatus !== 'has_website')
      issues.push(`type: this lead's website status is ${ctx.websiteStatus}, so a website draft does not fit`);
    const seen = new Set<string>();
    problems = draft.problems.map((p, i) => {
      const where = `problems[${i}]`;
      if (seen.has(p.type) && p.type !== 'visual_issue') issues.push(`${where}: ${p.type} is listed twice`);
      seen.add(p.type);
      const rule = PROBLEM_RULES[p.type];
      const cited = checkCitations(where, p.evidenceIds, ctx.evidence, issues);
      if (cited.length && !cited.some((e) => rule.checks.includes(e.check) && e.status === rule.needs && matchesType(p.type, e)))
        issues.push(`${where}: none of the cited evidence shows a ${p.type} problem`);
      for (const key of ['title', 'problem', 'why', 'fix'] as const) {
        issues.push(...lintText(`${where}.${key}`, p[key], { impact: key === 'why', names }));
        issues.push(...lintNumbers(`${where}.${key}`, p[key], cited, names));
      }
      return { ...p, severity: severityOf(p.type, cited) };
    });
    issues.push(...lintText('fixFirst', draft.fixFirst, { names }));
    issues.push(...lintNumbers('fixFirst', draft.fixFirst, ctx.evidence, names));
  } else {
    if (ctx.websiteStatus !== 'none_found' && ctx.websiteStatus !== 'social_only')
      issues.push(`type: this lead's website status is ${ctx.websiteStatus}, so a no_website draft does not fit`);
    const search = ctx.evidence.filter((e) => e.check === 'website_search' && e.status === 'problem');
    if (!search.length) issues.push('no website search is recorded for this lead');
    issues.push(...lintText('summary', draft.summary, { impact: true, names }));
    issues.push(...lintNumbers('summary', draft.summary, search, names));
    draft.outline.forEach((o, i) => issues.push(...lintText(`outline[${i}]`, `${o.section}. ${o.purpose}`, { names })));
    const type = ctx.websiteStatus === 'social_only' ? 'social_only' : 'no_website_found';
    const main = search[0];
    const text = main && PROBLEM_RULES[type].text?.(main);
    if (main && text) problems = [{ type, ...text, severity: severityOf(type, search), evidenceIds: search.map((e) => e.id).slice(0, 6) }];
  }

  const cited = checkCitations('message', draft.message.evidenceIds, ctx.evidence, issues);
  issues.push(...lintMessage(draft.message.text, names));
  issues.push(...lintNumbers('message', draft.message.text, cited, names));
  if (issues.length) throw new RuleError(issues);
  return problems;
}

export function lintMessage(text: string, names: string[] = []): string[] {
  const issues = lintText('message', text, { impact: true, names });
  const words = countWords(text);
  if (words > MAX_MESSAGE_WORDS) issues.push(`message: ${words} words, keep it under 70`);
  const fake = FAKE_FAMILIAR.exec(text);
  if (fake) issues.push(`message: "${fake[0]}" sounds like fake familiarity`);
  return issues;
}
