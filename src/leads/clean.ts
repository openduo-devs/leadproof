import type { FoundBusiness } from './provider.ts';

const SOCIAL = /(?:^|\.)(?:facebook\.com|fb\.com|fb\.me|instagram\.com|twitter\.com|x\.com|tiktok\.com|linkedin\.com|youtube\.com|pinterest\.[a-z.]+|linktr\.ee|wa\.me|whatsapp\.com|threads\.net)$/i;
/** Listing sites describe a business but are not its own website. */
const DIRECTORY = /(?:^|\.)(?:yelp\.[a-z.]+|tripadvisor\.[a-z.]+|yellowpages\.[a-z.]+|yell\.com|foursquare\.com|google\.[a-z.]+|goo\.gl|maps\.app\.goo\.gl|apple\.com|bing\.com|opentable\.[a-z.]+|doordash\.com|ubereats\.com|grubhub\.com|just-?eat\.[a-z.]+|deliveroo\.[a-z.]+|booking\.com|mapquest\.com|bbb\.org|nextdoor\.com|openstreetmap\.org|wikipedia\.org|thumbtack\.com|angi\.com|healthgrades\.com|zocdoc\.com|trustpilot\.com|checkatrade\.com)$/i;

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
};
export const isSocialUrl = (url: string): boolean => SOCIAL.test(hostOf(url));
export const isGoogleUrl = (url: string): boolean => /(?:^|\.)(?:google\.[a-z]{2,3}(?:\.[a-z]{2})?|googleapis\.com|goo\.gl)$/.test(hostOf(url));
export const isDirectoryUrl = (url: string): boolean => DIRECTORY.test(hostOf(url));

/** Turns "shop.example.com" into a full address. Returns null for anything that is not a web address. */
export function normalizeUrl(input: string | undefined): string | null {
  const text = input?.trim();
  if (!text || /\s/.test(text)) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[^/]+:\d+/.test(text) ? text : `https://${text}`);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname.includes('.') && !url.username ? url.href : null;
  } catch {
    return null;
  }
}

export function cleanPhone(input: string | undefined): string | undefined {
  const text = input?.replace(/^tel:/i, '').replace(/[^\d+()\-./ x]/g, '').replace(/\s+/g, ' ').trim();
  const digits = text?.replace(/\D/g, '').length ?? 0;
  return text && digits >= 6 && digits <= 17 ? text : undefined;
}

const ROLE = /^(?:info|contact|contacto|contatti|kontakt|hello|hi|hola|office|mail|email|post|admin|enquir\w*|inquir\w*|sales|shop|store|booking\w*|reserv\w*|reception|appointments?|orders?|support|service|help|team|studio|salon|clinic|practice|restaurant|cafe|hotel|bar|buero|büro|praxis|accueil|bonjour|general|customer\w*|manager|front ?desk|welcome|events|catering)[\d._-]*$/i;
const plainText = (s: string): string => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

/** Keeps shared business mailboxes and drops addresses that look like a person's own. */
export function isBusinessEmail(email: string, businessName: string, websiteUrl?: string): boolean {
  const [local = '', domain = ''] = email.toLowerCase().split('@');
  if (!local || !domain.includes('.')) return false;
  if (ROLE.test(local)) return true;
  const words = plainText(businessName).split(/[^a-z0-9]+/).filter((w) => w.length >= 4);
  if (words.some((w) => plainText(local).includes(w))) return true;
  const site = websiteUrl ? hostOf(websiteUrl).replace(/^www\./, '') : '';
  return Boolean(site) && local === site.split('.')[0];
}

const SUFFIX = /\b(?:ltd|limited|llc|inc|incorporated|co|corp|company|plc|gmbh|ag|kg|ug|e\.?k|s\.?r\.?l|s\.?a\.?s?|s\.?l|b\.?v|pty|the)\b\.?/g;
export function nameKey(name: string): string {
  return plainText(name).replace(/&/g, ' and ').replace(/['’`]/g, '').replace(SUFFIX, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

const CHAINS = new Set(
  ['mcdonalds', 'starbucks', 'subway', 'burger king', 'kfc', 'dominos', 'dominos pizza', 'pizza hut', 'dunkin', 'dunkin donuts', 'taco bell', 'wendys', 'chipotle',
    'costa', 'costa coffee', 'pret a manger', 'greggs', 'nandos', 'tim hortons', 'papa johns', 'little caesars', 'five guys', 'supercuts', 'great clips', 'sport clips',
    'jiffy lube', 'midas', 'kwik fit', 'halfords', 'walgreens', 'cvs', 'boots', 'specsavers', 'anytime fitness', 'planet fitness', 'holiday inn', 'ibis', 'premier inn', 'travelodge'],
);

export function distanceMeters(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lon - a.lon) * rad) / 2) ** 2;
  return Math.round(12_742_000 * Math.asin(Math.min(1, Math.sqrt(h))));
}

type Comparable = Pick<FoundBusiness, 'name' | 'phone' | 'location' | 'websiteUrl'>;
const digits = (p: string | undefined): string => (p ?? '').replace(/\D/g, '').slice(-9);

export function isSameBusiness(a: Comparable, b: Comparable): boolean {
  const sameName = nameKey(a.name) === nameKey(b.name) && nameKey(a.name) !== '';
  const samePhone = digits(a.phone).length >= 7 && digits(a.phone) === digits(b.phone);
  const siteA = a.websiteUrl ? hostOf(a.websiteUrl).replace(/^www\./, '') : '';
  const sameSite = siteA !== '' && b.websiteUrl !== undefined && siteA === hostOf(b.websiteUrl).replace(/^www\./, '') && !isDirectoryUrl(a.websiteUrl!);
  if (sameSite || samePhone) return true;
  if (!sameName) return false;
  // Same name far apart is another branch, which the chain rule handles.
  return !a.location || !b.location || distanceMeters(a.location, b.location) < 250;
}

export interface CleanResult {
  kept: FoundBusiness[];
  removed: { duplicates: number; chains: number; closed: number };
}

/** Drops closed businesses, chains and duplicates, and keeps the entry with the most contact details. */
export function cleanBusinesses(input: FoundBusiness[], existing: Comparable[] = []): CleanResult {
  const removed = { duplicates: 0, chains: 0, closed: 0 };
  const open = input.filter((b) => !b.closed || (removed.closed++, false));

  const unique: FoundBusiness[] = [];
  for (const b of [...open].sort((x, y) => details(y) - details(x))) {
    if (existing.some((e) => isSameBusiness(e, b)) || unique.some((u) => isSameBusiness(u, b))) removed.duplicates++;
    else unique.push(b);
  }
  // Three or more separate places with one name are treated as a chain.
  const count = new Map<string, number>();
  for (const b of unique) count.set(nameKey(b.name), (count.get(nameKey(b.name)) ?? 0) + 1);
  const kept = unique.filter((b) => !(b.chain || CHAINS.has(nameKey(b.name)) || (nameKey(b.name) !== '' && (count.get(nameKey(b.name)) ?? 0) >= 3)) || (removed.chains++, false));
  return { kept, removed };
}

const details = (b: FoundBusiness): number => Number(Boolean(b.phone)) * 3 + Number(Boolean(b.email)) * 2 + Number(Boolean(b.websiteUrl)) * 2 + Number(Boolean(b.address));
export const contactScore = details;
