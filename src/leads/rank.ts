import type { Lead, Problem, Rank, RankLevel } from '../shared/index.ts';

export interface RankInput {
  problems: Pick<Problem, 'type' | 'severity' | 'title'>[];
  phone?: string | undefined;
  email?: string | undefined;
  websiteStatus: Lead['website']['status'];
  hasContactForm: boolean;
  service: string;
  /** Claude's judgement of how well the problems match the service. Falls back to keywords. */
  fit?: { level: RankLevel; reason: string };
}

const SERVICE_FIT: [RegExp, Problem['type'][]][] = [
  [/web|site|wordpress|shopify|develop|design/i, ['site_down', 'certificate_error', 'not_secure', 'slow_load', 'no_mobile_layout', 'sideways_scroll', 'tiny_text', 'phone_not_tappable', 'no_contact_form', 'broken_links', 'visual_issue', 'no_website_found', 'social_only']],
  [/seo|search|google|marketing|ads?\b/i, ['missing_title', 'missing_description', 'slow_load', 'no_mobile_layout', 'no_address', 'no_hours', 'no_website_found', 'social_only', 'broken_links']],
  [/host|support|maint|security|\bit\b/i, ['site_down', 'certificate_error', 'not_secure', 'slow_load', 'broken_links']],
  [/book|reserv|order|appoint|automat|chat/i, ['no_booking', 'no_contact_form', 'no_phone', 'phone_not_tappable', 'no_hours', 'no_website_found', 'social_only']],
  [/copy|content|writ|photo|brand/i, ['missing_title', 'missing_description', 'no_hours', 'no_address', 'visual_issue', 'no_website_found', 'social_only']],
];

export function keywordFit(service: string, types: Problem['type'][]): { level: RankLevel; reason: string } {
  const match = SERVICE_FIT.filter(([re]) => re.test(service)).flatMap(([, t]) => t);
  if (!match.length) return { level: 'medium', reason: 'We could not tell how closely the problems match your service.' };
  const hits = types.filter((t) => match.includes(t)).length;
  const share = types.length ? hits / types.length : 0;
  return share >= 0.6
    ? { level: 'high', reason: 'Most of the problems match the service you sell.' }
    : share > 0
      ? { level: 'medium', reason: 'Some of the problems match the service you sell.' }
      : { level: 'low', reason: 'The problems do not match the service you sell.' };
}

/** 50 points for problems, 20 for how easy the business is to reach, 30 for fit. */
export function rankLead(input: RankInput): Rank {
  const sorted = [...input.problems].sort((a, b) => b.severity - a.severity);
  // The worst problem counts most, so three small ones cannot outrank a site that does not open.
  const severity = sorted.slice(0, 3).reduce((sum, p, i) => sum + (p.severity / 5) * [30, 12, 8][i]!, 0);
  const ways = [input.phone && 'phone', input.email && 'email', input.hasContactForm && 'contact form'].filter(Boolean) as string[];
  const reach = Math.min(20, ways.length * 10);
  const fit = input.fit ?? keywordFit(input.service, input.problems.map((p) => p.type));
  // No website at all is one problem but covers the whole need.
  const whole = input.websiteStatus === 'none_found' ? 12 : input.websiteStatus === 'social_only' ? 8 : 0;
  const score = Math.min(100, Math.round(severity + whole + reach + { high: 30, medium: 15, low: 0 }[fit.level]));
  const level: RankLevel = score >= 65 ? 'high' : score >= 40 ? 'medium' : 'low';

  const worst = sorted[0];
  const reasons = [
    worst ? `${worst.severity >= 4 ? 'Serious' : worst.severity === 3 ? 'Noticeable' : 'Minor'} problem: ${worst.title}` : 'No problems were found.',
    ways.length ? `Can be reached by ${ways.join(' and ')}.` : 'No public phone, email or contact form was found.',
    fit.reason,
  ];
  return { level, score, reasons };
}
