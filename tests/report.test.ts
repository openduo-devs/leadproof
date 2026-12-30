import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { countPdfPages, MAX_PAGES, renderReport } from '../src/report/render.ts';
import { projectRoot, Store } from '../src/leads/store.ts';
import type { Evidence, Lead } from '../src/shared/index.ts';

const store = new Store(path.join(projectRoot(), 'fixtures', 'sample'));
const settings = { name: 'Robin Vale', business: 'Vale Web Studio', service: 'Websites', contact: 'hello@valeweb.example.com' };
const load = async (name: string): Promise<{ lead: Lead; evidence: Evidence[]; images: Record<string, string> }> => {
  const run = (await store.runs()).find((r) => r.status === 'completed')!;
  const lead = (await store.leads(run.id)).find((l) => l.name === name)!;
  const evidence = await store.evidence(lead.id);
  const images = Object.fromEntries(['mobile.jpg', 'desktop.jpg'].flatMap((n) => {
    try { return [[n, `data:image/jpeg;base64,${readFileSync(path.join(store.shotsDir(lead.id), n)).toString('base64')}`]]; } catch { return []; }
  }));
  return { lead, evidence, images };
};
/** Set KEEP_PDF=folder to look at the results. */
const keep = (name: string, pdf: Buffer): void => {
  const dir = process.env.KEEP_PDF;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${name}.pdf`), pdf);
};
const fill = (n: number, text: string): string => text.repeat(Math.ceil(n / text.length)).slice(0, n).trim();

describe.concurrent('reports', () => {
  it('website report is a PDF of one or two pages', async () => {
    const pdf = await renderReport({ ...(await load('Copper Kettle Plumbing')), settings, date: '2026-01-05T00:00:00.000Z' });
    keep('website', pdf);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(countPdfPages(pdf)).toBeGreaterThan(0);
    expect(countPdfPages(pdf)).toBeLessThanOrEqual(MAX_PAGES);
  });

  it('the longest allowed text still fits on two pages', async () => {
    const base = await load('Copper Kettle Plumbing');
    const long = fill(320, 'This sentence is as long as the rules allow and keeps going. ');
    const lead: Lead = {
      ...base.lead, name: fill(200, 'The Very Long Family Business Name of Harborview and the Surrounding Villages '), fixFirst: long,
      address: fill(300, 'Unit 4, The Old Warehouse, Quay Road, '),
      problems: base.lead.problems.map((p) => ({ ...p, title: fill(90, 'A long title for a problem '), problem: long, why: long, fix: long, evidenceIds: base.evidence.filter((e) => e.status !== 'unknown').slice(0, 6).map((e) => e.id) })),
    };
    const pdf = await renderReport({ ...base, lead, settings: { ...settings, contact: fill(200, 'contact line ') }, date: '2026-01-05T00:00:00.000Z' });
    keep('longest', pdf);
    expect(countPdfPages(pdf)).toBeLessThanOrEqual(MAX_PAGES);
  });

  it.each([
    ['japanese', '港見そば処 手打ちそばと季節の天ぷら', '東京都港区一丁目二番三号'],
    ['arabic', 'مطعم الميناء القديم', 'شارع البحر ١٢'],
    ['cyrillic', 'Чайная «У причала» и пекарня', 'Набережная улица, 12'],
    ['unbroken', 'Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbauunterbeamtengesellschaft', 'Straße 1'],
  ])('handles a %s name', async (kind, name, address) => {
    const base = await load(kind === 'japanese' ? 'Maris Upholstery' : 'Old Town Barbers');
    const pdf = await renderReport({ ...base, lead: { ...base.lead, name, address }, settings, date: '2026-01-05T00:00:00.000Z' });
    keep(kind, pdf);
    expect(countPdfPages(pdf)).toBeLessThanOrEqual(MAX_PAGES);
  });

  it('page text cannot add markup', async () => {
    const base = await load('Maris Upholstery');
    const lead = { ...base.lead, name: '<img src=x onerror=alert(1)></style><h1>Big' };
    expect(countPdfPages(await renderReport({ ...base, lead, settings, date: '2026-01-05T00:00:00.000Z' }))).toBe(1);
  });
});
