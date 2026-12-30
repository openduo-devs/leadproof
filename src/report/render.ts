import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { launchChromium } from '../checks/browser.ts';
import { ScreenshotName, type Evidence, type Lead, type Settings } from '../shared/index.ts';
import type { Store } from '../leads/store.ts';
import { NoWebsiteReport, WebsiteReport, type ReportProps } from './Report.tsx';

export const MAX_PAGES = 2;
const require = createRequire(import.meta.url);

/** Fonts are embedded, so a report never needs the internet and looks the same everywhere. */
const RANGES: Record<string, string> = {
  latin: 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+20AC,U+2122,U+2212',
  'latin-ext': 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+1E00-1E9F,U+1EF2-1EFF,U+20A0-20AB,U+20AD-20C0',
  cyrillic: 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116',
  greek: 'U+0370-03FF',
  vietnamese: 'U+0102-0103,U+0110-0111,U+0128-0129,U+0168-0169,U+01A0-01A1,U+01AF-01B0,U+0300-0301,U+0303-0304,U+0308-0309,U+0323,U+0329,U+1EA0-1EF9,U+20AB',
};
let cssCache: Promise<string> | undefined;
async function loadCss(): Promise<string> {
  const faces = await Promise.all(
    Object.entries(RANGES).flatMap(([subset, range]) =>
      [400, 600, 700].map(async (weight) => {
        const file = require.resolve(`@fontsource/source-sans-3/files/source-sans-3-${subset}-${weight}-normal.woff2`);
        const data = (await readFile(file)).toString('base64');
        return `@font-face{font-family:'Source Sans 3';font-weight:${weight};src:url(data:font/woff2;base64,${data}) format('woff2');unicode-range:${range}}`;
      }),
    ),
  );
  return `${faces.join('\n')}\n${await readFile(new URL('./report.css', import.meta.url), 'utf8')}`;
}

export const countPdfPages = (pdf: Buffer): number => pdf.toString('latin1').match(/\/Type\s*\/Page(?![a-z])/gi)?.length ?? 0;

/** Renders a report to PDF. The page has no scripts and no network. */
export async function renderReport(input: Omit<ReportProps, 'css' | 'compact'>): Promise<Buffer> {
  const css = await (cssCache ??= loadCss());
  const component = input.lead.noWebsite ? NoWebsiteReport : WebsiteReport;
  const browser = await launchChromium();
  try {
    const context = await browser.newContext({ javaScriptEnabled: false, offline: true });
    await context.route('**/*', (route) => route.abort());
    const page = await context.newPage();
    const print = async (props: ReportProps): Promise<Buffer> => {
      await page.setContent(`<!doctype html>${renderToStaticMarkup(createElement(component, props))}`, { waitUntil: 'load' });
      return page.pdf({ preferCSSPageSize: true, printBackground: true, tagged: true });
    };
    let pdf = await print({ ...input, css, compact: false });
    if (countPdfPages(pdf) > MAX_PAGES) pdf = await print({ ...input, css, compact: true });
    // Very long text can still overflow, so shrink the page as a last step.
    for (const scale of [0.9, 0.8, 0.7]) {
      if (countPdfPages(pdf) <= MAX_PAGES) break;
      pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true, tagged: true, scale });
    }
    if (countPdfPages(pdf) > MAX_PAGES) throw new Error('The report does not fit on two pages.');
    return pdf;
  } finally {
    await browser.close();
  }
}

/** Builds report.pdf for a lead inside the data folder. */
export async function writeReport(store: Store, lead: Lead, evidence: Evidence[], settings?: Settings): Promise<string> {
  const images: Record<string, string> = {};
  for (const e of evidence) {
    if (!e.screenshot || images[e.screenshot]) continue;
    const name = ScreenshotName.parse(e.screenshot);
    const data = await readFile(path.join(store.shotsDir(lead.id), name)).catch(() => null);
    if (data) images[name] = `data:image/jpeg;base64,${data.toString('base64')}`;
  }
  const date = evidence[0]?.capturedAt ?? lead.updatedAt;
  const pdf = await renderReport({ lead, evidence, settings: settings ?? (await store.settings()), images, date });
  const file = store.reportPath(lead.id);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(`${file}.tmp`, pdf);
  await rename(`${file}.tmp`, file);
  return file;
}
