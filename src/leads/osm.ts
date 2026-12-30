/**
 * OpenStreetMap provider.
 * Nominatim policy: https://operations.osmfoundation.org/policies/nominatim/ (max one request a second,
 * identifying User-Agent, cache results, attribution). Overpass: https://wiki.openstreetmap.org/wiki/Overpass_API
 * (identifying User-Agent, no parallel queries, wait after 429 or 406).
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { Guard, GuardError } from '../checks/guard.ts';
import { request } from '../checks/http.ts';
import { APP, Business, HttpUrl } from '../shared/index.ts';
import { cleanPhone, isBusinessEmail, isSocialUrl, normalizeUrl } from './clean.ts';
import { parseTag, tagsFor } from './osm-tags.ts';
import { ProviderError, type FoundBusiness, type LeadProvider, type SearchQuery, type SearchResult } from './provider.ts';

export interface HttpClient {
  (url: string, init?: { method: 'POST'; body: string }): Promise<{ status: number; body: string }>;
}

const DAY = 86_400_000;
const Place = z.object({
  display_name: z.string(), osm_type: z.string().optional(), osm_id: z.number().optional(),
  boundingbox: z.tuple([z.string(), z.string(), z.string(), z.string()]),
});
const Element = z.object({
  type: z.enum(['node', 'way', 'relation']), id: z.number(),
  lat: z.number().optional(), lon: z.number().optional(),
  center: z.object({ lat: z.number(), lon: z.number() }).optional(),
  tags: z.record(z.string(), z.string()).default({}),
});

export function osmClient(): HttpClient {
  return async (url, init) => {
    const guard = new Guard();
    try {
      const res = await request(guard, url, {
        verifyTls: true, timeoutMs: 45_000, maxBytes: 20_000_000, method: init?.method ?? 'GET',
        ...(init ? { body: init.body, headers: { 'content-type': 'application/x-www-form-urlencoded' } } : {}),
      });
      return { status: res.status, body: res.body };
    } finally {
      await guard.close();
    }
  };
}

export class OsmProvider implements LeadProvider {
  readonly id = 'openstreetmap';
  readonly label = 'OpenStreetMap';
  private readonly cacheDir: string;
  private readonly http: HttpClient;
  private readonly waits: { gapMs: number; busyMs: number };

  constructor(cacheDir: string, http: HttpClient = osmClient(), waits = { gapMs: 1100, busyMs: 30_000 }) {
    this.cacheDir = cacheDir;
    this.http = http;
    this.waits = waits;
  }

  async search(query: SearchQuery): Promise<SearchResult> {
    const tags = (query.tags?.length ? query.tags : tagsFor(query.businessType)).map(parseTag).filter((t) => t !== null);
    if (!tags.length) {
      throw new ProviderError('UNKNOWN_TYPE', `No OpenStreetMap tag is known for "${query.businessType}". Pass one with --tags, for example --tags craft=plumber.`);
    }
    const place = await this.geocode(query.city);
    const found = await this.query(place, tags);
    return { place: place.display_name, businesses: found };
  }

  private async geocode(city: string): Promise<z.infer<typeof Place>> {
    const url = `${APP.osm.nominatimUrl}?${new URLSearchParams({ q: city, format: 'jsonv2', limit: '1', 'accept-language': 'en' })}`;
    const body = await this.cached('nominatim', url, 30 * DAY, () => this.http(url));
    const places = Place.array().safeParse(body);
    if (!places.success) throw new ProviderError('BAD_ANSWER', 'OpenStreetMap sent an answer this tool could not read.');
    const place = places.data[0];
    if (!place) throw new ProviderError('PLACE_NOT_FOUND', `OpenStreetMap could not find "${city}". Check the spelling or add the country.`);
    return place;
  }

  private async query(place: z.infer<typeof Place>, tags: { key: string; value: string }[]): Promise<FoundBusiness[]> {
    const [south, north, west, east] = place.boundingbox.map(Number) as [number, number, number, number];
    const isArea = place.osm_type === 'relation' && Number.isSafeInteger(place.osm_id);
    // A point result, such as a village node, has a tiny box, so widen it to about 5 km each way.
    const pad = north - south < 0.02 ? 0.045 : 0;
    const scope = isArea ? '(area.a)' : `(${south - pad},${west - pad},${north + pad},${east + pad})`;
    const parts = tags.map((t) => `nwr["${t.key}"="${t.value}"]["name"]${scope};`).join('');
    const ql = `[out:json][timeout:30];${isArea ? `area(${3_600_000_000 + place.osm_id!})->.a;` : ''}(${parts});out center tags 300;`;
    const body = await this.cached('overpass', ql, DAY, () => this.overpass(ql));
    const parsed = z.object({ elements: z.array(z.unknown()) }).safeParse(body);
    if (!parsed.success) throw new ProviderError('BAD_ANSWER', 'OpenStreetMap sent an answer this tool could not read.');
    return parsed.data.elements.flatMap((raw) => {
      const el = Element.safeParse(raw);
      const business = el.success ? toBusiness(el.data) : null;
      return business ? [business] : [];
    });
  }

  private async overpass(ql: string): Promise<{ status: number; body: string }> {
    const init = { method: 'POST' as const, body: new URLSearchParams({ data: ql }).toString() };
    let failure: unknown;
    for (const url of APP.osm.overpassUrls) {
      try {
        // Any answer counts, "too busy" included. Another server is no way around a limit.
        return await this.http(url, init);
      } catch (err) {
        failure = err;
      }
    }
    throw failure;
  }

  private async cached(kind: string, key: string, maxAge: number, load: () => Promise<{ status: number; body: string }>): Promise<unknown> {
    const file = path.join(this.cacheDir, kind, `${createHash('sha256').update(key).digest('hex').slice(0, 32)}.json`);
    try {
      if (Date.now() - (await stat(file)).mtimeMs < maxAge) return JSON.parse(await readFile(file, 'utf8'));
    } catch {
      // Not cached yet.
    }
    const body = await this.polite(kind, load);
    let json: unknown;
    try {
      json = JSON.parse(body);
    } catch {
      throw new ProviderError('BAD_ANSWER', 'OpenStreetMap sent an answer this tool could not read.');
    }
    // Overpass reports a query that ran out of time inside a normal answer. Do not cache that.
    const remark = (json as { remark?: unknown }).remark;
    if (typeof remark === 'string' && /error|timed out/i.test(remark)) throw new ProviderError('BUSY', 'OpenStreetMap is busy right now. Try again in a few minutes.');
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, body);
    return json;
  }

  /** One request at a time with a gap that also holds between separate commands. */
  private async polite(kind: string, load: () => Promise<{ status: number; body: string }>): Promise<string> {
    for (let attempt = 0; ; attempt++) {
      await this.takeTurn(kind);
      let res: { status: number; body: string };
      try {
        res = await load();
      } catch (err) {
        if (err instanceof GuardError && err.reason === 'timeout') throw new ProviderError('BUSY', 'OpenStreetMap did not answer in time. Try again in a few minutes.');
        throw new ProviderError('NO_INTERNET', 'OpenStreetMap could not be reached. Check your internet connection.');
      }
      if (res.status === 200) return res.body;
      if ([406, 429, 502, 503, 504].includes(res.status) && attempt < 1) {
        await sleep(this.waits.busyMs);
        continue;
      }
      throw new ProviderError('BUSY', `OpenStreetMap is busy or refused the request (${res.status}). Try again later.`);
    }
  }

  private async takeTurn(kind: string): Promise<void> {
    const file = path.join(this.cacheDir, `${kind}.turn`);
    await mkdir(this.cacheDir, { recursive: true });
    const last = await stat(file).then((s) => s.mtimeMs, () => 0);
    const at = Math.max(Date.now(), last + this.waits.gapMs);
    if (!last) await writeFile(file, '');
    // Book the slot before waiting, so another command queues behind it.
    await utimes(file, new Date(at), new Date(at));
    if (at > Date.now()) await sleep(at - Date.now());
  }
}

const CLOSED_KEYS = /^(?:disused|abandoned|was|closed|demolished|removed|razed|historic)(?::|$)/;

export function toBusiness(el: z.infer<typeof Element>): FoundBusiness | null {
  const t = el.tags;
  const name = t.name?.replace(/\s+/g, ' ').trim();
  if (!name) return null;
  const first = (...keys: string[]): string | undefined => keys.map((k) => t[k]?.split(';')[0]?.trim()).find(Boolean);
  const site = normalizeUrl(first('website', 'contact:website', 'url', 'contact:url'));
  const socials = [site, normalizeUrl(first('contact:facebook')), normalizeUrl(first('contact:instagram'))]
    .filter((u): u is string => u !== null && isSocialUrl(u));
  const lat = el.lat ?? el.center?.lat;
  const lon = el.lon ?? el.center?.lon;
  const street = [t['addr:housenumber'], t['addr:street'] ?? t['addr:place']].filter(Boolean).join(' ');
  const address = [street, t['addr:postcode'], t['addr:city']].filter(Boolean).join(', ');
  const phone = cleanPhone(first('phone', 'contact:phone', 'contact:mobile'));
  const email = first('email', 'contact:email');
  const websiteUrl = site && !isSocialUrl(site) ? site : undefined;
  const raw = {
    name: name.slice(0, 200),
    ...(address ? { address } : {}), ...(phone ? { phone } : {}),
    ...(email && isBusinessEmail(email, name, websiteUrl) ? { email } : {}),
    ...(lat !== undefined && lon !== undefined ? { location: { lat, lon } } : {}),
  };
  const ok = Business.safeParse(raw);
  if (!ok.success) return null;
  return {
    ...ok.data,
    ...(websiteUrl && HttpUrl.safeParse(websiteUrl).success ? { websiteUrl } : {}),
    ...(socials.length ? { socialUrls: [...new Set(socials)] } : {}),
    chain: Boolean(t.brand || t['brand:wikidata']),
    closed: Object.keys(t).some((k) => CLOSED_KEYS.test(k)) || /^(?:closed|off)$/i.test(t.opening_hours ?? '') || Boolean(t.end_date) || /\b(?:permanently )?closed\b/i.test(name),
    source: {
      provider: 'openstreetmap',
      url: `https://www.openstreetmap.org/${el.type}/${el.id}`,
      retrievedAt: new Date().toISOString(),
      attribution: APP.osm.attribution,
    },
  };
}
