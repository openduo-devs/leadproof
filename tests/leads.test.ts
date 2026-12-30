import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { cleanBusinesses, distanceMeters, isBusinessEmail, isDirectoryUrl, isSocialUrl, nameKey, normalizeUrl } from '../src/leads/clean.ts';
import { OsmProvider, toBusiness, type HttpClient } from '../src/leads/osm.ts';
import { parseTag, tagsFor } from '../src/leads/osm-tags.ts';
import type { FoundBusiness } from '../src/leads/provider.ts';
import { keywordFit, rankLead } from '../src/leads/rank.ts';
import { userAgent } from '../src/shared/index.ts';

const source = { provider: 'openstreetmap', url: 'https://www.openstreetmap.org/node/1', retrievedAt: '2026-01-01T00:00:00.000Z' };
const biz = (name: string, extra: Partial<FoundBusiness> = {}): FoundBusiness => ({ name, source, ...extra });

describe('duplicates, chains and closed businesses', () => {
  it('merges the same name nearby and keeps the fuller entry', () => {
    const { kept, removed } = cleanBusinesses([
      biz('The Copper Kettle Ltd', { location: { lat: 51.5, lon: 0 } }),
      biz('Copper Kettle', { location: { lat: 51.5005, lon: 0 }, phone: '555 010 0100' }),
    ]);
    expect(kept).toHaveLength(1);
    expect(kept[0]?.phone).toBe('555 010 0100');
    expect(removed.duplicates).toBe(1);
  });
  it('matches accents, phones in other formats and shared websites', () => {
    expect(nameKey('Café Zoë & Co.')).toBe(nameKey('Cafe Zoe and Co'));
    expect(cleanBusinesses([biz('A One', { phone: '+1 (555) 010-0100' }), biz('Something Else', { phone: '555.010.0100' })]).kept).toHaveLength(1);
    expect(cleanBusinesses([biz('North Shop', { websiteUrl: 'https://www.shop.example.com/a' }), biz('South Shop', { websiteUrl: 'http://shop.example.com' })]).kept).toHaveLength(1);
  });
  it('keeps non-Latin names apart', () => {
    expect(cleanBusinesses([biz('港見そば処'), biz('山田食堂'), biz('Чайная')]).kept).toHaveLength(3);
  });
  it('does not merge two places with one name that are far apart', () => {
    expect(cleanBusinesses([biz('Bella', { location: { lat: 51.5, lon: 0 } }), biz('Bella', { location: { lat: 51.6, lon: 0 } })]).kept).toHaveLength(2);
  });
  it('removes brands, known chains, repeated names and closed places', () => {
    const { kept, removed } = cleanBusinesses([
      biz('Local Gem'), biz('Burger Brand', { chain: true }), biz("McDonald's"), biz('Shut Down', { closed: true }),
      ...[1, 2, 3].map((i) => biz('Many Branches', { location: { lat: 50 + i, lon: 0 } })),
    ]);
    expect(kept.map((k) => k.name)).toEqual(['Local Gem']);
    expect(removed).toEqual({ duplicates: 0, chains: 5, closed: 1 });
  });
  it('skips businesses already in the run', () => {
    expect(cleanBusinesses([biz('Local Gem')], [{ name: 'local gem' }]).kept).toHaveLength(0);
  });
});

describe('contact details and links', () => {
  it('keeps shared mailboxes and drops personal ones', () => {
    for (const ok of ['info@shop.example.com', 'bookings2@gmail.com', 'copperkettle@gmail.com']) expect(isBusinessEmail(ok, 'Copper Kettle'), ok).toBe(true);
    for (const bad of ['jane.smith@gmail.com', 'dave@shop.example.com', 'not-an-email']) expect(isBusinessEmail(bad, 'Copper Kettle'), bad).toBe(false);
  });
  it('tells social pages and listing sites from websites', () => {
    expect(isSocialUrl('https://m.facebook.com/shop')).toBe(true);
    expect(isSocialUrl('https://notfacebook.com/')).toBe(false);
    expect(isDirectoryUrl('https://www.yelp.co.uk/biz/x')).toBe(true);
    expect(normalizeUrl('shop.example.com')).toBe('https://shop.example.com/');
    expect(normalizeUrl('javascript:alert(1)')).toBeNull();
    expect(distanceMeters({ lat: 0, lon: 0 }, { lat: 0, lon: 1 })).toBeGreaterThan(111_000);
  });
});

describe('ranking', () => {
  const base = { websiteStatus: 'has_website' as const, hasContactForm: false, service: 'web design' };
  const p = (type: Parameters<typeof keywordFit>[1][number], severity: number) => ({ type, severity, title: type });
  it('orders by problem severity, reach and fit', () => {
    const high = rankLead({ ...base, problems: [p('no_mobile_layout', 5), p('slow_load', 4)], phone: '1', email: 'a' });
    const medium = rankLead({ ...base, problems: [p('tiny_text', 3)], phone: '1', fit: { level: 'medium', reason: 'Partly.' } });
    const low = rankLead({ ...base, problems: [p('no_directions', 1)], fit: { level: 'low', reason: 'No match.' } });
    expect([high.level, medium.level, low.level]).toEqual(['high', 'medium', 'low']);
    expect(high.score).toBeGreaterThan(medium.score);
    expect(high.reasons).toHaveLength(3);
  });
  it('a business without a website that can be called is a high lead for a web designer', () => {
    expect(rankLead({ ...base, websiteStatus: 'none_found', problems: [p('no_website_found', 5)], phone: '1' }).level).toBe('high');
  });
  it('says so when nobody can be reached', () => {
    expect(rankLead({ ...base, problems: [p('tiny_text', 3)] }).reasons[1]).toMatch(/No public phone/);
  });
  it('does not guess fit for an unknown service', () => {
    expect(keywordFit('window cleaning', ['slow_load']).level).toBe('medium');
  });
});

describe('OpenStreetMap', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'osm-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  let calls: { url: string; body: string }[] = [];
  const place = [{ display_name: 'Harborview, Example', osm_type: 'relation', osm_id: 42, boundingbox: ['1', '2', '3', '4'] }];
  const elements = [
    { type: 'node', id: 7, lat: 1.5, lon: 3.5, tags: { name: 'Alder Bakery', phone: '+1 555 010 0100', website: 'alder.example.com', email: 'info@alder.example.com', operator: 'Jane Private' } },
    { type: 'way', id: 8, center: { lat: 1.6, lon: 3.6 }, tags: { name: 'Social Bakes', website: 'https://facebook.com/socialbakes' } },
    { type: 'node', id: 9, lat: 1, lon: 3, tags: { name: 'Gone Bakery', 'disused:shop': 'bakery' } },
    { type: 'node', id: 10, tags: {} },
  ];
  const http: HttpClient = async (url, init) => {
    calls.push({ url, body: init?.body ?? '' });
    return { status: 200, body: JSON.stringify(init ? { elements } : place) };
  };
  beforeEach(() => { calls = []; });

  it('maps everyday words to tags and refuses anything that is not a plain tag', () => {
    expect(tagsFor('Hair salons')).toContain('shop=hairdresser');
    expect(tagsFor('coffee shop')).toEqual(['amenity=cafe']);
    expect(tagsFor('quantum widgets')).toEqual([]);
    for (const bad of ['shop=bakery"];out;', 'name=x', 'shop=*', 'shop']) expect(parseTag(bad), bad).toBeNull();
  });
  it('searches inside the city, keeps attribution and caches', async () => {
    const osm = new OsmProvider(dir, http, { gapMs: 0, busyMs: 0 });
    const result = await osm.search({ city: 'Harborview', businessType: 'bakery' });
    expect(result.place).toBe('Harborview, Example');
    expect(decodeURIComponent(calls[1]!.body.replaceAll('+', ' '))).toContain('area(3600000042)->.a;(nwr["shop"="bakery"]["name"](area.a););out center tags');
    const [first, social, closed] = result.businesses;
    expect(first).toMatchObject({ name: 'Alder Bakery', websiteUrl: 'https://alder.example.com/', source: { url: 'https://www.openstreetmap.org/node/7', attribution: '© OpenStreetMap contributors' } });
    expect(JSON.stringify(first)).not.toContain('Jane');
    expect(social).toMatchObject({ socialUrls: ['https://facebook.com/socialbakes'] });
    expect(social?.websiteUrl).toBeUndefined();
    expect(closed?.closed).toBe(true);
    await osm.search({ city: 'Harborview', businessType: 'bakery' });
    expect(calls).toHaveLength(2);
    expect(readdirSync(dir)).toContain('nominatim.turn');
  });
  it('keeps a gap between requests', async () => {
    const osm = new OsmProvider(mkdtempSync(path.join(dir, 'gap-')), http, { gapMs: 300, busyMs: 0 });
    const start = Date.now();
    await osm.search({ city: 'A', businessType: 'bakery' });
    await osm.search({ city: 'B', businessType: 'bakery' });
    expect(Date.now() - start).toBeGreaterThanOrEqual(290);
  });
  it('waits once when busy, then gives a clear error', async () => {
    let n = 0;
    const osm = new OsmProvider(mkdtempSync(path.join(dir, 'busy-')), async () => { n++; return { status: 429, body: '' }; }, { gapMs: 0, busyMs: 1 });
    await expect(osm.search({ city: 'A', businessType: 'bakery' })).rejects.toMatchObject({ code: 'BUSY' });
    expect(n).toBe(2);
  });
  it('tries another Overpass server only when the first cannot be reached', async () => {
    const urls: string[] = [];
    const make = (first: () => { status: number; body: string }) => new OsmProvider(mkdtempSync(path.join(dir, 'next-')), async (url, init) => {
      if (!init) return http(url);
      urls.push(url);
      return url.includes('overpass-api.de') ? first() : http(url, init);
    }, { gapMs: 0, busyMs: 1 });
    const found = await make(() => { throw new Error('reset'); }).search({ city: 'A', businessType: 'bakery' });
    expect(found.businesses).toHaveLength(3);
    expect(new Set(urls).size).toBe(2);
    urls.length = 0;
    await expect(make(() => ({ status: 429, body: '' })).search({ city: 'A', businessType: 'bakery' })).rejects.toMatchObject({ code: 'BUSY' });
    expect(new Set(urls).size).toBe(1);
  });
  it('reports an unknown place, an unknown type and no internet', async () => {
    const make = (h: HttpClient) => new OsmProvider(mkdtempSync(path.join(dir, 'err-')), h, { gapMs: 0, busyMs: 0 });
    await expect(make(async () => ({ status: 200, body: '[]' })).search({ city: 'Nowhere', businessType: 'cafe' })).rejects.toMatchObject({ code: 'PLACE_NOT_FOUND' });
    await expect(make(http).search({ city: 'A', businessType: 'quantum widgets' })).rejects.toMatchObject({ code: 'UNKNOWN_TYPE' });
    await expect(make(async () => { throw new Error('offline'); }).search({ city: 'A', businessType: 'cafe' })).rejects.toMatchObject({ code: 'NO_INTERNET' });
  });
  it('names itself in the User-Agent', () => expect(userAgent()).toMatch(/^[\w-]+\/\d/));
  it('ignores entries without a name', () => expect(toBusiness({ type: 'node', id: 1, tags: {} })).toBeNull());
});
