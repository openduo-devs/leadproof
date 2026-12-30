import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { googleKey, googleSuggestions } from '../src/leads/google-places.ts';

const q = { city: 'Harborview', businessType: 'cafes' };
const place = (name: string, more: object = {}): object => ({ displayName: { text: name }, businessStatus: 'OPERATIONAL', ...more });
const reply = (status: number, body: object) => ({ status, body: JSON.stringify(body) });

describe('Google suggestions', () => {
  it('drops closed places, notes listed websites and stops after three requests', async () => {
    const sent: { pageToken?: string; textQuery: string }[] = [];
    const list = await googleSuggestions(q, 'k', async (body) => {
      sent.push(JSON.parse(body) as (typeof sent)[0]);
      return reply(200, { places: [place('Open'), place('Site', { websiteUri: 'https://site.example.com' }), place('Shut', { businessStatus: 'CLOSED_PERMANENTLY' })], nextPageToken: `t${sent.length}` });
    });
    expect(sent.map((s) => s.pageToken)).toEqual([undefined, 't1', 't2']);
    expect(sent[0]?.textQuery).toBe('cafes in Harborview');
    expect(list.slice(0, 2)).toEqual([{ name: 'Open', websiteListed: false }, { name: 'Site', websiteListed: true }]);
    expect(list).toHaveLength(6);
  });
  it('explains errors without showing the key', async () => {
    const attempt = (status: number) => googleSuggestions(q, 'secret-key', async () => reply(status, {}));
    await expect(attempt(403)).rejects.toThrow(/billing/);
    await expect(attempt(403)).rejects.not.toThrow(/secret-key/);
    await expect(attempt(429)).rejects.toMatchObject({ code: 'BUSY' });
    await expect(googleSuggestions(q, 'k', async () => { throw new Error('x'); })).rejects.toMatchObject({ code: 'NO_INTERNET' });
    expect(await googleSuggestions(q, 'k', async () => reply(200, {}))).toEqual([]);
  });
  it('reads the key only from the file', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'key-'));
    const file = path.join(dir, '.env');
    expect(googleKey(file)).toBeNull();
    writeFileSync(file, 'GOOGLE_MAPS_API_KEY=\n');
    expect(googleKey(file)).toBeNull();
    writeFileSync(file, 'GOOGLE_MAPS_API_KEY=abc\n');
    expect(googleKey(file)).toBe('abc');
    rmSync(dir, { recursive: true });
  });
});
