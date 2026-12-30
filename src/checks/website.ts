import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { devices, type BrowserContext, type Page } from 'playwright';
import { APP, type CheckName, type Evidence, type EvidenceStatus } from '../shared/index.ts';
import { openCheckBrowser, type CheckBrowser } from './browser.ts';
import { Guard, GuardError } from './guard.ts';
import { HostPacer, request } from './http.ts';
import { runLab } from './lighthouse.ts';
import { probePage, type PageFacts } from './page-probe.ts';
import { robotsFor } from './robots.ts';

export interface CheckOptions {
  /** Folder for screenshots. */
  shotsDir: string;
  guard?: Guard;
  /** First evidence number, so ids stay unique when a site is checked twice. */
  firstId?: number;
  skipLab?: boolean;
  onProgress?: (message: string) => void;
  /** Hosts used to confirm this computer is online before calling a site down. */
  onlineProbe?: () => Promise<boolean>;
  /** Pause before a failed page is tried again. */
  retryDelayMs?: number;
}

export interface CheckResult {
  evidence: Evidence[];
  finalUrl: string | null;
  pages: string[];
  phones: string[];
  emails: string[];
  /** Text taken from the page. Untrusted. */
  pageTitle: string | null;
  bookingLinks: string[];
}

type Outcome =
  | { kind: 'ok'; url: string }
  | { kind: 'certificate'; code: string }
  | { kind: 'down'; why: string; value: string }
  | { kind: 'unknown'; why: string };

const PHONE = devices['Pixel 7'];
const uaSuffix = ` ${APP.name}/${APP.version}`;
const SCREEN = { width: 390, height: 844 };

const READABLE_LANGS = new Set(['', 'en', 'es', 'fr', 'de', 'it', 'pt', 'nl']);
const USEFUL_LINK: RegExp[] = [
  /contact|kontakt|contatt|contato|get-?in-?touch|impressum/i,
  /hours|location|visit|find-?us|directions|about|über-?uns|ueber-?uns|a-propos|chi-siamo|sobre|horario|öffnungszeiten|over-ons/i,
  /book|reserv|appointment|order|menu|services|prices|pricing|termin|speisekarte|carte|servicios|leistungen|prenota|diensten/i,
];
const RISKY_LINK = /log-?(?:in|out)|sign-?(?:in|out|up)|cart|checkout|basket|wp-admin|wp-login|account|unsubscribe|delete|remove|add-to|[?&](?:action|add|do|token|nonce)=/i;
const sameSite = (a: string, b: string): boolean => {
  const h = (u: string): string => new URL(u).host.replace(/^www\./, '');
  return h(a) === h(b);
};
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

class Recorder {
  readonly items: Evidence[] = [];
  private next: number;
  constructor(first: number) {
    this.next = first;
  }
  add(check: CheckName, status: EvidenceStatus, value: Evidence['value'], display: string, extra: Partial<Evidence> = {}): Evidence {
    const item: Evidence = {
      id: `E${String(this.next++).padStart(2, '0')}`,
      check, status, value, display,
      method: 'browser',
      capturedAt: new Date().toISOString(),
      ...extra,
    };
    this.items.push(item);
    return item;
  }
}

const PAGE_CHECKS: CheckName[] = [
  'screenshot_mobile', 'screenshot_desktop', 'viewport', 'sideways_scroll', 'text_size', 'phone_link', 'contact_form', 'address',
  'directions', 'opening_hours', 'booking_link', 'broken_links', 'page_title', 'meta_description', 'main_content_time', 'performance_score',
];

export async function defaultOnlineProbe(guard: Guard): Promise<boolean> {
  const tries = ['www.openstreetmap.org', 'www.wikipedia.org'].map(async (h) => (await guard.connect(h, 443, 6000)).destroy());
  return Promise.any(tries).then(() => true, () => false);
}

/** Runs every check on one website. A check that cannot be completed is recorded as unknown. */
export async function checkWebsite(input: string, options: CheckOptions): Promise<CheckResult> {
  const guard = options.guard ?? new Guard();
  const url = guard.check(input).href; // throws GuardError for unsafe addresses
  const rec = new Recorder(options.firstId ?? 1);
  const say = options.onProgress ?? (() => {});
  const result: CheckResult = { evidence: rec.items, finalUrl: null, pages: [], phones: [], emails: [], pageTitle: null, bookingLinks: [] };
  const pacer = new HostPacer();
  const allUnknown = (why: string): CheckResult => {
    for (const check of PAGE_CHECKS) rec.add(check, 'unknown', null, why, { url });
    return result;
  };

  const robots = await robotsFor(guard, url, pacer);
  if (!robots.allowed(url) && !robots.serverError) {
    rec.add('robots', 'unknown', 'disallowed', 'The website asks automated tools not to visit, so it was not checked.', { url, method: 'http' });
    return allUnknown('Not checked because the website asks automated tools not to visit.');
  }

  await mkdir(options.shotsDir, { recursive: true });
  const check = await openCheckBrowser(guard);
  try {
    say('Opening the home page');
    let outcome = await openHome(check, guard, url, pacer, false);
    let ignoreCertificate = false;
    if (outcome.kind === 'down') {
      await sleep(options.retryDelayMs ?? 5000);
      const second = await openHome(check, guard, url, pacer, false);
      outcome = second.kind === 'down' || second.kind === 'ok' || second.kind === 'certificate' ? second : outcome;
    }
    if (outcome.kind === 'down') {
      const online = await (options.onlineProbe ?? (() => defaultOnlineProbe(guard)))();
      if (online) {
        rec.add('reachable', 'problem', outcome.value, outcome.why, { url });
        return allUnknown('Not checked because the website did not open.');
      }
      outcome = { kind: 'unknown', why: 'This computer appears to be offline, so the website could not be checked.' };
    }
    if (outcome.kind === 'certificate') {
      rec.add('certificate', 'problem', outcome.code, certificateText(outcome.code), { url });
      ignoreCertificate = true;
      outcome = await openHome(check, guard, url, pacer, true);
    }
    if (outcome.kind !== 'ok') {
      const why = outcome.kind === 'unknown' ? outcome.why : 'The website could not be checked.';
      rec.add('reachable', 'unknown', null, why, { url });
      return allUnknown('Not checked because the website could not be opened by this tool.');
    }
    const home = outcome.url;
    const homeRobots = await robotsFor(guard, home, pacer);
    if (!homeRobots.allowed(home)) {
      rec.add('robots', 'unknown', 'disallowed', 'The website asks automated tools not to visit, so it was not checked.', { url: home, method: 'http' });
      return allUnknown('Not checked because the website asks automated tools not to visit.');
    }
    rec.add('reachable', 'ok', true, 'The website opened.', { url: home });
    result.finalUrl = home;

    await checkHttps(rec, guard, home, ignoreCertificate);
    await checkPages({ check, guard, pacer, rec, home, ignoreCertificate, result, say, shotsDir: options.shotsDir });

    if (options.skipLab) {
      rec.add('performance_score', 'unknown', null, 'The speed test was turned off for this check.', { url: home, method: 'lab_test' });
    } else if (ignoreCertificate) {
      rec.add('performance_score', 'unknown', null, 'The speed test cannot run while the security certificate has a problem.', { url: home, method: 'lab_test' });
    } else {
      say('Running the speed test');
      await checkSpeed(rec, check, home, await robotsAllows(guard, home, pacer));
    }
    return result;
  } finally {
    await check.close().catch(() => {});
    if (!options.guard) await guard.close();
  }
}

const robotsAllows = async (guard: Guard, url: string, pacer: HostPacer): Promise<boolean> => (await robotsFor(guard, url, pacer)).allowed(url);

async function phoneContext(check: CheckBrowser, ignoreHTTPSErrors: boolean): Promise<BrowserContext> {
  const context = await check.browser.newContext({
    viewport: SCREEN, screen: SCREEN, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    userAgent: `${PHONE?.userAgent ?? ''}${uaSuffix}`,
    ignoreHTTPSErrors, serviceWorkers: 'block', acceptDownloads: false,
  });
  return prepare(context);
}

async function desktopContext(check: CheckBrowser, ignoreHTTPSErrors: boolean): Promise<BrowserContext> {
  const base = devices['Desktop Chrome'];
  const context = await check.browser.newContext({
    viewport: { width: 1366, height: 820 },
    userAgent: `${base?.userAgent ?? ''}${uaSuffix}`,
    ignoreHTTPSErrors, serviceWorkers: 'block', acceptDownloads: false,
  });
  return prepare(context);
}

async function prepare(context: BrowserContext): Promise<BrowserContext> {
  // tsx keeps function names with a helper that does not exist inside the page
  await context.addInitScript('globalThis.__name = globalThis.__name || ((f) => f)');
  context.setDefaultNavigationTimeout(APP.checks.navigationTimeoutMs);
  context.setDefaultTimeout(15_000);
  // Pop-ups are never needed
  context.on('page', (p) => void p.opener().then((o) => (o ? p.close() : undefined)).catch(() => {}));
  return context;
}

/** Goes to a page and waits a little for late content. */
async function visit(page: Page, url: string): Promise<{ status: number; headers: Record<string, string> } | null> {
  const response = await page.goto(url, { waitUntil: 'load' }).catch(async (err: Error) => {
    // A page that is usable but keeps loading something is still worth reading.
    if (/Timeout/.test(err.message) && (await page.evaluate('document.body ? document.body.innerText.length : 0').catch(() => 0)) as number > 200) return 'slow' as const;
    throw err;
  });
  await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
  if (response === 'slow') return { status: 200, headers: {} };
  return response ? { status: response.status(), headers: await response.allHeaders().catch(() => ({})) } : null;
}

async function openHome(check: CheckBrowser, guard: Guard, url: string, pacer: HostPacer, ignoreCertificate: boolean): Promise<Outcome> {
  const context = await phoneContext(check, ignoreCertificate);
  try {
    const page = await context.newPage();
    await pacer.wait(url);
    const res = await visit(page, url);
    if (!res) return { kind: 'unknown', why: 'The website gave no answer this tool could read.' };
    const facts = await page.evaluate(probePage, SCREEN.width).catch(() => null);
    const blocked = facts?.challenge || res.headers['cf-mitigated'] || [401, 403, 407, 429, 451].includes(res.status);
    if (blocked) return { kind: 'unknown', why: 'The website blocked this automated visit, so it could not be checked.' };
    if (res.status === 404 || res.status === 410) return { kind: 'down', value: String(res.status), why: 'The website address opened an error page saying the page was not found.' };
    if (res.status >= 500) return { kind: 'down', value: String(res.status), why: 'The website address opened an error page instead of the website.' };
    if (res.status >= 400) return { kind: 'unknown', why: 'The website refused this automated visit, so it could not be checked.' };
    return { kind: 'ok', url: page.url() };
  } catch (err) {
    return explainFailure(String((err as Error).message), guard, url);
  } finally {
    await context.close().catch(() => {});
  }
}

function explainFailure(message: string, guard: Guard, url: string): Outcome {
  const cert = /ERR_(CERT_[A-Z_]+|SSL_VERSION_OR_CIPHER_MISMATCH)/.exec(message)?.[1];
  const target = new URL(url);
  const host = target.hostname;
  if (cert) {
    // A proxy replaces certificates with its own, so nothing can be concluded behind one.
    if (guard.usesUpstream(host)) return { kind: 'unknown', why: 'The security certificate could not be checked from this network.' };
    if (/DATE_INVALID|COMMON_NAME_INVALID|AUTHORITY_INVALID|REVOKED/.test(cert)) return { kind: 'certificate', code: cert };
    return { kind: 'unknown', why: 'The security certificate could not be checked.' };
  }
  const reasons = [80, 443, Number(target.port)].map((p) => guard.failures.get(`${host}:${p}`)).filter(Boolean);
  if (reasons.includes('blocked')) return { kind: 'unknown', why: 'The address leads to a private network, so it was not checked.' };
  if (guard.usesUpstream(host)) return { kind: 'unknown', why: 'The website could not be reached from this network, so it was not checked.' };
  if (reasons.includes('dns')) return { kind: 'down', value: 'address_not_found', why: 'The website address does not lead anywhere. No website answers at that name.' };
  if (reasons.includes('refused')) return { kind: 'down', value: 'refused', why: 'The website did not accept our visit and showed nothing.' };
  return { kind: 'unknown', why: 'The website did not answer in time, so it could not be checked.' };
}

function certificateText(code: string): string {
  if (code.includes('DATE')) return 'The security certificate of the website has expired, so browsers show a warning before the page.';
  if (code.includes('COMMON_NAME')) return 'The security certificate belongs to a different address, so browsers show a warning before the page.';
  return 'Browsers do not trust the security certificate of the website, so they show a warning before the page.';
}

async function checkHttps(rec: Recorder, guard: Guard, home: string, badCertificate: boolean): Promise<void> {
  if (new URL(home).protocol === 'https:') {
    rec.add('https', 'ok', true, 'The website uses a secure connection.', { url: home });
    const host = new URL(home).hostname;
    if (!badCertificate && !guard.usesUpstream(host)) rec.add('certificate', 'ok', 'valid', 'Browsers accept the security certificate.', { url: home });
    return;
  }
  const secure = new URL(home);
  secure.protocol = 'https:';
  try {
    await request(guard, secure.href, { method: 'HEAD', maxRedirects: 0, verifyTls: true }).catch((err: unknown) => {
      if (err instanceof GuardError && /redirect/i.test(err.message)) return;
      throw err;
    });
    rec.add('https', 'info', 'available', 'A secure version of the website exists, but this address did not send us to it.', { url: home });
  } catch (err) {
    // Shared hosts often answer with someone else's certificate when a site has none of its own.
    const wrongCertificate = err instanceof GuardError && /altnames/i.test(err.message) && !guard.usesUpstream(secure.hostname);
    if (wrongCertificate || (err instanceof GuardError && err.reason === 'refused'))
      rec.add('https', 'problem', false, 'The website opened without a secure connection, so browsers can label it "Not secure".', { url: home });
    else rec.add('https', 'unknown', null, 'We could not tell whether a secure version of the website exists.', { url: home });
  }
}

interface PagesContext {
  check: CheckBrowser;
  guard: Guard;
  pacer: HostPacer;
  rec: Recorder;
  home: string;
  ignoreCertificate: boolean;
  result: CheckResult;
  say: (m: string) => void;
  shotsDir: string;
}

async function checkPages(c: PagesContext): Promise<void> {
  const { rec, home, guard, pacer, result } = c;
  const context = await phoneContext(c.check, c.ignoreCertificate);
  const facts: { url: string; facts: PageFacts }[] = [];
  let skippedUseful = false;
  try {
    const page = await context.newPage();
    await pacer.wait(home);
    await visit(page, home);
    const first = await page.evaluate(probePage, SCREEN.width);
    facts.push({ url: page.url(), facts: first });
    c.say('Taking phone and desktop pictures');
    await shoot(page, c, 'screenshot_mobile', 'mobile.jpg', 'How the home page looked on a phone.');

    for (const next of pickUseful(first, home)) {
      if (!(await robotsAllows(guard, next, pacer))) {
        skippedUseful = true;
        continue;
      }
      try {
        c.say('Reading another useful page');
        await pacer.wait(next);
        const res = await visit(page, next);
        if (!res || res.status >= 400 || !sameSite(page.url(), home)) {
          skippedUseful ||= !res || res.status !== 404;
          continue;
        }
        const f = await page.evaluate(probePage, SCREEN.width);
        if (f.challenge) skippedUseful = true;
        else facts.push({ url: page.url(), facts: f });
      } catch {
        skippedUseful = true;
      }
    }
  } catch {
    if (!facts.length) {
      for (const check of PAGE_CHECKS) if (check !== 'main_content_time' && check !== 'performance_score') rec.add(check, 'unknown', null, 'This check could not be completed.', { url: home });
      return;
    }
  } finally {
    await context.close().catch(() => {});
  }
  result.pages = facts.map((f) => f.url);

  const desktop = await desktopContext(c.check, c.ignoreCertificate);
  try {
    const page = await desktop.newPage();
    await pacer.wait(home);
    await visit(page, home);
    await shoot(page, c, 'screenshot_desktop', 'desktop.jpg', 'How the home page looked on a computer.');
  } catch {
    rec.add('screenshot_desktop', 'unknown', null, 'The desktop picture could not be taken.', { url: home });
  } finally {
    await desktop.close().catch(() => {});
  }

  recordLayout(rec, facts[0]!.facts, home);
  recordContact(rec, facts, home, skippedUseful, result);
  c.say('Testing links');
  await checkLinks(c, facts);
}

async function shoot(page: Page, c: PagesContext, check: CheckName, name: string, display: string): Promise<void> {
  try {
    await page.screenshot({ path: path.join(c.shotsDir, name), type: 'jpeg', quality: 82, timeout: 15_000, animations: 'disabled' });
    c.rec.add(check, 'info', name, display, { url: page.url(), screenshot: name });
  } catch {
    c.rec.add(check, 'unknown', null, 'The picture could not be taken.', { url: page.url() });
  }
}

/** Up to three same-site pages likely to hold contact, visit or service details. */
export function pickUseful(home: Pick<PageFacts, 'links'>, homeUrl: string): string[] {
  const picked: string[] = [];
  const clean = (u: string): string => u.split('#')[0]!;
  for (const pattern of USEFUL_LINK) {
    const hit = home.links.find((l) => {
      const u = clean(l.url);
      if (!sameSite(u, homeUrl) || u === clean(homeUrl) || picked.includes(u) || RISKY_LINK.test(u) || /\.(?:pdf|jpe?g|png|webp|zip|docx?)$/i.test(u)) return false;
      return pattern.test(new URL(u).pathname) || pattern.test(l.text);
    });
    if (hit) picked.push(clean(hit.url));
  }
  return picked.slice(0, APP.checks.extraPages);
}

function recordLayout(rec: Recorder, f: PageFacts, url: string): void {
  if (f.hasViewport) rec.add('viewport', 'ok', true, 'The page is set up to fit phone screens.', { url });
  else rec.add('viewport', 'problem', false, 'On a phone the page is shown as a shrunken desktop page instead of fitting the screen.', { url, screenshot: shotOf(rec) });

  if (!f.hasViewport) rec.add('sideways_scroll', 'unknown', null, 'Not measured because the page is not set up for phones.', { url });
  else if (f.canScrollSideways) {
    const pct = Math.round((f.scrollWidth / f.layoutWidth - 1) * 100);
    rec.add('sideways_scroll', 'problem', f.scrollWidth - f.layoutWidth, `On a phone the page is about ${pct}% wider than the screen, so it slides sideways.`, { url, unit: 'px', screenshot: shotOf(rec) });
  } else rec.add('sideways_scroll', 'ok', 0, 'The page fits the width of a phone screen.', { url, unit: 'px' });

  const share = Math.round(f.tinyTextShare * 100);
  if (f.textLength < 80) rec.add('text_size', 'unknown', null, 'There was too little text to judge its size.', { url });
  else if (share >= 25) rec.add('text_size', 'problem', share, `About ${share}% of the text on the home page is very small on a phone.`, { url, unit: '%', screenshot: shotOf(rec) });
  else rec.add('text_size', 'ok', share, 'Most text is large enough to read on a phone.', { url, unit: '%' });

  const title = f.title;
  if (!title || /^(?:home|homepage|index|untitled(?: document| page)?|welcome|new page|my (?:site|website))$/i.test(title))
    rec.add('page_title', 'problem', title || null, title ? `The home page is named only "${title}", which does not say who you are.` : 'The home page has no name for browsers and search results to show.', { url });
  else rec.add('page_title', 'ok', title, 'The home page has a name that search results can show.', { url });

  if (f.description) rec.add('meta_description', 'ok', f.description, 'The home page has a short summary for search results.', { url });
  else rec.add('meta_description', 'problem', null, 'The home page has no short summary for search results to show.', { url });
}

const shotOf = (rec: Recorder): string | undefined => rec.items.find((e) => e.check === 'screenshot_mobile' && e.screenshot)?.screenshot;

function recordContact(rec: Recorder, pages: { url: string; facts: PageFacts }[], home: string, incomplete: boolean, result: CheckResult): void {
  const all = pages.map((p) => p.facts);
  const n = pages.length;
  const where = n === 1 ? 'on the home page' : `on the ${n} pages we checked`;
  const readable = (all[0]?.textLength ?? 0) >= 120;
  const knownLanguage = all.every((f) => f.latin && READABLE_LANGS.has(f.lang));
  const pick = <T>(get: (f: PageFacts) => T | undefined | '' | false): { value: T; url: string } | undefined => {
    for (const p of pages) {
      const value = get(p.facts);
      if (value) return { value, url: p.url };
    }
    return undefined;
  };
  /** Missing only counts when every useful page was read in a language this tool understands. */
  const missing = (check: CheckName, value: string | boolean, display: string, needsLanguage: boolean): void => {
    if (!readable || incomplete || (needsLanguage && !knownLanguage))
      rec.add(check, 'unknown', null, 'We could not check this reliably on this website.', { url: home });
    else rec.add(check, 'problem', value, display, { url: home, details: pages.map((p) => p.url) });
  };

  result.phones = [...new Set(all.flatMap((f) => f.telLinks))].slice(0, 5);
  result.emails = [...new Set(all.flatMap((f) => f.mailLinks))].filter((m) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(m)).slice(0, 5);
  result.pageTitle = all[0]?.title || null;
  result.bookingLinks = [...new Set(all.flatMap((f) => f.bookingLinks))].slice(0, 3);

  const tel = pick((f) => f.telLinks[0]);
  const plain = pick((f) => f.phoneTexts[0]);
  if (tel) rec.add('phone_link', 'ok', 'linked', 'The phone number can be tapped to call.', { url: tel.url });
  else if (plain) rec.add('phone_link', 'problem', 'not_linked', 'A phone number is shown as plain text and is not set up to start a call when tapped.', { url: plain.url, details: [plain.value] });
  else missing('phone_link', 'not_found', `We did not find a phone number ${where}.`, false);

  const form = pick((f) => f.hasContactForm);
  if (form) rec.add('contact_form', 'ok', true, 'There is a contact form.', { url: form.url });
  else missing('contact_form', false, `We did not find a contact form ${where}.`, false);

  const address = pick((f) => f.address);
  if (address) rec.add('address', 'ok', address.value, 'An address is shown.', { url: address.url });
  else missing('address', false, `We did not find a street address ${where}.`, true);

  const map = pick((f) => f.mapLinks[0]);
  if (map) rec.add('directions', 'ok', map.value, 'There is a map or directions link.', { url: map.url });
  else missing('directions', false, `We did not find a map or directions link ${where}.`, false);

  const hours = pick((f) => f.hours);
  if (hours) rec.add('opening_hours', 'ok', hours.value, 'Opening hours are shown.', { url: hours.url });
  else missing('opening_hours', false, `We did not find opening hours written ${where}.`, true);

  const booking = pick((f) => f.bookingLinks[0]);
  if (booking) rec.add('booking_link', 'ok', booking.value, 'There is a way to book, order or ask for a time online.', { url: booking.url });
  else missing('booking_link', false, `We did not find a way to book, order or ask for a time ${where}.`, true);
}

async function checkLinks(c: PagesContext, pages: { url: string; facts: PageFacts }[]): Promise<void> {
  const visited = new Set(pages.map((p) => p.url.split('#')[0]!));
  const targets = [...new Set(pages.flatMap((p) => p.facts.links.map((l) => l.url.split('#')[0]!)))]
    .filter((u) => sameSite(u, c.home) && !visited.has(u) && !RISKY_LINK.test(u))
    .slice(0, APP.checks.maxLinks);
  const broken: string[] = [];
  let tested = 0;
  for (const target of targets) {
    try {
      if (!(await robotsAllows(c.guard, target, c.pacer))) continue;
      await c.pacer.wait(target);
      let { status } = await request(c.guard, target, { method: 'HEAD' });
      if (status >= 400) {
        // Some servers answer HEAD wrongly, so a full request decides.
        await c.pacer.wait(target);
        ({ status } = await request(c.guard, target, { maxBytes: 2000 }));
      }
      if (status === 404 || status === 410 || status === 500) broken.push(target);
      if (status < 400 || status === 404 || status === 410 || status === 500) tested++;
    } catch {
      // A blocked or timed-out link is unknown and is left out of the count.
    }
  }
  const extra = { url: c.home, method: 'http' as const, unit: 'links' };
  if (!tested) c.rec.add('broken_links', 'unknown', null, 'There were no further links on the site that could be tested.', extra);
  else if (broken.length)
    c.rec.add('broken_links', 'problem', broken.length, `${broken.length} of the ${plural(tested, 'link')} we tested led to an error page.`, { ...extra, details: broken });
  else c.rec.add('broken_links', 'ok', 0, `All ${plural(tested, 'link')} we tested worked.`, extra);
}

async function checkSpeed(rec: Recorder, check: CheckBrowser, url: string, allowed: boolean): Promise<void> {
  const base = { url, method: 'lab_test' as const };
  const lab = allowed ? await runLab(url, check.debugPort, `${PHONE?.userAgent ?? ''}${uaSuffix}`) : null;
  if (!lab) {
    for (const name of ['main_content_time', 'performance_score'] as const) rec.add(name, 'unknown', null, 'The speed test could not be completed.', base);
    return;
  }
  const seconds = (ms: number): number => Math.round(ms / 100) / 10;
  const setup = 'In a lab test that imitates a mid-range phone on a slow mobile connection';
  if (lab.lcpMs !== null) {
    const s = seconds(lab.lcpMs);
    rec.add('main_content_time', s > 4 ? 'problem' : s > 2.5 ? 'info' : 'ok', s, `${setup}, the main content took about ${s} seconds to appear.`, { ...base, unit: 's' });
  } else rec.add('main_content_time', 'unknown', null, 'The speed test could not measure when the main content appears.', base);
  rec.add('performance_score', lab.score < 50 ? 'problem' : lab.score < 90 ? 'info' : 'ok', lab.score, `${setup}, the page scored ${lab.score} out of 100 for speed.`, { ...base, unit: '/100' });
  if (lab.fcpMs !== null) rec.add('first_content_time', 'info', seconds(lab.fcpMs), `${setup}, something first appeared after about ${seconds(lab.fcpMs)} seconds.`, { ...base, unit: 's' });
  if (lab.speedIndexMs !== null) rec.add('speed_index', 'info', seconds(lab.speedIndexMs), `${setup}, the visible part of the page filled in after about ${seconds(lab.speedIndexMs)} seconds.`, { ...base, unit: 's' });
  if (lab.tbtMs !== null) rec.add('blocking_time', 'info', Math.round(lab.tbtMs), `${setup}, the page was too busy to respond for about ${Math.round(lab.tbtMs)} milliseconds.`, { ...base, unit: 'ms' });
  if (lab.cls !== null) rec.add('layout_shift', 'info', Math.round(lab.cls * 1000) / 1000, 'How much the page jumped around while loading, where 0 means not at all.', base);
}
