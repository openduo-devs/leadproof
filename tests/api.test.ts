import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { readSearchLog } from '../src/leads/search-log.ts';
import { projectRoot, Store } from '../src/leads/store.ts';
import { buildApp, closeStaleRuns, type AppOptions } from '../src/server/app.ts';
import { classifyFailure, claudeArgs, ClaudeRunner, type ClaudeRunnerOptions, type Runner } from '../src/server/claude-runner.ts';
import { getHealth } from '../src/server/health.ts';
import { mockHealth, MockRunner, mockStore } from '../src/server/mock.ts';
import { ApiError, Health, LeadDetail, RunDetail, RunEvent, RunSummary, Settings, Stats } from '../src/shared/index.ts';

const dirs: string[] = [];
const tmp = (): string => { const d = mkdtempSync(path.join(os.tmpdir(), 'api-')); dirs.push(d); return d; };
const open: { app: FastifyInstance; runner: Runner }[] = [];
afterEach(async () => { for (const { app, runner } of open.splice(0)) { await runner.shutdown().catch(() => {}); await app.close(); } delete process.env.FAKE_CLAUDE; });
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

interface Api { base: string; store: Store; runner: Runner; call(method: string, url: string, body?: unknown, headers?: Record<string, string>): Promise<{ status: number; json: unknown; headers: Headers }> }
async function serve(store: Store, runner: Runner, more: Partial<AppOptions> = {}): Promise<Api> {
  let port = 0;
  const app = await buildApp({ store, runner, port: () => port, health: async () => mockHealth(runner), webDir: path.join(tmp(), 'none'), ...more });
  await app.listen({ host: '127.0.0.1', port: 0 });
  port = (app.server.address() as AddressInfo).port;
  open.push({ app, runner });
  const base = `http://127.0.0.1:${port}`;
  return {
    base, store, runner,
    async call(method, url, body, headers = {}) {
      const res = await fetch(base + url, { method, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const text = await res.text();
      let json: unknown = text;
      try { json = JSON.parse(text); } catch { /* plain text */ }
      return { status: res.status, json, headers: res.headers };
    },
  };
}
const fake = { file: process.execPath, args: ['--import', import.meta.resolve('tsx'), path.join(projectRoot(), 'fixtures', 'fake-claude.ts')] };
async function withClaude(mode: string, options: ClaudeRunnerOptions = {}): Promise<Api> {
  process.env.FAKE_CLAUDE = mode;
  const store = new Store(tmp());
  return serve(store, new ClaudeRunner(store, { command: fake, checkBrowser: async () => ({ ok: true }), killAfterMs: 400, ...options }));
}
const mock = async (stepMs = 5): Promise<Api> => { const store = await mockStore(path.join(tmp(), 'mock')); return serve(store, new MockRunner(store, stepMs)); };

const input = { city: 'Harborview', businessType: 'shops', service: 'web design', limit: 3 };
async function start(api: Api, body: object = input): Promise<string> {
  const res = await api.call('POST', '/api/runs', body);
  expect(res.status, JSON.stringify(res.json)).toBe(202);
  return RunSummary.parse(res.json).id;
}
/** Reads the event stream until the server closes it. */
async function events(api: Api, id: string, after = 0): Promise<RunEvent[]> {
  const res = await fetch(`${api.base}/api/runs/${id}/events?after=${after}`);
  expect(res.headers.get('content-type')).toContain('text/event-stream');
  return [...(await res.text()).matchAll(/^id: \d+\nevent: (\w+)\ndata: (.+)$/gm)].map((m) => {
    const event = RunEvent.parse(JSON.parse(m[2]!));
    expect(event.type).toBe(m[1]);
    return event;
  });
}
const detail = async (api: Api, id: string): Promise<RunDetail> => RunDetail.parse((await api.call('GET', `/api/runs/${id}`)).json);

describe('runs with a fake claude process', () => {
  it('completes, streams events and passes input safely', async () => {
    const api = await withClaude('ok');
    const id = await start(api, { ...input, city: 'Port "$(touch pwned)" & Co' });
    const list = await events(api, id);
    expect(list[0]?.type).toBe('run_started');
    expect(list.filter((e) => e.type === 'lead_saved')).toHaveLength(3);
    expect(list.some((e) => e.type === 'progress' && e.message.startsWith('Searching the web'))).toBe(true);
    expect(list.at(-1)).toMatchObject({ type: 'run_finished', status: 'completed', leadCount: 3 });
    const run = await detail(api, id);
    expect(run).toMatchObject({ status: 'completed', partial: false, leadCount: 3 });
    const order = { high: 0, medium: 1, low: 2 };
    expect(run.leads.map((l) => order[l.rank.level])).toEqual(run.leads.map((l) => order[l.rank.level]).sort());

    const seen = JSON.parse(readFileSync(path.join(api.store.runDir(id), 'fake-input.json'), 'utf8')) as { prompt: string; args: string[]; cwd: string };
    expect(seen.prompt).toContain(`Run ID: ${id}`);
    expect(seen.prompt).not.toContain('pwned');
    expect(seen.args.join(' ')).not.toContain('pwned');
    expect(seen.cwd).toContain(id);
    expect((await api.call('GET', `/api/runs/${id}/events?after=${list.length}`)).status).toBe(204);
    const log = readSearchLog(api.store, id);
    expect([log.hasQuery('copper kettle harborview'), log.hasLink('http://directory.example.com/copper-kettle/'), log.hasLink('https://directory.example.com/other')]).toEqual([true, true, false]);
  });

  it('never skips permissions and allows only the project commands', () => {
    const args = claudeArgs(50).join(' ');
    expect(args).not.toMatch(/dangerously|bypassPermissions/);
    expect(args).toContain('--permission-mode dontAsk');
    expect(args).toContain('Bash(npm run -s lp -- *)');
    expect(args).toContain('--max-turns 50');
  });

  it.each([
    ['usage_limit', 'CLAUDE_USAGE_LIMIT', 1], ['login_expired', 'CLAUDE_NOT_SIGNED_IN', 0], ['offline', 'NO_INTERNET', 0],
    ['max_turns', 'TURN_LIMIT', 1], ['crash', 'CLAUDE_FAILED', 0], ['nothing', 'NO_LEADS_FOUND', 0],
  ])('%s ends as %s and keeps %i lead(s)', async (mode, code, leads) => {
    const api = await withClaude(mode);
    const id = await start(api);
    const last = (await events(api, id)).at(-1);
    expect(last).toMatchObject({ type: 'run_finished', status: 'failed', error: { code }, partial: leads > 0, leadCount: leads });
    expect((await detail(api, id)).leads).toHaveLength(leads);
    expect((await api.call('GET', '/api/runs')).json).toMatchObject({ runs: [{ id, partial: leads > 0 }] });
  });

  it.each([['not_installed', 'CLAUDE_NOT_INSTALLED'], ['signed_out', 'CLAUDE_NOT_SIGNED_IN']])('%s is refused before a run is created', async (mode, code) => {
    const api = await withClaude(mode);
    const res = await api.call('POST', '/api/runs', input);
    expect(res.status).toBe(503);
    expect(ApiError.parse(res.json).error.code).toBe(code);
    expect((await api.call('GET', '/api/runs')).json).toEqual({ runs: [] });
  });

  it('reports a missing browser', async () => {
    const api = await withClaude('ok', { checkBrowser: async () => ({ ok: false }) });
    expect((await api.call('POST', '/api/runs', input)).json).toMatchObject({ error: { code: 'BROWSER_NOT_READY' } });
  });

  const untilLead = async (api: Api, id: string): Promise<void> => {
    for (let i = 0; i < 200 && (await detail(api, id)).leadCount < 1; i++) await new Promise((ok) => setTimeout(ok, 50));
  };
  const alive = (pid: number): boolean => { try { process.kill(pid, 0); return !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return false; } };

  it('one run at a time, and cancel stops everything but keeps saved leads', async () => {
    const api = await withClaude('hang');
    const id = await start(api);
    expect((await api.call('POST', '/api/runs', input)).json).toMatchObject({ error: { code: 'RUN_IN_PROGRESS' } });
    await untilLead(api, id);
    await new Promise((ok) => setTimeout(ok, 300));
    const helper = Number(readFileSync(path.join(api.store.runDir(id), 'helper.pid'), 'utf8'));
    const res = await api.call('POST', `/api/runs/${id}/cancel`);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ status: 'cancelled', partial: true, leadCount: 1 });
    await new Promise((ok) => setTimeout(ok, 200));
    expect(alive(helper)).toBe(false);
    expect((await api.call('POST', `/api/runs/${id}/cancel`)).json).toMatchObject({ error: { code: 'RUN_NOT_ACTIVE' } });
    process.env.FAKE_CLAUDE = 'ok';
    await events(api, await start(api)); // a new run can start again
  });

  it('stops at the time limit', async () => {
    const api = await withClaude('hang', { timeLimitMs: 2500 });
    const id = await start(api);
    expect((await events(api, id)).at(-1)).toMatchObject({ status: 'failed', error: { code: 'TIME_LIMIT' }, partial: true });
  });

  it('health reads only the sign-in state', async () => {
    process.env.FAKE_CLAUDE = 'ok';
    const health = Health.parse(await getHealth(false, fake));
    expect(health.claudeSignedIn.ok).toBe(true);
    expect(JSON.stringify(health)).not.toContain('private@example.com');
    process.env.FAKE_CLAUDE = 'old_version';
    expect((await getHealth(false, fake)).claudeSignedIn.ok).toBeNull();
    expect((await getHealth(false, { file: 'no-such-command-here', args: [] })).claudeInstalled.ok).toBe(false);
  });

  it('closes runs left behind by a stopped server', async () => {
    const api = await withClaude('ok');
    const run = await api.store.createRun(input, 'server');
    const { utimesSync } = await import('node:fs');
    utimesSync(api.store.eventsPath(run.id), 0, 0);
    await closeStaleRuns(api.store, api.runner);
    expect(await detail(api, run.id)).toMatchObject({ status: 'failed', error: { code: 'INTERRUPTED' } });
  });

  it.each([
    ["You've hit your weekly limit · resets Mon 12:00am", 'CLAUDE_USAGE_LIMIT'], ["You've hit your org's monthly spend limit", 'CLAUDE_USAGE_LIMIT'], ['Credit balance is too low', 'CLAUDE_USAGE_LIMIT'],
    ['Not logged in · Please run /login', 'CLAUDE_NOT_SIGNED_IN'], ['Unable to connect to API. Check your internet connection', 'NO_INTERNET'], ['Something else', null],
  ])('understands "%s"', (text, code) => expect(classifyFailure(text)).toBe(code));
});

describe('every endpoint on mock data', () => {
  it('serves all endpoints with valid shapes', async () => {
    const api = await mock();
    Health.parse((await api.call('GET', '/api/health')).json);
    const { runs } = (await api.call('GET', '/api/runs')).json as { runs: unknown[] };
    const list = runs.map((r) => RunSummary.parse(r));
    expect(list.map((r) => r.status).sort()).toEqual(['completed', 'failed']);
    const run = await detail(api, list.find((r) => r.status === 'completed')!.id);
    expect(run.leads).toHaveLength(6);
    expect(run.skipped).toHaveLength(2);
    expect(run.attribution.text).toContain('OpenStreetMap');
    for (const { id } of run.leads) {
      const lead = LeadDetail.parse((await api.call('GET', `/api/leads/${id}`)).json);
      const ids = new Set(lead.evidence.map((e) => e.id));
      for (const p of lead.problems) for (const e of p.evidenceIds) expect(ids.has(e)).toBe(true);
      const pdf = await fetch(api.base + lead.reportUrl);
      expect(pdf.headers.get('content-type')).toBe('application/pdf');
      expect(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');
      for (const s of lead.screenshots) expect((await fetch(api.base + s.url)).headers.get('content-type')).toBe('image/jpeg');
    }
    const stats = Stats.parse((await api.call('GET', '/api/stats')).json);
    expect(stats.totalLeads).toBe(7);
    expect(stats.byStatus).toMatchObject({ sent: 1, replied: 1, won: 1, not_sent: 4, lost: 0 });
    expect(stats.byProblemType.phone_not_tappable).toBe(2);
  });

  it('plays a run, a chosen failure and a cancel', async () => {
    const api = await mock();
    const id = await start(api, { ...input, limit: 2 });
    const types = (await events(api, id)).map((e) => e.type);
    for (const t of ['run_started', 'businesses_found', 'website_verified', 'check_started', 'check_finished', 'lead_saved', 'run_finished']) expect(types).toContain(t);
    expect((await detail(api, id)).leads[0]?.city).toBe('Harborview');
    const failed = await start(api, { ...input, city: 'fail:CLAUDE_USAGE_LIMIT' });
    expect((await events(api, failed)).at(-1)).toMatchObject({ error: { code: 'CLAUDE_USAGE_LIMIT' }, partial: true });
    expect((await api.call('POST', '/api/runs', { ...input, city: 'fail:CLAUDE_NOT_INSTALLED' })).status).toBe(503);
    const slow = await mock(200);
    const running = await start(slow);
    expect((await slow.call('POST', '/api/runs', input)).status).toBe(409);
    expect((await slow.call('POST', `/api/runs/${running}/cancel`)).json).toMatchObject({ status: 'cancelled' });
  });

  it('mock no-website runs return only that kind of lead', async () => {
    const api = await mock();
    const id = await start(api, { ...input, leadType: 'no_website' });
    await events(api, id);
    const run = await detail(api, id);
    expect(run.input.leadType).toBe('no_website');
    expect(run.leads.map((l) => l.websiteStatus).sort()).toEqual(['none_found', 'social_only']);
    expect((await api.call('POST', '/api/runs', { ...input, leadType: 'other' })).status).toBe(400);
  });

  it('settings and lead edits are saved and checked', async () => {
    const api = await mock();
    const settings = { name: 'Ana', business: 'Ana Co', service: 'Booking systems', contact: 'ana@example.com' };
    expect((await api.call('PUT', '/api/settings', settings)).json).toEqual(settings);
    expect(Settings.parse((await api.call('GET', '/api/settings')).json)).toEqual(settings);
    expect((await api.call('PUT', '/api/settings', { name: 'x' })).status).toBe(400);
    const run = await start(api, { city: 'Harborview', businessType: 'cafes' });
    expect((await detail(api, run)).input).toMatchObject({ service: 'Booking systems', limit: 10 });
    await events(api, run);
    const lead = (await detail(api, run)).leads[0]!;
    const patched = await api.call('PATCH', `/api/leads/${lead.id}`, { status: 'replied', message: 'New text\nSecond line' });
    expect(patched.json).toMatchObject({ status: 'replied', message: 'New text\nSecond line' });
    for (const bad of [{}, { status: 'maybe' }, { rank: 'high' }, { message: '' }]) expect((await api.call('PATCH', `/api/leads/${lead.id}`, bad)).status).toBe(400);
  });

  it('rebuilds a report after the settings change', async () => {
    const store = await mockStore(path.join(tmp(), 'mock'));
    const rebuilt: string[] = [];
    const api = await serve(store, new MockRunner(store), { rebuildReport: async (id) => { rebuilt.push(id); writeFileSync(store.reportPath(id), '%PDF-new'); } });
    const [run] = await store.runs();
    const lead = (await store.leads(run!.id)).find((l) => l.stage === 'saved')!;
    await fetch(`${api.base}/api/leads/${lead.id}/report.pdf`);
    expect(rebuilt).toEqual([]);
    await api.call('PUT', '/api/settings', { name: 'A', business: '', service: '', contact: '' });
    await new Promise((ok) => setTimeout(ok, 20));
    for (let i = 0; i < 2; i++) await fetch(`${api.base}/api/leads/${lead.id}/report.pdf`);
    expect(rebuilt).toEqual([lead.id]);
  });
});

describe('security and errors', () => {
  const raw = (base: string, options: http.RequestOptions): Promise<number> => new Promise((ok, fail) => {
    const u = new URL(base);
    http.request({ host: u.hostname, port: u.port, path: '/api/health', ...options }, (r) => { r.resume(); ok(r.statusCode ?? 0); }).on('error', fail).end();
  });
  it('checks Host and Origin', async () => {
    const api = await mock();
    const port = new URL(api.base).port;
    expect(await raw(api.base, { headers: { host: `localhost:${port}` } })).toBe(200);
    for (const host of ['evil.example.com', `evil.example.com:${port}`, '127.0.0.1:1', `localhost.evil.example.com:${port}`]) expect(await raw(api.base, { headers: { host } }), host).toBe(403);
    expect((await api.call('GET', '/api/health', undefined, { origin: api.base })).status).toBe(200);
    for (const origin of ['https://evil.example.com', 'null', `http://127.0.0.1:${port}.evil.example.com`]) expect((await api.call('POST', '/api/runs', input, { origin })).status, origin).toBe(403);
    expect((await api.call('GET', '/api/runs', undefined, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
  });
  it('allows a development front end only when it is configured', async () => {
    const origin = 'http://localhost:5173';
    expect((await (await mock()).call('GET', '/api/runs', undefined, { origin })).status).toBe(403);
    const store = await mockStore(path.join(tmp(), 'mock'));
    const api = await serve(store, new MockRunner(store), { devOrigins: [origin] });
    expect((await api.call('GET', '/api/runs', undefined, { origin })).headers.get('access-control-allow-origin')).toBe(origin);
    expect((await api.call('OPTIONS', '/api/runs', undefined, { origin, 'access-control-request-method': 'POST' })).status).toBe(204);
  });
  it('blocks path traversal and unknown ids', async () => {
    const api = await mock();
    const lead = (await api.store.leads((await api.store.runs()).at(-1)!.id))[0]!.id;
    for (const p of [
      '/api/runs/..%2f..%2fsettings.json', '/api/runs/%2e%2e', '/api/leads/..%2f..%2f..%2fsettings', `/api/leads/${lead}/screenshots/..%2flead.json`,
      `/api/leads/${lead}/screenshots/%2e%2e%2f%2e%2e%2frun.json`, `/api/leads/${lead}/screenshots/other.jpg`, '/api/leads/r20260101-aaaaaa-01', '/api/nothing', '/package.json', '/../package.json',
    ]) {
      const res = await api.call('GET', p);
      expect(res.status, p).toBe(404);
      expect(ApiError.parse(res.json).error.code).toBe('NOT_FOUND');
    }
  });
  it('gives clear validation errors', async () => {
    const api = await mock();
    const res = await api.call('POST', '/api/runs', { city: '', businessType: 'x', limit: 99 });
    expect(res.status).toBe(400);
    expect(ApiError.parse(res.json).error.details).toHaveLength(2);
    const broken = await fetch(`${api.base}/api/runs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{oops' });
    expect([broken.status, ApiError.parse(await broken.json()).error.code]).toEqual([400, 'VALIDATION']);
    const form = await fetch(`${api.base}/api/runs`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify(input) });
    expect(form.status).toBe(400);
  });
  it('GET / is plain text without a web app and serves one when it exists', async () => {
    const plain = await (await mock()).call('GET', '/');
    expect(plain.headers.get('content-type')).toContain('text/plain');
    const webDir = path.join(tmp(), 'dist');
    mkdirSync(webDir, { recursive: true });
    writeFileSync(path.join(webDir, 'index.html'), 'front end');
    writeFileSync(path.join(webDir, 'app.css'), 'body{}');
    const store = await mockStore(path.join(tmp(), 'mock'));
    const api = await serve(store, new MockRunner(store), { webDir });
    expect((await api.call('GET', '/')).json).toBe('front end');
    expect((await api.call('GET', '/app.css')).status).toBe(200);
    expect((await api.call('GET', '/leads/some-page', undefined, { accept: 'text/html' })).json).toBe('front end');
    expect((await api.call('GET', '/api/none', undefined, { accept: 'text/html' })).status).toBe(404);
    expect((await api.call('GET', '/..%2f..%2fsettings.json')).status).not.toBe(200);
  });
});
