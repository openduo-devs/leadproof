import { describe, expect, it } from 'vitest';
import {
  Draft, Evidence, HttpUrl, LeadId, LeadPatch, PROBLEM_RULES, ProblemType, RuleError, RunId, RunRequest, ScreenshotName, SettingsInput,
  countWords, lintMessage, lintNumbers, lintText, suggestProblems, validateDraft,
  type DraftContext,
} from '../src/shared/index.ts';

const at = '2026-01-01T00:00:00.000Z';
const ev = (id: string, check: Evidence['check'], status: Evidence['status'], value: Evidence['value'], display: string, extra: Partial<Evidence> = {}): Evidence =>
  Evidence.parse({ id, check, status, value, display, method: 'browser', capturedAt: at, ...extra });
const evidence = [
  ev('E01', 'main_content_time', 'problem', 7.4, 'In a lab test, the main content took about 7.4 seconds to appear.'),
  ev('E02', 'viewport', 'unknown', null, 'Not measured.'),
  ev('E03', 'phone_link', 'problem', 'not_linked', 'A phone number is shown as plain text.'),
  ev('E04', 'screenshot_mobile', 'info', 'mobile.jpg', 'How the home page looked on a phone.', { screenshot: 'mobile.jpg' }),
  ev('E05', 'broken_links', 'ok', 0, 'All 9 links we tested worked.'),
];
const ctx: DraftContext = { businessName: 'Studio 54 Hair', websiteStatus: 'has_website', evidence };
const good = {
  type: 'website',
  problems: [{ type: 'slow_load', title: 'Slow on a phone', problem: 'The main content took about 7.4 seconds to appear.', why: 'People may leave before they see your prices.', fix: 'Shrink the large pictures.', evidenceIds: ['E01'] }],
  fixFirst: 'Start with the large pictures on the home page.',
  fit: { level: 'high', reason: 'Speed work is part of the service.' },
  message: { text: 'Hello, I looked at your website on a phone and the main content took about 7 seconds to appear in a test. I made a short report with a fix. Would you like a copy?', evidenceIds: ['E01'] },
};
type Good = typeof good;
const draft = (change: (d: Good) => void = () => {}): Draft => {
  const copy = structuredClone(good);
  change(copy);
  return Draft.parse(copy);
};
const issues = (d: Draft, c: DraftContext = ctx): string => {
  try {
    validateDraft(d, c);
    return '';
  } catch (err) {
    return (err as RuleError).issues.join('\n');
  }
};

describe('evidence rule', () => {
  it('accepts a supported draft and sets severity from the measurement', () => {
    expect(validateDraft(draft(), ctx)[0]?.severity).toBe(4);
  });
  it('rejects ids that do not exist, in problems and in the message', () => {
    expect(issues(draft((d) => { d.problems[0]!.evidenceIds = ['E99']; }))).toContain('evidence E99 does not exist');
    expect(issues(draft((d) => { d.message.evidenceIds = ['E98']; }))).toContain('evidence E98 does not exist');
  });
  it('rejects unknown evidence and evidence for something else', () => {
    expect(issues(draft((d) => { Object.assign(d.problems[0]!, { type: 'no_mobile_layout', evidenceIds: ['E02'] }); }))).toContain('"unknown"');
    expect(issues(draft((d) => { d.problems[0]!.evidenceIds = ['E03']; }))).toContain('none of the cited evidence shows a slow_load problem');
    expect(issues(draft((d) => { Object.assign(d.problems[0]!, { type: 'broken_links', problem: 'Links fail.', evidenceIds: ['E05'] }); }))).toContain('none of the cited evidence');
    expect(issues(draft((d) => { Object.assign(d.problems[0]!, { type: 'no_phone', problem: 'No number.', evidenceIds: ['E03'] }); }))).toContain('no_phone');
  });
  it('requires at least one id', () => {
    expect(() => draft((d) => { d.problems[0]!.evidenceIds = []; })).toThrow();
  });
  it('a visual issue must cite a screenshot', () => {
    const visual = (ids: string[]) => draft((d) => { Object.assign(d.problems[0]!, { type: 'visual_issue', problem: 'The menu covers the first picture.', evidenceIds: ids }); });
    expect(issues(visual(['E04']))).toBe('');
    expect(issues(visual(['E01']))).toContain('visual_issue');
  });
  it('rejects numbers that are not in the evidence', () => {
    expect(issues(draft((d) => { d.problems[0]!.problem = 'It took 12 seconds.'; }))).toContain('the number 12');
    expect(issues(draft((d) => { d.problems[0]!.why = 'You may miss 40% of visitors.'; }))).toContain('the number 40');
    expect(lintNumbers('x', 'Studio 54 Hair took 7,4 or 7 seconds', [evidence[0]!], ['Studio 54 Hair'])).toEqual([]);
  });
  it('website status decides which draft fits', () => {
    expect(issues(draft(), { ...ctx, websiteStatus: 'none_found' })).toContain('does not fit');
  });
  it('a no-website draft needs a recorded search', () => {
    const d = Draft.parse({
      type: 'no_website', summary: "We searched for your name and town and couldn't find a website.",
      outline: [{ section: 'Home', purpose: 'Who you are.' }, { section: 'Services', purpose: 'What you do.' }, { section: 'Contact', purpose: 'How to reach you.' }],
      fit: { level: 'high', reason: 'Matches.' }, message: { text: "Hello, I searched for you and couldn't find a website.", evidenceIds: ['E01'] },
    });
    const search = ev('E01', 'website_search', 'problem', 'none_found', "We couldn't find a website.");
    expect(validateDraft(d, { ...ctx, websiteStatus: 'none_found', evidence: [search] })[0]?.type).toBe('no_website_found');
    expect(issues(d, { ...ctx, websiteStatus: 'none_found', evidence: [] })).toContain('no website search is recorded');
  });
});

describe('wording', () => {
  it.each([
    ['em dash', 'Slow \u2014 very slow'], ['jargon', 'Your LCP is poor'], ['jargon', 'Your site has no SSL'], ['insulting', 'The site looks terrible'],
    ['insulting', 'You are losing customers'], ["couldn't find a website", "You don't have a website"], ["couldn't find a website", 'You have no website'], ['emoji', 'Hello 👋'],
  ])('rejects %s', (kind, text) => {
    expect(lintText('x', text).join()).toContain(kind === 'insulting' ? 'insulting or scary' : kind);
  });
  it('asks for "may" when describing impact', () => {
    expect(lintText('why', 'Visitors will leave.', { impact: true }).join()).toContain('say "may"');
    expect(lintText('why', 'Visitors may leave.', { impact: true })).toEqual([]);
  });
  it('limits messages to under 70 words and blocks fake familiarity', () => {
    expect(countWords('a b  c')).toBe(3);
    expect(lintMessage(Array(69).fill('word').join(' '))).toEqual([]);
    expect(lintMessage(Array(70).fill('word').join(' ')).join()).toContain('70 words');
    expect(lintMessage('I love what you do').join()).toContain('familiarity');
  });
  it('the built-in wording passes its own rules', () => {
    for (const type of ProblemType.options) {
      const rule = PROBLEM_RULES[type];
      const text = rule.text?.(ev('E01', rule.checks[0]!, 'problem', 1, 'Something was seen.'));
      if (!text) continue;
      for (const part of [text.title, text.problem, text.fix]) expect(lintText(type, part)).toEqual([]);
      expect(lintText(type, text.why, { impact: true })).toEqual([]);
    }
  });
  it('suggested problems are ordered and never use unknown evidence', () => {
    const list = suggestProblems(evidence);
    expect(list.map((p) => p.type)).toEqual(['slow_load', 'phone_not_tappable']);
  });
});

describe('schemas', () => {
  it('ids and names cannot hold paths', () => {
    expect(RunId.safeParse('r20260101-abc123').success).toBe(true);
    expect(LeadId.safeParse('r20260101-abc123-01').success).toBe(true);
    for (const bad of ['../x', 'r20260101-abc123/..', 'r20260101-abc123\n']) expect(RunId.safeParse(bad).success, bad).toBe(false);
    for (const bad of ['../a.jpg', 'a/b.jpg', '.jpg', 'a.png', 'a.jpg\0']) expect(ScreenshotName.safeParse(bad).success, bad).toBe(false);
  });
  it('links must be http or https', () => {
    expect(HttpUrl.safeParse('javascript:alert(1)').success).toBe(false);
    expect(HttpUrl.safeParse('https://shop.example.com/').success).toBe(true);
  });
  it('run requests are checked', () => {
    const ok = { city: 'Harborview', businessType: 'cafe', service: 'web design' };
    expect(RunRequest.parse(ok).limit).toBe(10);
    expect(RunRequest.safeParse({ ...ok, limit: 26 }).success).toBe(false);
    expect(RunRequest.safeParse({ ...ok, city: '  ' }).success).toBe(false);
    expect(RunRequest.safeParse({ ...ok, city: 'a\nb' }).success).toBe(false);
    expect(RunRequest.safeParse({ ...ok, extra: 1 }).success).toBe(false);
  });
  it('patches and settings are strict', () => {
    expect(LeadPatch.safeParse({}).success).toBe(false);
    expect(LeadPatch.safeParse({ status: 'sold' }).success).toBe(false);
    expect(LeadPatch.safeParse({ status: 'won' }).success).toBe(true);
    expect(SettingsInput.safeParse({ name: 'A' }).success).toBe(false);
  });
});
