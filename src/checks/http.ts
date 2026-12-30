import http from 'node:http';
import tls from 'node:tls';
import { setTimeout as sleep } from 'node:timers/promises';
import { APP, userAgent } from '../shared/index.ts';
import { GuardError, type Guard } from './guard.ts';

export interface HttpResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
  finalUrl: string;
}

export interface HttpOptions {
  method?: 'GET' | 'HEAD' | 'POST';
  body?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  /**
   * Website checks leave this off: only Chromium decides whether a certificate is bad, and these
   * requests carry no secrets. API calls turn it on.
   */
  verifyTls?: boolean;
  /** Called before each hop, for example to respect robots.txt on a redirect target. */
  onHop?: (url: string) => void;
}

/** One request with a hard deadline. Each redirect is checked again by the guard. */
export async function request(guard: Guard, url: string, options: HttpOptions = {}): Promise<HttpResult> {
  const deadline = Date.now() + (options.timeoutMs ?? APP.checks.requestTimeoutMs);
  let current = guard.check(url);
  let method = options.method ?? 'GET';
  for (let hop = 0; ; hop++) {
    options.onHop?.(current.href);
    const reply = await once(guard, current, method, options, deadline);
    const location = reply.headers.location;
    if (location && [301, 302, 303, 307, 308].includes(reply.status)) {
      if (hop >= (options.maxRedirects ?? 5)) throw new GuardError('network', 'Too many redirects.');
      current = guard.check(new URL(location, current).href);
      if (method === 'POST' && reply.status <= 303) method = 'GET';
      continue;
    }
    return { ...reply, finalUrl: current.href };
  }
}

async function once(guard: Guard, url: URL, method: string, options: HttpOptions, deadline: number): Promise<Omit<HttpResult, 'finalUrl'>> {
  const left = (): number => Math.max(1, deadline - Date.now());
  const https = url.protocol === 'https:';
  const raw = await guard.connect(url.hostname, Number(url.port) || (https ? 443 : 80), left());
  return new Promise((ok, fail) => {
    const maxBytes = options.maxBytes ?? 1_000_000;
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const socket = https
      ? tls.connect({ socket: raw, ...(/^[\d.]+$|:/.test(host) ? {} : { servername: host }), rejectUnauthorized: options.verifyTls ?? false })
      : raw;
    const stop = (err: Error): void => {
      clearTimeout(timer);
      socket.destroy();
      raw.destroy();
      fail(err instanceof GuardError ? err : new GuardError('network', err.message));
    };
    const timer = setTimeout(() => stop(new GuardError('timeout', 'The request timed out.')), left());
    socket.on('error', stop);
    const req = http.request(
      {
        method,
        host: url.hostname,
        path: url.pathname + url.search,
        headers: {
          host: url.host,
          'user-agent': userAgent(),
          accept: '*/*',
          'accept-encoding': 'identity',
          connection: 'close',
          ...(options.body === undefined ? {} : { 'content-length': String(Buffer.byteLength(options.body)) }),
          ...options.headers,
        },
        createConnection: () => socket,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        const done = (): void => {
          clearTimeout(timer);
          socket.destroy();
          ok({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') });
        };
        res.on('data', (c: Buffer) => {
          size += c.length;
          chunks.push(c);
          if (size > maxBytes) done();
        });
        res.on('end', done);
        res.on('error', stop);
      },
    );
    req.on('error', stop);
    req.end(method === 'POST' ? options.body : undefined);
  });
}

/** Keeps a minimum gap between requests to one host, in this process. */
export class HostPacer {
  private readonly next = new Map<string, number>();
  private readonly gaps = new Map<string, number>();
  setGap(host: string, ms: number): void {
    this.gaps.set(host, ms);
  }
  async wait(url: string): Promise<void> {
    const host = new URL(url).host;
    const now = Date.now();
    const at = Math.max(now, this.next.get(host) ?? 0);
    this.next.set(host, at + (this.gaps.get(host) ?? APP.checks.hostGapMs));
    if (at > now) await sleep(at - now);
  }
}
