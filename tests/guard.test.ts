import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertPublicUrl, Guard, GuardError, isPublicAddress } from '../src/checks/guard.ts';
import { request } from '../src/checks/http.ts';
import { startSite, type FixtureSite } from '../fixtures/sites.tsx';

describe('address rules', () => {
  it.each(['8.8.8.8', '93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946', '::ffff:8.8.8.8', '64:ff9b::808:808'])('allows public %s', (a) => {
    expect(isPublicAddress(a)).toBe(true);
  });
  it.each([
    '127.0.0.1', '127.9.9.9', '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
    '255.255.255.255', '224.0.0.1', '240.0.0.1', '198.18.0.1', '192.0.2.1', '::', '::1', 'fe80::1', 'fc00::1', 'fd12::1', 'ff02::1',
    '::ffff:127.0.0.1', '::ffff:10.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::', '2001:db8::1', 'not an ip',
  ])('blocks %s', (a) => {
    expect(isPublicAddress(a)).toBe(false);
  });
});

describe('url rules', () => {
  it.each([
    'http://localhost/', 'http://LOCALHOST.', 'http://app.localhost/', 'http://printer.local/', 'http://intranet/', 'http://router.lan/',
    'http://127.0.0.1/', 'http://127.1/', 'http://2130706433/', 'http://0x7f000001/', 'http://0177.0.0.1/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/',
    'http://169.254.169.254/latest/meta-data/', 'http://metadata.google.internal/', 'http://192.168.0.1:8080/',
    'file:///etc/passwd', 'ftp://shop.test/', 'javascript:alert(1)', 'http://user:pw@shop.example.com/', 'http://shop.example.com:22/', 'http://shop.example.com:4620/', 'nonsense',
  ])('blocks %s', (u) => {
    expect(() => assertPublicUrl(u)).toThrow(GuardError);
  });
  it('allows ordinary sites', () => {
    expect(assertPublicUrl('https://shop.example.com/a?b=c').host).toBe('shop.example.com');
    expect(assertPublicUrl('http://shop.example.com:8080/').port).toBe('8080');
  });
  it('allows loopback only for ports a test names', () => {
    expect(() => assertPublicUrl('http://127.0.0.1:5000/', [5001])).toThrow(GuardError);
    expect(assertPublicUrl('http://127.0.0.1:5000/', [5000]).port).toBe('5000');
    expect(() => assertPublicUrl('http://localhost:5000/', [5000])).toThrow(GuardError);
  });
});

describe('connections', () => {
  let secret: http.Server;
  let port = 0;
  let hits = 0;
  let redirect: FixtureSite;
  beforeAll(async () => {
    secret = http.createServer((_q, r) => { hits++; r.end('secret'); });
    await new Promise<void>((ok) => secret.listen(0, '127.0.0.1', ok));
    port = (secret.address() as AddressInfo).port;
    redirect = await startSite('private-redirect', { target: `http://127.0.0.1:${port}/` });
  });
  afterAll(async () => { secret.close(); await redirect.close(); });

  it('blocks names that resolve to private addresses, even when mixed with public ones', async () => {
    for (const answers of [['127.0.0.1'], ['8.8.8.8', '10.0.0.5'], ['::ffff:192.168.1.1']]) {
      const guard = new Guard({ resolve: async () => answers, upstream: null });
      await expect(guard.connect('rebind.example.com', 80)).rejects.toMatchObject({ reason: 'blocked' });
    }
  });
  it('blocks private names even when an outgoing proxy is set', async () => {
    const guard = new Guard({ resolve: async () => ['10.0.0.5'], upstream: 'http://127.0.0.1:9' });
    await expect(guard.connect('inside.example.com', 443)).rejects.toMatchObject({ reason: 'blocked' });
  });
  it('reports names that do not exist', async () => {
    const guard = new Guard({ resolve: async () => { throw Object.assign(new Error('x'), { code: 'ENOTFOUND' }); }, upstream: null });
    await expect(guard.connect('gone.example.com', 80)).rejects.toMatchObject({ reason: 'dns' });
  });
  it('blocks a redirect to a private address', async () => {
    const guard = new Guard({ allowLoopbackPorts: [redirect.port] });
    await expect(request(guard, redirect.url)).rejects.toMatchObject({ reason: 'blocked' });
    expect(hits).toBe(0);
  });
  it('blocks private targets through the browser proxy', async () => {
    const guard = new Guard();
    const proxy = new URL(await guard.listen());
    const status = await new Promise<number>((ok, fail) => {
      http.get({ host: proxy.hostname, port: proxy.port, path: `http://127.0.0.1:${port}/` }, (r) => { r.resume(); ok(r.statusCode ?? 0); }).on('error', fail);
    });
    const tunnel = await new Promise<number>((ok, fail) => {
      const req = http.request({ host: proxy.hostname, port: proxy.port, method: 'CONNECT', path: `127.0.0.1:${port}` });
      req.on('connect', (r, s) => { s.destroy(); ok(r.statusCode ?? 0); }).on('error', fail).end();
    });
    await guard.close();
    expect([status, tunnel, hits]).toEqual([403, 403, 0]);
  });
});
