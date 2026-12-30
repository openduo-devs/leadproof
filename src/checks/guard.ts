/**
 * Network guard. Every request made while checking a website goes through here, including all
 * traffic from Chromium and Lighthouse, so redirects, scripts and images cannot reach this
 * computer or the local network. DNS is resolved once and the checked address is the one
 * connected to, which also stops DNS rebinding.
 */
import dns from 'node:dns/promises';
import http from 'node:http';
import net, { type AddressInfo, type Socket } from 'node:net';
import ipaddr from 'ipaddr.js';

export type GuardReason = 'blocked' | 'dns' | 'refused' | 'timeout' | 'upstream' | 'network';

export class GuardError extends Error {
  readonly reason: GuardReason;
  constructor(reason: GuardReason, message: string) {
    super(message);
    this.name = 'GuardError';
    this.reason = reason;
  }
}

export interface GuardOptions {
  /** Tests only: loopback ports of local fixture sites. There is no flag or variable that sets this. */
  allowLoopbackPorts?: readonly number[];
  /** Replaceable for tests. */
  resolve?: (host: string) => Promise<string[]>;
  /** Outgoing proxy, normally taken from HTTPS_PROXY. null turns it off. */
  upstream?: string | null;
}

const ALLOWED_PORTS = new Set([80, 443, 8080, 8443]);
const LOCAL_NAMES = /(?:^|\.)(?:localhost|local|localdomain|internal|intranet|lan|home|corp|private|home\.arpa|onion)\.?$/i;

/** True only for ordinary public addresses. Anything unusual is treated as private. */
export function isPublicAddress(address: string): boolean {
  if (!ipaddr.isValid(address)) return false;
  const ip = ipaddr.parse(address);
  if (ip instanceof ipaddr.IPv6) {
    if (ip.isIPv4MappedAddress()) return isPublicAddress(ip.toIPv4Address().toString());
    // 64:ff9b::/96 wraps an IPv4 address, so judge the address inside it
    if (ip.range() === 'rfc6052') return isPublicAddress(new ipaddr.IPv4(ip.toByteArray().slice(12)).toString());
    // only 2000::/3 is public unicast space today
    return ip.range() === 'unicast' && ((ip.parts[0] ?? 0) & 0xe000) === 0x2000;
  }
  return ip.range() === 'unicast';
}

const stripBrackets = (host: string): string => host.replace(/^\[|\]$/g, '');

/** Checks everything that can be judged from the URL itself. Throws GuardError. */
export function assertPublicUrl(input: string, allowLoopbackPorts: readonly number[] = []): URL {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new GuardError('blocked', 'That is not a valid web address.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new GuardError('blocked', 'Only http and https addresses can be checked.');
  if (url.username || url.password) throw new GuardError('blocked', 'Web addresses with a user name or password are not allowed.');
  assertPublicHost(url.hostname, Number(url.port) || (url.protocol === 'https:' ? 443 : 80), allowLoopbackPorts);
  return url;
}

function assertPublicHost(hostname: string, port: number, allowLoopbackPorts: readonly number[]): void {
  const host = stripBrackets(hostname);
  if (host === '127.0.0.1' && allowLoopbackPorts.includes(port)) return;
  if (!ALLOWED_PORTS.has(port)) throw new GuardError('blocked', `Port ${port} is not allowed.`);
  if (net.isIP(host)) {
    if (!isPublicAddress(host)) throw new GuardError('blocked', 'Local and private network addresses are not allowed.');
    return;
  }
  if (!host.includes('.') || LOCAL_NAMES.test(host)) throw new GuardError('blocked', 'Local network names are not allowed.');
}

const systemResolve = async (host: string): Promise<string[]> => (await dns.lookup(host, { all: true, verbatim: true })).map((a) => a.address);

function upstreamFromEnv(host: string): string | null {
  const env = process.env;
  const proxy = env.HTTPS_PROXY || env.https_proxy;
  if (!proxy) return null;
  const skip = (env.NO_PROXY || env.no_proxy || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const h = host.toLowerCase();
  if (skip.some((s) => s === '*' || h === s || h.endsWith(s.startsWith('.') ? s : `.${s}`))) return null;
  return proxy;
}

export class Guard {
  /** Why the last connection to a host failed. Chromium hides this behind one generic error. */
  readonly failures = new Map<string, GuardReason>();
  private readonly loopback: readonly number[];
  private readonly resolve: (host: string) => Promise<string[]>;
  private readonly upstreamOption: string | null | undefined;
  private server: http.Server | undefined;
  private readonly sockets = new Set<Socket>();

  constructor(options: GuardOptions = {}) {
    this.loopback = options.allowLoopbackPorts ?? [];
    this.resolve = options.resolve ?? systemResolve;
    this.upstreamOption = options.upstream;
  }

  check(url: string): URL {
    return assertPublicUrl(url, this.loopback);
  }

  usesUpstream(host: string): boolean {
    return this.upstreamFor(host) !== null;
  }

  private upstreamFor(host: string): string | null {
    if (host === '127.0.0.1') return null;
    return this.upstreamOption === undefined ? upstreamFromEnv(host) : this.upstreamOption;
  }

  /** Opens a TCP connection to a checked public address. */
  async connect(hostname: string, port: number, timeoutMs = 12_000): Promise<Socket> {
    const key = `${stripBrackets(hostname)}:${port}`;
    try {
      const socket = await this.connectInner(stripBrackets(hostname), port, timeoutMs);
      this.failures.delete(key);
      return socket;
    } catch (err) {
      const reason = err instanceof GuardError ? err.reason : 'network';
      this.failures.set(key, reason);
      throw err instanceof GuardError ? err : new GuardError('network', 'The connection failed.');
    }
  }

  private async connectInner(host: string, port: number, timeoutMs: number): Promise<Socket> {
    assertPublicHost(host, port, this.loopback);
    if (host === '127.0.0.1') return tcp({ host, port }, timeoutMs);

    const upstream = this.upstreamFor(host);
    let addresses: string[] = [];
    if (net.isIP(host)) addresses = [host];
    else {
      try {
        addresses = await this.resolve(host);
      } catch (err) {
        // Behind a company proxy local DNS often cannot see public names. The proxy resolves them.
        const temporary = (err as NodeJS.ErrnoException).code === 'EAI_AGAIN';
        if (!upstream) throw new GuardError(temporary ? 'network' : 'dns', `${host} could not be found.`);
      }
    }
    // One private answer is enough to refuse: mixed answers are how rebinding attacks work.
    if (addresses.some((a) => !isPublicAddress(a))) throw new GuardError('blocked', `${host} points to a private network address.`);
    if (upstream) return viaUpstream(upstream, host, port, timeoutMs);
    if (!addresses.length) throw new GuardError('dns', `${host} could not be found.`);
    const pinned = addresses.map((address) => ({ address, family: net.isIP(address) }));
    return tcp(
      {
        host, port, autoSelectFamily: true,
        lookup: (_h, opts, cb) => {
          const first = pinned[0]!;
          if (opts.all) (cb as unknown as (e: null, a: typeof pinned) => void)(null, pinned);
          else cb(null, first.address, first.family);
        },
      },
      timeoutMs,
    );
  }

  /** Starts a forward proxy for Chromium on a random loopback port. */
  async listen(): Promise<string> {
    if (this.server) return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    const server = http.createServer((req, res) => void this.forward(req, res));
    server.on('connection', (s) => this.track(s));
    server.on('connect', (req, client: Socket, head: Buffer) => {
      client.on('error', () => client.destroy());
      const target = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(req.url ?? '');
      if (!target) return void client.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      this.connect(target[1]!, Number(target[2])).then(
        (remote) => {
          this.track(remote);
          remote.on('error', () => client.destroy());
          remote.on('close', () => client.destroy());
          client.on('close', () => remote.destroy());
          client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          if (head.length) remote.write(head);
          remote.pipe(client);
          client.pipe(remote);
        },
        (err: GuardError) => client.end(`HTTP/1.1 ${err.reason === 'blocked' ? '403 Forbidden' : '502 Bad Gateway'}\r\ncontent-length: 0\r\n\r\n`),
      );
    });
    await new Promise<void>((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
    this.server = server;
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  /** Plain http requests arrive with an absolute URL instead of CONNECT. */
  private async forward(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      const url = this.check(req.url ?? '');
      const socket = await this.connect(url.hostname, Number(url.port) || 80);
      this.track(socket);
      const headers = { ...req.headers };
      delete headers['proxy-connection'];
      delete headers['proxy-authorization'];
      const out = http.request(
        { method: req.method, path: url.pathname + url.search, headers: { ...headers, connection: 'close' }, createConnection: () => socket },
        (reply) => {
          res.writeHead(reply.statusCode ?? 502, reply.headers);
          reply.pipe(res);
          reply.on('error', () => res.destroy());
        },
      );
      out.on('error', () => (res.headersSent ? res.destroy() : res.writeHead(502, { 'x-guard': 'network' }).end()));
      res.on('close', () => socket.destroy());
      req.pipe(out);
    } catch (err) {
      const reason = err instanceof GuardError ? err.reason : 'network';
      if (!res.headersSent) res.writeHead(reason === 'blocked' ? 403 : 502, { 'x-guard': reason });
      res.end();
    }
  }

  private track(s: Socket): void {
    this.sockets.add(s);
    s.once('close', () => this.sockets.delete(s));
  }

  async close(): Promise<void> {
    for (const s of this.sockets) s.destroy();
    const server = this.server;
    this.server = undefined;
    if (server) await new Promise<void>((ok) => server.close(() => ok()));
  }
}

function tcp(options: net.TcpNetConnectOpts, timeoutMs: number): Promise<Socket> {
  return new Promise((ok, fail) => {
    const socket = net.connect(options);
    const timer = setTimeout(() => {
      socket.destroy();
      fail(new GuardError('timeout', 'The connection timed out.'));
    }, timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.removeAllListeners('error');
      socket.on('error', () => socket.destroy());
      ok(socket);
    });
    socket.once('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      const codes = [err.code, ...(((err as unknown as AggregateError).errors as NodeJS.ErrnoException[] | undefined) ?? []).map((e) => e.code)];
      const reason: GuardReason = codes.includes('ECONNREFUSED') ? 'refused' : codes.includes('ETIMEDOUT') ? 'timeout' : 'network';
      fail(new GuardError(reason, 'The connection failed.'));
    });
  });
}

async function viaUpstream(proxy: string, host: string, port: number, timeoutMs: number): Promise<Socket> {
  const url = new URL(proxy);
  const socket = await tcp({ host: stripBrackets(url.hostname), port: Number(url.port) || 80 }, timeoutMs).catch(() => {
    throw new GuardError('upstream', 'The network proxy could not be reached.');
  });
  const target = host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`;
  const auth = url.username
    ? `Proxy-Authorization: Basic ${Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString('base64')}\r\n`
    : '';
  return new Promise((ok, fail) => {
    let buffer = Buffer.alloc(0);
    const stop = (message: string): void => {
      clearTimeout(timer);
      socket.destroy();
      fail(new GuardError('upstream', message));
    };
    const timer = setTimeout(() => stop('The network proxy did not answer.'), timeoutMs);
    const onClose = (): void => stop('The network proxy closed the connection.');
    const onData = (chunk: Buffer): void => {
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf('\r\n\r\n');
      if (end < 0) return buffer.length > 16_384 ? stop('The network proxy sent a bad answer.') : undefined;
      if (!/^HTTP\/1\.[01] 2\d\d/.test(buffer.toString('latin1', 0, end))) return stop(`The network proxy refused ${host}.`);
      clearTimeout(timer);
      socket.off('data', onData).off('close', onClose);
      socket.pause();
      if (buffer.length > end + 4) socket.unshift(buffer.subarray(end + 4));
      ok(socket);
    };
    socket.on('data', onData).on('close', onClose);
    socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${auth}\r\n`);
  });
}
