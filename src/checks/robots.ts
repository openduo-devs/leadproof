import robotsParserModule from 'robots-parser';
import { APP } from '../shared/index.ts';
import type { Guard } from './guard.ts';
import { request, type HostPacer } from './http.ts';

// The package is CommonJS, so its default export needs unwrapping under strict ESM types.
const robotsParser = robotsParserModule as unknown as (url: string, contents: string) => {
  isAllowed(url: string, ua?: string): boolean | undefined;
  getCrawlDelay(ua?: string): number | undefined;
};

export interface Robots {
  allowed(url: string): boolean;
  /** Set when robots.txt answered with a server error, which RFC 9309 treats as "stay out". */
  serverError: boolean;
}

const cache = new WeakMap<Guard, Map<string, Promise<Robots>>>();

export function robotsFor(guard: Guard, url: string, pacer: HostPacer): Promise<Robots> {
  const origin = new URL(url).origin;
  let known = cache.get(guard);
  if (!known) cache.set(guard, (known = new Map()));
  let entry = known.get(origin);
  if (!entry) known.set(origin, (entry = load(guard, origin, pacer)));
  return entry;
}

async function load(guard: Guard, origin: string, pacer: HostPacer): Promise<Robots> {
  const open: Robots = { allowed: () => true, serverError: false };
  try {
    await pacer.wait(origin);
    const res = await request(guard, `${origin}/robots.txt`, { maxBytes: 500_000 });
    if (res.status >= 500) return { allowed: () => false, serverError: true };
    if (res.status !== 200 || /<html|<!doctype/i.test(res.body.slice(0, 300))) return open;
    const rules = robotsParser(`${origin}/robots.txt`, res.body);
    const delay = rules.getCrawlDelay(APP.name);
    if (delay && delay > 0) pacer.setGap(new URL(origin).host, Math.min(delay, 10) * 1000);
    return { allowed: (u) => rules.isAllowed(u, APP.name) !== false, serverError: false };
  } catch {
    // No answer at all. The page request that follows decides whether the site is reachable.
    return open;
  }
}
