/**
 * Rebuilds fixtures/sample by running the real steps against the local fixture sites.
 * Every business is fictional. Web addresses use example.com and phone numbers use 555 01xx.
 */
import { cp, rm } from 'node:fs/promises';
import path from 'node:path';
import { Guard } from '../src/checks/guard.ts';
import { checkWebsite, type CheckResult } from '../src/checks/website.ts';
import type { FoundBusiness, LeadProvider } from '../src/leads/provider.ts';
import { projectRoot, Store } from '../src/leads/store.ts';
import { checkLead, findLeads, finishRun, saveDraft, skipLead, verifyWebsite, type Checker } from '../src/leads/workflow.ts';
import { writeReport } from '../src/report/render.ts';
import type { Draft, Evidence, Lead, ProblemType } from '../src/shared/index.ts';
import { startSite, type SiteKind } from './sites.tsx';

const out = path.join(projectRoot(), 'fixtures', 'sample');
const store = new Store(path.join(projectRoot(), 'data', 'sample-build'));
await rm(store.dir, { recursive: true, force: true });
await store.saveSettings({ name: 'Robin Vale', business: 'Vale Web Studio', service: 'Websites for local businesses', contact: 'hello@valeweb.example.com, (555) 010-0190' });

let node = 1;
// Coordinates are in the open Atlantic and links use example.com, so no real place is shown.
const biz = (name: string, lat: number, more: Partial<FoundBusiness> = {}): FoundBusiness => ({
  name, location: { lat, lon: -30 }, ...more,
  source: { provider: 'openstreetmap', url: `https://map.example.com/node/${node++}`, retrievedAt: new Date().toISOString(), attribution: '© OpenStreetMap contributors' },
});
const provider = (businesses: FoundBusiness[], city = 'Harborview'): LeadProvider => ({ id: 'sample', label: 'OpenStreetMap', search: async () => ({ place: `${city}, Example County`, businesses }) });
const site = (host: string): string => `https://${host}.example.com/`;

/** Checks a local fixture site but records it under its fictional address. */
const checker = (kind: SiteKind): Checker => async (url, options) => {
  const local = await startSite(kind);
  const guard = new Guard({ allowLoopbackPorts: [local.port], upstream: null });
  try {
    const result = await checkWebsite(local.url, { ...options, guard, onlineProbe: async () => true, retryDelayMs: 50 });
    const text = JSON.stringify(result).replaceAll(local.url, url).replaceAll(local.url.slice(0, -1), url.slice(0, -1));
    const fixed = JSON.parse(text) as CheckResult;
    fixed.evidence = fixed.evidence.filter((e) => e.check !== 'https');
    return fixed;
  } finally {
    await guard.close();
    await local.close();
  }
};
const report = (lead: Lead, evidence: Evidence[]): Promise<void> => writeReport(store, lead, evidence).then(() => {});
const byName = async (runId: string, name: string): Promise<Lead> => (await store.leads(runId)).find((l) => l.name === name)!;
const idOf = (evidence: Evidence[], check: Evidence['check']): string => evidence.find((e) => e.check === check)!.id;

type Words = { type: ProblemType; check: Evidence['check']; title: string; problem: string; why: string; fix: string };
async function website(runId: string, name: string, kind: SiteKind, words: Words[], fixFirst: string, fit: 'high' | 'medium' | 'low', message: string): Promise<void> {
  let lead = await byName(runId, name);
  lead = await verifyWebsite(store, lead, { status: 'has_website', url: lead.website.listedUrl });
  ({ lead } = await checkLead(store, lead, checker(kind)));
  const evidence = await store.evidence(lead.id);
  const draft: Draft = {
    type: 'website', fixFirst, fit: { level: fit, reason: { high: 'The main problems are ones a new website can solve.', medium: 'Some of the problems match a website service.', low: 'Few of the problems match a website service.' }[fit] },
    problems: words.map(({ check, ...w }) => ({ ...w, evidenceIds: [idOf(evidence, check)] })),
    message: { text: message, evidenceIds: [idOf(evidence, words[0]!.check)] },
  };
  await saveDraft(store, lead, draft, report);
  console.log(`saved ${name}`);
}

const first = await store.createRun({ city: 'Harborview', businessType: 'independent shops and trades', service: 'Websites for local businesses', limit: 6 }, 'mock');
await findLeads(store, first, [provider([
  biz('Copper Kettle Plumbing', 10.2, { phone: '(555) 010-0177', address: '4 Quay Road, Harborview', websiteUrl: site('copperkettle') }),
  biz('Old Town Barbers', 10.202, { phone: '(555) 010-0133', address: '31 Market Square, Harborview', websiteUrl: site('oldtownbarbers') }),
  biz('Harborview Bikes', 10.204, { phone: '(555) 010-0155', address: '9 Station Lane, Harborview', websiteUrl: site('harborviewbikes') }),
  biz('Saltmarsh Cafe', 10.206, { address: '1 Shore Walk, Harborview', websiteUrl: site('saltmarshcafe') }),
  biz('Maris Upholstery', 10.203, { phone: '(555) 010-0112', address: '17 Mill Street, Harborview' }),
  biz('Lantern Lane Pottery', 10.205, { email: 'hello@lanternlane.example.com', address: '2 Lantern Lane, Harborview' }),
  biz('Alder & Finch Bakery', 10.201, { phone: '(555) 010-0101', address: '12 Mill Street, Harborview', websiteUrl: site('alderandfinch') }),
  biz('Pier Eight Books', 10.207, { address: '8 Pier Approach, Harborview' }),
])]);
const run1 = first.id;

await website(run1, 'Copper Kettle Plumbing', 'bad-mobile', [
  { type: 'sideways_scroll', check: 'sideways_scroll', title: 'The page slides sideways on a phone', problem: 'The home page is wider than a phone screen, so part of the text about your services is cut off at the edge.', why: 'Someone with a leak may be reading on a phone and could miss what you offer.', fix: 'Make the services panel shrink to fit the screen.' },
  { type: 'phone_not_tappable', check: 'phone_link', title: 'Your phone number does not start a call when tapped', problem: 'The number on the home page is plain text, not a link that starts a call.', why: 'On some phones people may have to copy the number by hand, and may try someone else.', fix: 'Turn the number into a link that starts a call, and put it at the top of the page.' },
  { type: 'tiny_text', check: 'text_size', title: 'Your main introduction is in very small text', problem: 'The paragraph that explains your work is much smaller than the rest of the page on a phone.', why: 'People may skip the part that explains why they should choose you.', fix: 'Use the same comfortable text size across the whole page.' },
], 'Start with the phone number. It is a small change and it makes calling you easier for anyone on a phone.', 'high',
  'Hello, I looked at the Copper Kettle Plumbing website on a phone and noticed the page slides sideways, so part of your services text is cut off. I wrote a short report with pictures and simple fixes. Would you like me to send it over? Robin Vale, Vale Web Studio');

await website(run1, 'Old Town Barbers', 'no-viewport', [
  { type: 'no_mobile_layout', check: 'viewport', title: 'The website is not set up for phones', problem: 'On a phone the whole page is shrunk to fit, so everything looks tiny.', why: 'Visitors may have to pinch and zoom to find your number.', fix: 'Move to a layout that adjusts itself to the size of the screen.' },
  { type: 'no_hours', check: 'opening_hours', title: 'We could not find your opening hours', problem: 'The page says people can walk in any time, but we did not find opening hours.', why: 'People may not know when to come and may choose a barber that says.', fix: 'Add your hours as text next to your phone number.' },
  { type: 'phone_not_tappable', check: 'phone_link', title: 'The phone number is not set up to tap and call', problem: 'Your number is shown as plain text.', why: 'On some phones people may have to copy it by hand.', fix: 'Turn the number into a link that starts a call.' },
], 'Start with a layout that fits phones. The other two changes are easy to include at the same time.', 'high',
  'Hello, I opened the Old Town Barbers website on a phone and the page is shrunk so small that it is hard to read without zooming. I put together a short report with pictures and three simple fixes. Would it be useful if I sent it? Robin Vale, Vale Web Studio');

await website(run1, 'Harborview Bikes', 'broken', [
  { type: 'broken_links', check: 'broken_links', title: 'Three menu links lead to an error page', problem: 'We tested 4 links in your menu and 3 of them opened an error page.', why: 'People who want repairs or hire may think the page is gone and leave.', fix: 'Restore the missing pages or point the links to pages that work.' },
  { type: 'no_hours', check: 'opening_hours', title: 'We could not find your opening hours', problem: 'We did not find opening hours on the pages we checked.', why: 'People may not know when they can bring a bike in.', fix: 'Add your hours near the link to call the workshop.' },
], 'Start with the menu links. They are the first thing people tap.', 'medium',
  'Hello, I was looking at the Harborview Bikes website and found that 3 of the 4 menu links I tested open an error page. I wrote a short report that lists them. Would you like a copy? Robin Vale, Vale Web Studio');

{
  const name = 'Saltmarsh Cafe';
  let lead = await byName(run1, name);
  lead = await verifyWebsite(store, lead, { status: 'has_website', url: lead.website.listedUrl });
  const checked = await checkLead(store, lead, checker('slow'));
  const seconds = checked.result.evidence.find((e) => e.check === 'main_content_time')!;
  await saveDraft(store, checked.lead, {
    type: 'website',
    problems: [
      { type: 'slow_load', title: 'The website is slow to appear on a phone', problem: `In a speed test the main content took about ${seconds.value} seconds to appear.`, why: 'People choosing where to eat may give up before they see your menu.', fix: 'Ask whoever looks after the site to shrink large files and remove extras the page does not need.', evidenceIds: [seconds.id] },
      { type: 'no_phone', title: 'We could not find a phone number', problem: 'We did not find a phone number on the page we checked.', why: 'People who want to ask about a table may not be able to reach you.', fix: 'Add your number at the top of the page as a link that starts a call.', evidenceIds: [idOf(checked.result.evidence, 'phone_link')] },
    ],
    fixFirst: 'Start with the phone number, which is quick to add. Then ask about the loading time.', fit: { level: 'medium', reason: 'Some of the problems match a website service.' },
    message: { text: `Hello, I tested the Saltmarsh Cafe website and the main content took about ${seconds.value} seconds to appear in a phone speed test. I wrote a short report that explains why this can happen and what to do. Would you like a copy? Robin Vale, Vale Web Studio`, evidenceIds: [seconds.id] },
  }, report);
  console.log(`saved ${name}`);
}

const outline = [
  { section: 'Home', purpose: 'What you do, where you are and a photo of your work.' },
  { section: 'Services', purpose: 'The jobs you take on, with a short description of each.' },
  { section: 'Examples', purpose: 'A few pictures of finished work.' },
  { section: 'Contact', purpose: 'Phone number, address, opening hours and a short form.' },
];
{
  let lead = await byName(run1, 'Maris Upholstery');
  lead = await verifyWebsite(store, lead, { status: 'none_found', search: { query: 'Maris Upholstery Harborview', found: 'A map listing with a phone number, and no website of its own.', urls: ['https://directory.example.com/maris-upholstery'] } });
  const [e] = await store.evidence(lead.id);
  await saveDraft(store, lead, {
    type: 'no_website', summary: "We searched for Maris Upholstery in Harborview and couldn't find a website. If you have one, it may be hard for new customers to find too.", outline,
    fit: { level: 'high', reason: 'A first website is exactly what this service offers.' },
    message: { text: "Hello, I searched for Maris Upholstery and found your phone number but couldn't find a website. I wrote a short report on what came up and what a simple site could include. Would you like me to send it? Robin Vale, Vale Web Studio", evidenceIds: [e!.id] },
  }, report);
  lead = await byName(run1, 'Lantern Lane Pottery');
  lead = await verifyWebsite(store, lead, { status: 'social_only', socialUrls: ['https://www.instagram.com/example'], search: { query: 'Lantern Lane Pottery Harborview', found: 'A social page with recent photos, and no website of its own.', urls: ['https://www.instagram.com/example'] } });
  const [s] = await store.evidence(lead.id);
  await saveDraft(store, lead, {
    type: 'no_website', summary: "We searched for Lantern Lane Pottery in Harborview. We found your social page, but couldn't find a website.",
    outline: [{ section: 'Home', purpose: 'Your pottery, your story and where to find you.' }, { section: 'Classes', purpose: 'Dates, prices and how to book a place.' }, { section: 'Shop', purpose: 'Pieces for sale and how to order.' }, { section: 'Contact', purpose: 'Address, opening hours and a short form.' }],
    fit: { level: 'high', reason: 'A first website is exactly what this service offers.' },
    message: { text: "Hello, I found the Lantern Lane Pottery social page but couldn't find a website with class dates or opening hours. I made a short report with a simple outline of what one could include. Would you like to see it? Robin Vale, Vale Web Studio", evidenceIds: [s!.id] },
  }, report);
}
{
  let lead = await byName(run1, 'Alder & Finch Bakery');
  lead = await verifyWebsite(store, lead, { status: 'has_website', url: lead.website.listedUrl });
  ({ lead } = await checkLead(store, lead, checker('good'), { skipLab: true }));
  await skipLead(store, lead, 'The website works well and no problems were found.');
  await skipLead(store, await byName(run1, 'Pier Eight Books'), 'We could not tell whether this business has a website.');
}
await finishRun(store, run1);
for (const [name, status] of [['Harborview Bikes', 'sent'], ['Old Town Barbers', 'replied'], ['Lantern Lane Pottery', 'won']] as const) {
  await store.saveLead({ ...(await byName(run1, name)), status });
}

// A run that stopped early but kept its lead
const second = await store.createRun({ city: 'Port Ellery', businessType: 'garden care', service: 'Websites for local businesses', limit: 10 }, 'mock');
await findLeads(store, second, [provider([biz('Ellery Garden Care', 10.4, { phone: '(555) 010-0148', address: '22 Orchard Way, Port Ellery', websiteUrl: site('ellerygardens') }), biz('Hedge & Row', 10.41, { websiteUrl: site('hedgeandrow') })], 'Port Ellery')]);
await website(second.id, 'Ellery Garden Care', 'down', [
  { type: 'site_down', check: 'reachable', title: 'The website did not open', problem: 'We tried your website address more than once and it showed an error page instead of your site.', why: 'People looking for you may assume the business has closed.', fix: 'Ask your website host to find out why the site is not loading and bring it back.' },
], 'Contact your website host today and ask why the site shows an error.', 'high',
  'Hello, I tried to open the Ellery Garden Care website and it showed an error page both times. You may already know, but I wrote down what I saw in case it helps. Would you like me to send it? Robin Vale, Vale Web Studio');
await store.finishRun(second.id, 'failed', { code: 'CLAUDE_USAGE_LIMIT', message: 'Your Claude usage limit was reached. Leads saved so far are kept. Try again after it resets.' });

await rm(out, { recursive: true, force: true });
await cp(store.dir, out, { recursive: true });
await rm(store.dir, { recursive: true, force: true });
console.log(`Sample data written to ${out}`);
