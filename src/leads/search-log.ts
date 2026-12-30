/**
 * Proof that a web search really happened. During a server run the server writes down every search result
 * it sees in Claude's output, and the commands accept only queries and links found there.
 * Runs started inside Claude Code have no such record, so there the links are taken as given.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import type { Store } from './store.ts';

export interface SearchLog {
  hasQuery(query: string): boolean;
  hasLink(url: string): boolean;
}

const plain = (s: string): string => s.toLowerCase().replace(/["'“”‘’`]/g, '').replace(/\s+/g, ' ').trim();
/** Same page, whatever the protocol, "www." or a slash at the end. */
const linkKey = (url: string): string => url.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/#.*$/, '').replace(/[/.,;:]+$/, '').toLowerCase();
const LINK = /https?:\/\/[^\s"'<>\\)\]}]+/gi;

/** Synchronous on purpose: the next command may start right after this result. */
export function recordSearch(store: Store, runId: string, query: string, text: string): void {
  appendFileSync(store.searchLogPath(runId), `${JSON.stringify({ query, links: [...new Set(text.match(LINK) ?? [])] })}\n`);
}

export function readSearchLog(store: Store, runId: string): SearchLog {
  let text = '';
  try {
    text = readFileSync(store.searchLogPath(runId), 'utf8');
  } catch {
    // No search was seen yet, so nothing can be proven.
  }
  const entries = text.split('\n').filter(Boolean).map((l) => JSON.parse(l) as { query: string; links: string[] });
  const queries = new Set(entries.map((e) => plain(e.query)));
  const links = new Set(entries.flatMap((e) => e.links.map(linkKey)));
  return { hasQuery: (q) => queries.has(plain(q)), hasLink: (u) => links.has(linkKey(u)) };
}
