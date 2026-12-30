/**
 * Runs inside the web page. It only reads the page: it never clicks, types or submits.
 * It must stay self-contained because Playwright sends its source to the browser.
 */
export interface PageFacts {
  lang: string;
  latin: boolean;
  textLength: number;
  title: string;
  description: string;
  hasViewport: boolean;
  viewportContent: string;
  layoutWidth: number;
  screenWidth: number;
  scrollWidth: number;
  canScrollSideways: boolean;
  /** Share of visible characters shown smaller than 12 px on the phone screen, 0 to 1. */
  tinyTextShare: number;
  smallestTextPx: number;
  telLinks: string[];
  mailLinks: string[];
  phoneTexts: string[];
  hasContactForm: boolean;
  address: string;
  mapLinks: string[];
  hours: string;
  bookingLinks: string[];
  frames: string[];
  links: { url: string; text: string }[];
  challenge: boolean;
}

export function probePage(screenWidth: number): PageFacts {
  const text = (document.body?.innerText ?? '').replace(/[ \t\u00a0]+/g, ' ');
  const flat = text.replace(/\s+/g, ' ');
  const attr = (selector: string, name: string): string => document.querySelector(selector)?.getAttribute(name)?.trim() ?? '';

  const viewportContent = attr('meta[name="viewport" i]', 'content');
  const hasViewport = /width\s*=/i.test(viewportContent) || /initial-scale/i.test(viewportContent);
  const root = document.documentElement;
  const layoutWidth = root.clientWidth || window.innerWidth;
  const scrollWidth = Math.max(root.scrollWidth, document.body?.scrollWidth ?? 0);
  const clipped = [root, document.body].some((el) => el && /hidden|clip/.test(getComputedStyle(el).overflowX));

  // Without a viewport setting phones lay the page out wide, then shrink it to fit the screen.
  const shrink = Math.min(1, screenWidth / Math.max(layoutWidth, 1));
  let total = 0;
  let tiny = 0;
  let smallest = 1000;
  const walker = document.createTreeWalker(document.body ?? root, NodeFilter.SHOW_TEXT);
  for (let seen = 0; walker.nextNode() && seen < 6000; seen++) {
    const chars = (walker.currentNode.textContent ?? '').trim().length;
    const parent = walker.currentNode.parentElement;
    if (!chars || !parent || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(parent.tagName)) continue;
    const box = parent.getBoundingClientRect();
    const style = getComputedStyle(parent);
    if (!box.width || !box.height || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
    const size = Number.parseFloat(style.fontSize) * shrink;
    total += chars;
    if (size < 12) tiny += chars;
    if (size > 0 && size < smallest) smallest = size;
  }

  const anchors = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]'));
  const links = anchors
    .filter((a) => /^https?:$/.test(a.protocol))
    .slice(0, 400)
    .map((a) => ({ url: a.href, text: (a.innerText || a.getAttribute('aria-label') || a.title || '').replace(/\s+/g, ' ').trim().slice(0, 80) }));
  const rawHref = (a: HTMLAnchorElement): string => a.getAttribute('href') ?? '';
  const telLinks = anchors.filter((a) => /^tel:/i.test(rawHref(a))).map((a) => rawHref(a).slice(4));
  const mailLinks = anchors.filter((a) => /^mailto:/i.test(rawHref(a))).map((a) => (rawHref(a).slice(7).split('?')[0] ?? '').trim());
  const frames = Array.from(document.querySelectorAll('iframe[src]')).map((f) => (f as HTMLIFrameElement).src);

  const phoneTexts = (flat.match(/(?:\+|\b0|\(0?|\b)\d[\d ().\/-]{6,17}\d\b/g) ?? [])
    .map((s) => s.trim())
    .filter((s) => {
      const digits = s.replace(/\D/g, '');
      const looksLikeDate = /^\d{1,4}[./-]\d{1,2}[./-]\d{1,4}$/.test(s) || /^(?:19|20)\d\d\s*[-/]\s*(?:19|20)\d\d$/.test(s);
      return digits.length >= 8 && digits.length <= 15 && !looksLikeDate && (/^[+(0]/.test(s) || /[ ().-]/.test(s));
    })
    .slice(0, 5);

  const forms = Array.from(document.forms);
  const hasContactForm =
    forms.some((f) => {
      if (f.getAttribute('role') === 'search' || f.querySelector('input[type="search"], input[type="password"]')) return false;
      const fields = f.querySelectorAll('input:not([type="hidden"]):not([type="submit"]):not([type="checkbox"]), textarea, select').length;
      return Boolean(f.querySelector('textarea')) || (Boolean(f.querySelector('input[type="email"], input[type="tel"], input[name*="mail" i], input[name*="phone" i]')) && fields >= 2);
    }) || frames.some((u) => /typeform|jotform|wufoo|hsforms|hubspot|google\.[a-z.]+\/forms|formstack|cognitoforms|paperform|tally\.so/i.test(u));

  let address = '';
  let hours = '';
  const readData = (node: unknown, depth: number): void => {
    if (!node || typeof node !== 'object' || depth > 6) return;
    if (Array.isArray(node)) {
      for (const item of node) readData(item, depth + 1);
      return;
    }
    const o = node as Record<string, unknown>;
    if (!address && typeof o.streetAddress === 'string' && o.streetAddress.trim())
      address = [o.streetAddress, o.postalCode, o.addressLocality].filter((v) => typeof v === 'string').join(', ');
    if (!hours && (o.openingHours || o.openingHoursSpecification)) hours = 'listed in page data';
    for (const value of Object.values(o)) readData(value, depth + 1);
  };
  for (const script of Array.from(document.querySelectorAll('script[type="application/ld+json"]'))) {
    try {
      readData(JSON.parse(script.textContent ?? ''), 0);
    } catch {
      // Broken data blocks are common and simply ignored.
    }
  }
  const tag = document.querySelector('address, [itemprop="streetAddress"], [itemprop="address"]') as HTMLElement | null;
  if (!address && tag && /\d/.test(tag.innerText)) address = tag.innerText.replace(/\s+/g, ' ').trim();
  if (!address) {
    const street =
      /\b\d{1,5}[a-z]?\s+(?:[\p{L}\d.'-]+\s+){1,4}(?:street|st|road|rd|avenue|ave|boulevard|blvd|lane|ln|drive|dr|way|court|ct|place|pl|square|sq|highway|hwy|parkway|pkwy|terrace|close|crescent)\b[.,]?/iu.exec(flat) ??
      /[\p{L}.-]*(?:straße|strasse|str\.|weg|platz|allee|straat|laan|plein)\s+\d{1,4}\s?[a-z]?\b/iu.exec(flat) ??
      /\b(?:\d{1,4},?\s+)?(?:rue|avenue|place|calle|avenida|plaza|via|viale|piazza|corso|rua|praça|carrer)\s+[\p{L}' .-]{3,40}(?:,?\s*\d{1,4})?\b/iu.exec(flat);
    if (street) address = street[0].trim();
  }
  const day = '(?:mon|tue|wed|thu|fri|sat|sun|lun|mar|mi[eé]|jue|vie|s[aá]b|dom|mer|jeu|ven|sam|dim|mo|di|mi|do|fr|sa|so|gio|seg|ter|qua|qui|sex|ma|wo|vr|za|zo|daily|every ?day|täglich|weekdays|open)';
  const time = '\\d{1,2}(?:[:.h]\\d{2})?\\s*(?:am|pm|a\\.m\\.|p\\.m\\.|uhr|h)?';
  if (!hours) {
    const m = new RegExp(`\\b${day}[\\p{L}.]*\\b[^\\d]{0,40}${time}\\s*(?:-|–|—|to|until|a|à|bis|alle|tot)\\s*${time}`, 'iu').exec(flat) ?? /\b(?:open 24 hours|24\/7|open 24\/7)\b/i.exec(flat);
    if (m) hours = m[0].slice(0, 120);
  }

  const isMap = (u: string): boolean => /google\.[a-z.]+\/maps|maps\.google|goo\.gl\/maps|maps\.app\.goo\.gl|maps\.apple\.com|openstreetmap\.org|waze\.com|bing\.com\/maps|mapbox|what3words/i.test(u);
  const mapLinks = [...links.map((l) => l.url), ...frames].filter(isMap).slice(0, 3);

  const bookingHost = /opentable|resy\.com|calendly|booksy|fresha|treatwell|squareup|square\.site|acuityscheduling|setmore|simplybook|mindbody|vagaro|doordash|ubereats|deliveroo|grubhub|toasttab|just-?eat|chownow|sevenrooms|thefork|doctolib|zocdoc|cal\.com|bookwhen/i;
  const bookingWord = /\b(?:book(?:ing)?s?|reserv\w*|appointment|schedule|order (?:online|now|here)|start (?:your )?order|get a quote|request a quote|free quote|buchen|termin|bestellen|réserver|rendez-vous|commander|devis|cita|pedir|prenota\w*|ordina|agendar|marcar|afspraak|boeken)\b/i;
  const buttons = Array.from(document.querySelectorAll('button, [role="button"]')).map((b) => ((b as HTMLElement).innerText || '').trim()).filter((t) => t.length < 60 && bookingWord.test(t));
  const bookingLinks = [
    ...links.filter((l) => bookingHost.test(l.url) || bookingWord.test(l.text)).map((l) => l.url),
    ...frames.filter((u) => bookingHost.test(u)),
    ...buttons,
  ].slice(0, 5);

  const letters = flat.match(/\p{L}/gu)?.length ?? 0;
  const latinLetters = flat.match(/\p{Script=Latin}/gu)?.length ?? 0;
  const challenge =
    flat.length < 1500 &&
    (/just a moment|attention required|verify(?:ing)? (?:that )?you are (?:a )?human|checking your browser|are you a robot|access denied|enable javascript and cookies|unusual traffic|request blocked|pardon our interruption/i.test(`${document.title} ${flat}`) ||
      Boolean(document.querySelector('#challenge-form, [id^="cf-chl"], script[src*="challenge-platform"], iframe[src*="captcha"]')));

  return {
    lang: (root.lang || '').toLowerCase().split('-')[0] ?? '',
    latin: letters === 0 || latinLetters / letters > 0.8,
    textLength: flat.trim().length,
    title: document.title.trim().slice(0, 300),
    description: attr('meta[name="description" i]', 'content').slice(0, 500),
    hasViewport,
    viewportContent: viewportContent.slice(0, 200),
    layoutWidth,
    screenWidth,
    scrollWidth,
    canScrollSideways: !clipped && scrollWidth > layoutWidth + 8,
    tinyTextShare: total ? tiny / total : 0,
    smallestTextPx: smallest === 1000 ? 0 : Math.round(smallest * 10) / 10,
    telLinks, mailLinks, phoneTexts, hasContactForm,
    address: address.slice(0, 200),
    mapLinks,
    hours,
    bookingLinks,
    frames: frames.slice(0, 20),
    links,
    challenge,
  };
}
