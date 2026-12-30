import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { startSite } from '../fixtures/sites.tsx';
import { Guard } from '../src/checks/guard.ts';
import { checkWebsite } from '../src/checks/website.ts';
import { ProviderError, type FoundBusiness, type LeadProvider } from '../src/leads/provider.ts';
import { readSearchLog, recordSearch } from '../src/leads/search-log.ts';
import { projectRoot, Store } from '../src/leads/store.ts';
import { addBusinesses, checkLead, findLeads, finishRun, readWorkFile, saveDraft, skipLead, verifyWebsite, type Checker } from '../src/leads/workflow.ts';
import { countPdfPages, writeReport } from '../src/report/render.ts';
import type { Draft, Lead, Run } from '../src/shared/index.ts';

const dirs: string[] = [];
const tmp = (): string => { const d = mkdtempSync(path.join(os.tmpdir(), 'flow-')); dirs.push(d); return d; };
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const input = { city: 'Harborview', businessType: 'trades', service: 'web design', limit: 2 };
const biz = (name: string, extra: Partial<FoundBusiness> = {}): FoundBusiness => ({
  name, source: { provider: 'openstreetmap', url: `https://www.openstreetmap.org/node/${name.length}`, retrievedAt: '2026-01-01T00:00:00.000Z' }, ...extra,
});
const provider = (businesses: FoundBusiness[]): LeadProvider => ({ id: 'test', label: 'Test', search: async () => ({ place: 'Harborview', businesses }) });
async function setup(businesses: FoundBusiness[]): Promise<{ store: Store; run: Run; leads: Lead[] }> {
  const store = new Store(tmp());
  const run = await store.createRun(input, 'terminal');
  await findLeads(store, run, [provider(businesses)]);
  return { store, run, leads: await store.leads(run.id) };
}
const noReport = async (): Promise<void> => {};
const search = { query: 'Maris Upholstery Harborview', found: 'A map listing and no website of its own.', urls: ['https://directory.example.com/maris'] };
const noSite = (id: string): Draft => ({
  type: 'no_website', summary: "We searched for Maris Upholstery in Harborview and couldn't find a website.",
  outline: ['Services', 'Examples', 'Contact'].map((section) => ({ section, purpose: 'What people look for first.' })),
  fit: { level: 'high', reason: 'A first website is what this service offers.' },
  message: { text: "Hello, I searched for Maris Upholstery and couldn't find a website. I made a short report with a simple outline. Would you like a copy?", evidenceIds: [id] },
});

describe.concurrent('workflow', () => {
  it('finds, checks and saves a lead from a local site, and rejects unsupported claims', async () => {
    const { store, run, leads } = await setup([biz('Copper Kettle', { websiteUrl: 'https://copperkettle.example.com/', phone: '(555) 010-0177' })]);
    const site = await startSite('bad-mobile');
    const guard = new Guard({ allowLoopbackPorts: [site.port], upstream: null });
    const checker: Checker = (_url, o) => checkWebsite(site.url, { ...o, guard, skipLab: true, onlineProbe: async () => true, retryDelayMs: 50 });
    try {
      let lead = leads[0]!;
      await expect(checkLead(store, lead, checker)).rejects.toThrow('Set the website status');
      lead = await verifyWebsite(store, lead, { status: 'has_website', url: 'https://copperkettle.example.com' });
      const checked = await checkLead(store, lead, checker);
      const [first] = checked.suggested;
      const draft = (ids: string[], more: Partial<Draft> = {}): unknown => ({
        type: 'website', fixFirst: 'Start with the first point.', fit: { level: 'high', reason: 'This is what the service fixes.' },
        problems: [{ ...first, evidenceIds: ids, severity: undefined }],
        message: { text: 'Hello, I looked at your website on a phone and wrote a short report with one finding. Would you like a copy?', evidenceIds: ids }, ...more,
      });
      const clean = (d: unknown): unknown => JSON.parse(JSON.stringify(d));
      await expect(saveDraft(store, checked.lead, clean(draft(['E99'])), noReport)).rejects.toThrow('E99');
      await expect(saveDraft(store, checked.lead, clean(draft([])), noReport)).rejects.toThrow();
      expect((await store.lead(lead.id)).stage).toBe('checked');
      const saved = await saveDraft(store, checked.lead, clean(draft(first!.evidenceIds)), (l, e) => writeReport(store, l, e).then(() => {}));
      expect(saved.stage).toBe('saved');
      expect(saved.rank?.reasons.length).toBeGreaterThan(0);
      expect(countPdfPages(readFileSync(store.reportPath(lead.id)))).toBeLessThanOrEqual(2);
      expect((await finishRun(store, run.id)).status).toBe('completed');
    } finally {
      await guard.close();
      await site.close();
    }
  });

  it('needs a recorded search before saying that no website was found, and picks nearby competitors', async () => {
    const at = (lat: number) => ({ location: { lat, lon: 1 } });
    const { store, leads } = await setup([
      biz('Maris Upholstery', at(51)), biz('Far Shop', { ...at(51.3), websiteUrl: 'https://far.example.com/' }), biz('Near Shop', { ...at(51.01), websiteUrl: 'https://near.example.com/' }), biz('No Site Shop', at(51.001)),
    ]);
    const lead = leads.find((l) => l.name === 'Maris Upholstery')!;
    expect(lead.website.status).toBe('unknown'); // a missing website field proves nothing
    await expect(verifyWebsite(store, lead, { status: 'none_found' })).rejects.toThrow('Search the web');
    await expect(verifyWebsite(store, lead, { status: 'has_website', url: 'https://www.facebook.com/maris' })).rejects.toThrow('social');
    const verified = await verifyWebsite(store, lead, { status: 'none_found', search });
    const [e] = await store.evidence(lead.id);
    expect(e?.display).toContain("couldn't find a website");
    await expect(saveDraft(store, verified, noSite('E07'), noReport)).rejects.toThrow('E07');
    const saved = await saveDraft(store, verified, noSite(e!.id), noReport);
    expect(saved.noWebsite?.competitors.map((c) => c.name)).toEqual(['Near Shop', 'Far Shop']);
    expect(saved.noWebsite?.competitors.every((c) => c.sourceUrl.startsWith('https://'))).toBe(true);
  });

  it('a server run accepts only searches and links that really happened', async () => {
    const { store, run, leads } = await setup([biz('Maris Upholstery')]);
    const lead = leads[0]!;
    const log = () => readSearchLog(store, run.id);
    await expect(verifyWebsite(store, lead, { status: 'none_found', search }, log())).rejects.toThrow('made no web search');
    recordSearch(store, run.id, search.query, `Links: [{"title":"Maris","url":"${search.urls[0]}"},{"url":"https://www.instagram.com/maris"}]`);
    await expect(verifyWebsite(store, lead, { status: 'none_found', search: { ...search, urls: ['https://invented.example.com/maris'] } }, log())).rejects.toThrow('invented.example.com');
    await expect(verifyWebsite(store, lead, { status: 'none_found', search: { ...search, query: `${search.query}; something else` } }, log())).rejects.toThrow('something else');
    await expect(addBusinesses(store, run, [{ name: 'Made Up', sourceUrl: 'https://invented.example.com/' }], log())).rejects.toThrow('invented');
    await expect(verifyWebsite(store, lead, { status: 'social_only', socialUrls: ['https://www.instagram.com/other'], search }, log())).rejects.toThrow('instagram.com/other');
    expect((await verifyWebsite(store, lead, { status: 'social_only', socialUrls: ['https://www.instagram.com/maris'], search }, log())).website.status).toBe('social_only');
  });

  it('no-website mode keeps listed websites only as competitors', async () => {
    const store = new Store(tmp());
    const run = await store.createRun({ ...input, leadType: 'no_website' }, 'terminal');
    await findLeads(store, run, [provider([biz('Has Site', { websiteUrl: 'https://has.example.com/', phone: '555 010 0100' }), biz('Maris Upholstery')])]);
    const [target, other] = await store.leads(run.id);
    expect([target?.name, other?.name]).toEqual(['Maris Upholstery', 'Has Site']);
    const withSite = await verifyWebsite(store, other!, { status: 'has_website', url: 'https://has.example.com/' });
    await expect(checkLead(store, withSite, async () => { throw new Error('must not run'); })).rejects.toThrow('only for businesses without a website');
    const ready = await verifyWebsite(store, target!, { status: 'none_found', search });
    const saved = await saveDraft(store, ready, noSite('E01'), noReport);
    expect(saved.noWebsite?.competitors.map((c) => c.name)).toEqual(['Has Site']);
  });

  it('refuses Google Maps as the source of a saved business', async () => {
    const { store, run } = await setup([]);
    for (const sourceUrl of ['https://www.google.com/maps/place/x', 'https://maps.app.goo.gl/abc', 'https://maps.google.co.uk/?q=x'])
      await expect(addBusinesses(store, run, [{ name: 'Map Shop', sourceUrl }]), sourceUrl).rejects.toThrow('Google does not allow');
  });

  it('a failed report leaves the lead unsaved, and the limit is kept', async () => {
    const { store, leads } = await setup([biz('Shop One'), biz('Shop Two'), biz('Shop Three')]);
    const ready = await Promise.all(leads.map((l) => verifyWebsite(store, l, { status: 'none_found', search })));
    const draft = noSite('E01');
    await expect(saveDraft(store, ready[0]!, draft, async () => { throw new Error('disk full'); })).rejects.toThrow('disk full');
    expect((await store.lead(ready[0]!.id)).stage).toBe('verified');
    await saveDraft(store, ready[0]!, draft, noReport);
    await saveDraft(store, ready[1]!, draft, noReport);
    await expect(saveDraft(store, ready[2]!, draft, noReport)).rejects.toThrow('already has its 2 leads');
    expect((await skipLead(store, ready[2]!, 'Not needed')).stage).toBe('skipped');
  });

  it('keeps going when a source fails and can end with no leads', async () => {
    const store = new Store(tmp());
    const run = await store.createRun(input, 'terminal');
    const broken: LeadProvider = { id: 'x', label: 'Broken', search: async () => { throw new ProviderError('NO_INTERNET', 'Not reachable.'); } };
    expect((await findLeads(store, run, [broken])).notes.join(' ')).toContain('Not reachable');
    const added = await addBusinesses(store, run, [
      { name: 'Hill Bakery', sourceUrl: 'https://directory.example.com/hill', email: 'jane.smith1980@gmail.com', websiteUrl: 'https://www.instagram.com/hillbakery' },
      { name: 'Hill Bakery', sourceUrl: 'https://other.example.com/hill' },
    ]);
    expect(added.added).toHaveLength(1);
    expect(added.added[0]).toMatchObject({ website: { status: 'unknown', socialUrls: ['https://www.instagram.com/hillbakery'] }, sources: [{ url: 'https://directory.example.com/hill' }] });
    expect(added.added[0]?.email).toBeUndefined();
    await expect(addBusinesses(store, run, [{ name: 'No source' }])).rejects.toThrow('sourceUrl');
    expect(await finishRun(store, run.id)).toMatchObject({ status: 'failed', error: { code: 'NO_LEADS_FOUND' } });
  });

  it('reads files only from the work folder of the run', async () => {
    const store = new Store(tmp());
    const run = await store.createRun(input, 'terminal');
    writeFileSync(path.join(store.workDir(run.id), 'ok.json'), '{"a":1}');
    expect(await readWorkFile(store, run.id, 'work/ok.json')).toEqual({ a: 1 });
    symlinkSync(path.join(store.runDir(run.id), 'run.json'), path.join(store.workDir(run.id), 'link.json'));
    for (const bad of ['run.json', 'work/../run.json', 'work/link.json', path.join(store.runDir(run.id), 'run.json')]) await expect(readWorkFile(store, run.id, bad), bad).rejects.toThrow('inside');
    writeFileSync(path.join(store.workDir(run.id), 'bad.json'), '{oops');
    await expect(readWorkFile(store, run.id, 'work/bad.json')).rejects.toThrow('not valid JSON');
  });
});

describe('command line', () => {
  it('runs a whole no-website lead, exactly as the skill does', async () => {
    const data = tmp();
    const lp = (args: string[], env: NodeJS.ProcessEnv = {}): Promise<{ code: number; out: string }> => new Promise((ok) => {
      execFile(process.execPath, ['--import', 'tsx', 'src/cli/main.ts', ...args], { cwd: projectRoot(), env: { ...process.env, APP_DATA_DIR: data, ...env } }, (err, stdout, stderr) => ok({ code: err ? 1 : 0, out: stdout + stderr }));
    });
    const started = JSON.parse((await lp(['start', '--city', 'Harborview', '--type', 'trades', '--service', 'web design', '--limit', '1'])).out) as { run: string; workFolder: string };
    writeFileSync(path.join(started.workFolder, 'add.json'), JSON.stringify([{ name: 'Maris Upholstery', sourceUrl: 'https://directory.example.com/maris' }]));
    const lead = `${started.run}-01`;
    expect((await lp(['add', '--run', started.run, '--file', 'work/add.json'])).out).toContain(lead);
    expect((await lp(['add', '--run', started.run, '--file', 'work/add.json'], { APP_RUN_ID: 'r20260101-aaaaaa' })).out).toContain('Only run');
    expect((await lp(['verify', '--lead', lead, '--status', 'none_found', '--query', search.query, '--found', search.found, '--result', search.urls[0]!])).out).toContain('E01 [problem]');
    const file = path.join(started.workFolder, `${lead}.json`);
    writeFileSync(file, JSON.stringify(noSite('E42')));
    const refused = await lp(['save', '--lead', lead, '--file', `work/${lead}.json`]);
    expect(refused).toMatchObject({ code: 1 });
    expect(refused.out).toContain('E42');
    expect(existsSync(new Store(data).reportPath(lead))).toBe(false);
    writeFileSync(file, JSON.stringify(noSite('E01')));
    expect((await lp(['save', '--lead', lead, '--file', `work/${lead}.json`])).code).toBe(0);
    expect(existsSync(new Store(data).reportPath(lead))).toBe(true);
    expect((await lp(['finish', '--run', started.run])).out).toContain('Maris Upholstery');
    expect((await lp(['check-url', 'http://127.0.0.1:4620'])).code).toBe(1);
  });
});
