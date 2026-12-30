import type { CheckName, Evidence, Problem, ProblemType } from './schemas.ts';

interface ProblemRule {
  /** Evidence checks that can support this problem. */
  checks: CheckName[];
  severity: number;
  /** Status the cited evidence must have. Screenshots carry "info". */
  needs: 'problem' | 'info';
  text?: (e: Evidence) => Omit<Problem, 'type' | 'severity' | 'evidenceIds'>;
}

/**
 * One rule per problem type. The wording is a plain-language default: `check <url>` uses it as is,
 * and Claude gets it as a starting point.
 */
export const PROBLEM_RULES: Record<ProblemType, ProblemRule> = {
  site_down: {
    checks: ['reachable'], severity: 5, needs: 'problem',
    text: (e) => ({
      title: 'The website did not open',
      problem: `${e.display} We tried more than once.`,
      why: 'Someone looking for you online may assume the business has closed or call another one instead.',
      fix: 'Ask your website host or whoever looks after the site to find out why it is not loading and bring it back.',
    }),
  },
  certificate_error: {
    checks: ['certificate'], severity: 5, needs: 'problem',
    text: (e) => ({
      title: 'Browsers show a security warning',
      problem: e.display,
      why: 'Visitors may see a full-page warning before your website and turn back.',
      fix: 'Ask your website host to renew or correct the security certificate. Many hosts do this at no extra cost.',
    }),
  },
  not_secure: {
    checks: ['https'], severity: 4, needs: 'problem',
    text: (e) => ({
      title: 'The website is marked "Not secure"',
      problem: e.display,
      why: 'Browsers can show a "Not secure" label next to your address, which may make people unsure about sending their details.',
      fix: 'Ask your website host to turn on a secure connection and send all visitors to it.',
    }),
  },
  slow_load: {
    checks: ['main_content_time', 'performance_score', 'speed_index'], severity: 4, needs: 'problem',
    text: (e) => ({
      title: 'The website is slow to appear on a phone',
      problem: e.display,
      why: 'People on a phone may leave before they see what you offer.',
      fix: 'Shrink large pictures and remove extras the page does not need, then test it again.',
    }),
  },
  no_mobile_layout: {
    checks: ['viewport'], severity: 5, needs: 'problem',
    text: (e) => ({
      title: 'The website is not set up for phones',
      problem: e.display,
      why: 'Visitors on a phone may have to pinch and zoom to read anything.',
      fix: 'Change the site to a layout that adjusts itself to the size of the screen.',
    }),
  },
  sideways_scroll: {
    checks: ['sideways_scroll'], severity: 3, needs: 'problem',
    text: (e) => ({
      title: 'The page slides sideways on a phone',
      problem: e.display,
      why: 'Parts of the page can be cut off, so visitors may miss important information.',
      fix: 'Find the part that is wider than the screen and make it fit.',
    }),
  },
  tiny_text: {
    checks: ['text_size'], severity: 3, needs: 'problem',
    text: (e) => ({
      title: 'Text is very small on a phone',
      problem: e.display,
      why: 'Small text is hard to read, and some visitors may give up.',
      fix: 'Increase the text size on phones so it can be read without zooming.',
    }),
  },
  phone_not_tappable: {
    checks: ['phone_link'], severity: 3, needs: 'problem',
    text: (e) => ({
      title: 'The phone number is not set up to tap and call',
      problem: e.display,
      why: 'On some phones people may have to copy the number by hand, and may not bother.',
      fix: 'Turn the phone number into a link that starts a call when tapped.',
    }),
  },
  no_phone: {
    checks: ['phone_link'], severity: 3, needs: 'problem',
    text: (e) => ({
      title: 'We could not find a phone number',
      problem: e.display,
      why: 'Customers who prefer to call may not be able to reach you.',
      fix: 'Add your phone number to the top of every page as a link that starts a call.',
    }),
  },
  no_contact_form: {
    checks: ['contact_form'], severity: 2, needs: 'problem',
    text: (e) => ({
      title: 'We could not find a contact form',
      problem: e.display,
      why: 'People who visit outside opening hours may have no easy way to ask a question.',
      fix: 'Add a short form that asks for a name, a way to reply and a message.',
    }),
  },
  no_address: {
    checks: ['address'], severity: 2, needs: 'problem',
    text: (e) => ({
      title: 'We could not find your address',
      problem: e.display,
      why: 'New customers may not know where you are or whether you cover their area.',
      fix: 'Add your full address or the area you serve to the bottom of every page.',
    }),
  },
  no_directions: {
    checks: ['directions'], severity: 1, needs: 'problem',
    text: (e) => ({
      title: 'We could not find a map or directions link',
      problem: e.display,
      why: 'Visitors may have to look you up somewhere else to find the way.',
      fix: 'Add a map or a "Get directions" link next to your address.',
    }),
  },
  no_hours: {
    checks: ['opening_hours'], severity: 3, needs: 'problem',
    text: (e) => ({
      title: 'We could not find your opening hours',
      problem: e.display,
      why: 'People may not know when to visit or call, and may choose somewhere that says.',
      fix: 'Add your opening hours as text near your phone number and address.',
    }),
  },
  no_booking: {
    checks: ['booking_link'], severity: 2, needs: 'problem',
    text: (e) => ({
      title: 'We could not find a way to book or order online',
      problem: e.display,
      why: 'Customers who are ready to go ahead may have to wait until you are open.',
      fix: 'Add a clear button that lets people book, order or ask for a time.',
    }),
  },
  broken_links: {
    checks: ['broken_links'], severity: 3, needs: 'problem',
    text: (e) => ({
      title: 'Some links lead nowhere',
      problem: e.display,
      why: 'Visitors who land on an error page may think the site is out of date.',
      fix: 'Update or remove the links that no longer work.',
    }),
  },
  missing_title: {
    checks: ['page_title'], severity: 2, needs: 'problem',
    text: (e) => ({
      title: 'The page has no clear name in search results',
      problem: e.display,
      why: 'Search results may not show clearly who you are, so people may pass over your site.',
      fix: 'Give the home page a name that includes your business name, what you do and your town.',
    }),
  },
  missing_description: {
    checks: ['meta_description'], severity: 1, needs: 'problem',
    text: (e) => ({
      title: 'There is no short summary for search results',
      problem: e.display,
      why: 'Search results may show random text from the page instead of a clear introduction.',
      fix: 'Write one or two sentences that say what you do and where, and add them as the page summary.',
    }),
  },
  visual_issue: { checks: ['screenshot_mobile', 'screenshot_desktop'], severity: 2, needs: 'info' },
  no_website_found: {
    checks: ['website_search'], severity: 5, needs: 'problem',
    text: (e) => ({
      title: "We couldn't find a website",
      problem: e.display,
      why: 'People who search online may not find your services, hours or how to reach you.',
      fix: 'A simple website with the basics can answer those questions.',
    }),
  },
  social_only: {
    checks: ['website_search'], severity: 4, needs: 'problem',
    text: (e) => ({
      title: "We found a social page, but couldn't find a website",
      problem: e.display,
      why: 'People who do not use that social network may not find your services, hours or how to reach you.',
      fix: 'A simple website with the basics can sit alongside your social page.',
    }),
  },
};

/** Severity comes from code and measured values, never from the model. */
export function severityOf(type: ProblemType, cited: Evidence[]): number {
  let severity = PROBLEM_RULES[type].severity;
  const lcp = cited.find((e) => e.check === 'main_content_time');
  if (type === 'slow_load' && typeof lcp?.value === 'number') severity = lcp.value >= 8 ? 5 : lcp.value >= 4 ? 4 : 3;
  const links = cited.find((e) => e.check === 'broken_links');
  if (type === 'broken_links' && typeof links?.value === 'number') severity = links.value >= 3 ? 4 : links.value >= 2 ? 3 : 2;
  return severity;
}

export interface SuggestedProblem extends Problem {}

/** Problems the evidence supports on its own, most serious first. */
export function suggestProblems(evidence: Evidence[]): SuggestedProblem[] {
  const found: SuggestedProblem[] = [];
  const failed = evidence.filter((e) => e.status === 'problem');
  for (const [type, rule] of Object.entries(PROBLEM_RULES) as [ProblemType, ProblemRule][]) {
    if (!rule.text) continue;
    const hits = failed.filter((e) => rule.checks.includes(e.check) && matchesType(type, e));
    const main = rule.checks.map((c) => hits.find((e) => e.check === c)).find(Boolean);
    if (!main) continue;
    const cited = [main, ...hits.filter((e) => e !== main)].slice(0, 3);
    found.push({ type, ...rule.text(main), severity: severityOf(type, cited), evidenceIds: cited.map((e) => e.id) });
  }
  return found.sort((a, b) => b.severity - a.severity);
}

/** Two problem types share one check, so the recorded value decides which one applies. */
export function matchesType(type: ProblemType, e: Evidence): boolean {
  if (type === 'phone_not_tappable') return e.value === 'not_linked';
  if (type === 'no_phone') return e.value === 'not_found';
  if (type === 'no_website_found') return e.value === 'none_found';
  if (type === 'social_only') return e.value === 'social_only';
  return true;
}
