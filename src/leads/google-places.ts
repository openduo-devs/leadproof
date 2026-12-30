/**
 * Optional: live suggestions from Google's official Places API, with the user's own key.
 * Google's terms forbid saving names, addresses and other Maps content, so nothing here is written to
 * disk. The suggestions only tell Claude what to search for. A lead is saved from another source.
 * Terms: https://cloud.google.com/maps-platform/terms (3.2.3)
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { z } from 'zod';
import { Guard } from '../checks/guard.ts';
import { request } from '../checks/http.ts';
import { APP } from '../shared/index.ts';
import { ProviderError } from './provider.ts';
import { projectRoot } from './store.ts';

export const GOOGLE_KEY = 'GOOGLE_MAPS_API_KEY';

/** Only the .env file is read, so the key never has to be in the environment that Claude gets. */
export function googleKey(file = path.join(projectRoot(), '.env')): string | null {
  return (existsSync(file) && parseEnv(readFileSync(file, 'utf8'))[GOOGLE_KEY]?.trim()) || null;
}

const Answer = z.object({
  places: z.array(z.object({
    displayName: z.object({ text: z.string() }).optional(),
    formattedAddress: z.string().optional(),
    websiteUri: z.string().optional(),
    businessStatus: z.string().optional(),
  })).default([]),
  nextPageToken: z.string().optional(),
});

export interface Suggestion { name: string; address?: string; websiteListed: boolean }
export type PlacesClient = (body: string, key: string) => Promise<{ status: number; body: string }>;

const client: PlacesClient = async (body, key) => {
  const guard = new Guard();
  try {
    return await request(guard, APP.google.searchUrl, {
      method: 'POST', body, verifyTls: true, timeoutMs: 20_000, maxRedirects: 0,
      headers: {
        'content-type': 'application/json', 'x-goog-api-key': key,
        'x-goog-fieldmask': 'places.displayName,places.formattedAddress,places.websiteUri,places.businessStatus,nextPageToken',
      },
    });
  } finally {
    await guard.close();
  }
};

export async function googleSuggestions(query: { city: string; businessType: string }, key: string, send: PlacesClient = client): Promise<Suggestion[]> {
  const found: Suggestion[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < APP.google.maxRequestsPerRun; page++) {
    let res: { status: number; body: string };
    try {
      res = await send(JSON.stringify({ textQuery: `${query.businessType} in ${query.city}`, pageSize: 20, ...(pageToken ? { pageToken } : {}) }), key);
    } catch {
      if (found.length) break;
      throw new ProviderError('NO_INTERNET', 'Google could not be reached.');
    }
    if (res.status !== 200) {
      if (found.length) break;
      if (res.status === 429) throw new ProviderError('BUSY', 'The Google quota is used up. The run can go on without it.');
      throw new ProviderError('BAD_ANSWER', `Google refused the request (${res.status}). Check that the key is right, billing is on and "Places API (New)" is enabled.`);
    }
    let answer: z.infer<typeof Answer>;
    try {
      answer = Answer.parse(JSON.parse(res.body));
    } catch {
      throw new ProviderError('BAD_ANSWER', 'Google sent an answer this tool could not read.');
    }
    for (const p of answer.places) {
      if (!p.displayName || (p.businessStatus && p.businessStatus !== 'OPERATIONAL')) continue;
      found.push({ name: p.displayName.text, ...(p.formattedAddress ? { address: p.formattedAddress } : {}), websiteListed: Boolean(p.websiteUri) });
    }
    pageToken = answer.nextPageToken;
    if (!pageToken) break;
  }
  return found;
}
