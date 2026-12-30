import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Guard } from '../src/checks/guard.ts';
import { checkWebsite, type CheckOptions, type CheckResult } from '../src/checks/website.ts';
import { suggestProblems, type CheckName, type Evidence } from '../src/shared/index.ts';
import { startSite, type FixtureSite, type SiteKind } from '../fixtures/sites.tsx';

const dirs: string[] = [];
const tmp = (): string => { const d = mkdtempSync(path.join(os.tmpdir(), 'checks-')); dirs.push(d); return d; };
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

async function run(kind: SiteKind, options: Partial<CheckOptions> & { target?: string } = {}): Promise<{ result: CheckResult; site: FixtureSite; dir: string; get: (c: CheckName) => Evidence | undefined }> {
  const site = await startSite(kind, options.target ? { target: options.target } : {});
  const guard = new Guard({ allowLoopbackPorts: [site.port], upstream: null });
  const dir = tmp();
  try {
    const result = await checkWebsite(site.url, { shotsDir: dir, guard, skipLab: true, onlineProbe: async () => true, retryDelayMs: 50, ...options });
    return { result, site, dir, get: (c) => result.evidence.find((e) => e.check === c) };
  } finally {
    await guard.close();
    await site.close();
  }
}

describe.concurrent('website checks on local sites', () => {
  it('good site: everything is found, nothing is submitted', async () => {
    const { result, site, dir, get } = await run('good');
    const problems = result.evidence.filter((e) => e.status === 'problem').map((e) => e.check);
    expect(problems).toEqual([]);
    expect(get('https')?.status).toBe('unknown'); // the fixture port speaks http only, which proves nothing about port 443
    for (const c of ['viewport', 'sideways_scroll', 'text_size', 'phone_link', 'contact_form', 'address', 'directions', 'opening_hours', 'booking_link', 'broken_links', 'page_title', 'meta_description'] as const)
      expect(get(c)?.status, c).toBe('ok');
    expect(existsSync(path.join(dir, 'mobile.jpg')) && existsSync(path.join(dir, 'desktop.jpg'))).toBe(true);
    expect(result.pages.length).toBe(4);
    expect(site.requests.every((r) => /^(GET|HEAD) /.test(r))).toBe(true);
    expect(new Set(result.evidence.map((e) => e.id)).size).toBe(result.evidence.length);
  });

  it('bad mobile site: sideways scroll, tiny text and an untappable phone', async () => {
    const { result, get } = await run('bad-mobile');
    expect(get('sideways_scroll')?.status).toBe('problem');
    expect(get('text_size')?.status).toBe('problem');
    expect(get('phone_link')).toMatchObject({ status: 'problem', value: 'not_linked' });
    expect(get('page_title')).toMatchObject({ status: 'problem', value: 'Home' });
    expect(get('contact_form')?.status).toBe('problem');
    const types = suggestProblems(result.evidence).map((p) => p.type);
    expect(types).toContain('phone_not_tappable');
    expect(types).not.toContain('no_phone');
  });

  it('site without a phone layout', async () => {
    const { get } = await run('no-viewport');
    expect(get('viewport')?.status).toBe('problem');
    expect(get('sideways_scroll')?.status).toBe('unknown');
    expect(get('text_size')?.status).toBe('problem');
  });

  it('broken site: counts links that fail', async () => {
    const { get } = await run('broken');
    expect(get('broken_links')).toMatchObject({ status: 'problem', value: 3 });
    expect(get('broken_links')?.display).toBe('3 of the 4 links we tested led to an error page.');
  });

  it('slow site: the lab test reports a slow page', async () => {
    const { get } = await run('slow', { skipLab: false });
    expect(get('main_content_time')).toMatchObject({ status: 'problem', method: 'lab_test' });
    expect(Number(get('main_content_time')?.value)).toBeGreaterThan(4);
    expect(get('main_content_time')?.display).toMatch(/^In a lab test/);
  });

  it('site that is down is a problem only when this computer is online', async () => {
    const online = await run('down');
    expect(online.get('reachable')).toMatchObject({ status: 'problem', value: '500' });
    expect(online.result.evidence.filter((e) => e.status === 'problem')).toHaveLength(1);
    const offline = await run('down', { onlineProbe: async () => false });
    expect(offline.get('reachable')?.status).toBe('unknown');
    expect(offline.result.evidence.some((e) => e.status === 'problem')).toBe(false);
  });

  it.each(['blocked', 'robots'] as const)('%s site: everything is unknown, nothing is a problem', async (kind) => {
    const { result, site } = await run(kind);
    expect(result.evidence.length).toBeGreaterThan(5);
    expect(result.evidence.every((e) => e.status === 'unknown')).toBe(true);
    if (kind === 'robots') expect(site.requests).toEqual(['GET /robots.txt']);
  });

  it('a language it cannot read gives unknown, not missing', async () => {
    const { get } = await run('japanese');
    for (const c of ['address', 'opening_hours', 'booking_link'] as const) expect(get(c)?.status, c).toBe('unknown');
  });

  it('never reaches private addresses through redirects, images or frames', async () => {
    const secret = await startSite('good');
    try {
      const redirect = await run('private-redirect', { target: secret.url });
      expect(redirect.get('reachable')?.status).toBe('unknown');
      expect(redirect.result.evidence.some((e) => e.status === 'problem')).toBe(false);
      const hostile = await run('hostile', { target: secret.url, skipLab: false });
      expect(hostile.get('reachable')?.status).toBe('ok');
      expect(secret.requests).toEqual([]);
    } finally {
      await secret.close();
    }
  });

  it('untrusted certificate is reported, and the page is still checked', async (ctx) => {
    const dir = tmp();
    try {
      execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=shop.test', '-keyout', `${dir}/k.pem`, '-out', `${dir}/c.pem`], { stdio: 'ignore' });
    } catch {
      ctx.skip();
    }
    const server = https.createServer({ key: readFileSync(`${dir}/k.pem`), cert: readFileSync(`${dir}/c.pem`) }, (q, r) => {
      r.writeHead(q.url === '/' ? 200 : 404, { 'content-type': 'text/plain' }).end('Fresh fish every morning at the harbour.');
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const port = (server.address() as AddressInfo).port;
    const guard = new Guard({ allowLoopbackPorts: [port], upstream: null });
    const result = await checkWebsite(`https://127.0.0.1:${port}/`, { shotsDir: dir, guard, skipLab: true });
    await guard.close();
    server.close();
    expect(result.evidence.find((e) => e.check === 'certificate')?.status).toBe('problem');
    expect(result.evidence.find((e) => e.check === 'reachable')?.status).toBe('ok');
  });
});
