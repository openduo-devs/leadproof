import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { z } from 'zod';
import { NotFoundError, projectRoot, type Store } from '../leads/store.ts';
import { zodLines } from '../leads/workflow.ts';
import {
  APP, LeadId, LeadPatch, LeadStatus, ProblemType, RankLevel, RunId, RunInput, RunRequest, ScreenshotName, SettingsInput,
  type ErrorCode, type Health, type Run, type Stats,
} from '../shared/index.ts';
import { MESSAGES, RunnerError, type Runner } from './claude-runner.ts';

export interface AppOptions {
  store: Store;
  runner: Runner;
  health: () => Promise<Health>;
  /** Port the server listens on. Used to check the Host and Origin headers. */
  port: () => number;
  /** Extra browser origins, for a front end that runs on its own development server. */
  devOrigins?: string[];
  /** Rebuilds a report after the settings changed. */
  rebuildReport?: (leadId: string) => Promise<void>;
  webDir?: string;
}

const STATUS: Record<ErrorCode, number> = {
  VALIDATION: 400, FORBIDDEN: 403, NOT_FOUND: 404, RUN_IN_PROGRESS: 409, RUN_NOT_ACTIVE: 409, INTERNAL: 500,
  CLAUDE_NOT_INSTALLED: 503, CLAUDE_NOT_SIGNED_IN: 503, CLAUDE_USAGE_LIMIT: 503, CLAUDE_FAILED: 503, NO_INTERNET: 503, BROWSER_NOT_READY: 503,
  NO_LEADS_FOUND: 404, TURN_LIMIT: 503, TIME_LIMIT: 503, INTERRUPTED: 503,
};

class HttpError extends Error {
  readonly code: ErrorCode;
  readonly details: string[] | undefined;
  constructor(code: ErrorCode, message: string, details?: string[]) {
    super(message);
    this.code = code;
    this.details = details;
  }
}
const fail = (reply: FastifyReply, code: ErrorCode, message: string, details?: string[]): FastifyReply =>
  reply.code(STATUS[code]).send({ error: { code, message, ...(details ? { details } : {}) } });

function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw new HttpError('VALIDATION', 'Some of the values are not valid.', zodLines(result.error).split('\n'));
  return result.data;
}
/** A malformed id cannot exist, so it is "not found" and never reaches the file system. */
function id<T extends z.ZodType>(schema: T, value: unknown, what: string): z.output<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw new HttpError('NOT_FOUND', `${what} was not found.`);
  return result.data;
}

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const { store, runner } = options;
  const app = Fastify({ logger: false, bodyLimit: 64 * 1024, forceCloseConnections: true });
  const web = options.webDir ?? path.join(projectRoot(), 'web', 'dist');

  /* ---------- security ---------- */
  app.addHook('onRequest', async (req, reply) => {
    const port = options.port();
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    // A foreign Host header means another site's name was pointed at this computer.
    if (!hosts.includes((req.headers.host ?? '').toLowerCase())) return fail(reply, 'FORBIDDEN', 'This address is not allowed.');
    const origin = req.headers.origin;
    const dev = options.devOrigins ?? [];
    if (origin !== undefined && !hosts.some((h) => origin === `http://${h}`) && !dev.includes(origin)) return fail(reply, 'FORBIDDEN', 'Requests from other websites are not allowed.');
    if (req.headers['sec-fetch-site'] === 'cross-site' && !(origin && dev.includes(origin)) && !(req.headers['sec-fetch-mode'] === 'navigate' && !req.url.startsWith('/api')))
      return fail(reply, 'FORBIDDEN', 'Requests from other websites are not allowed.');
    reply.headers({ 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'cross-origin-resource-policy': 'same-site' });
    if (origin && dev.includes(origin)) {
      reply.headers({ 'access-control-allow-origin': origin, vary: 'Origin' });
      if (req.method === 'OPTIONS')
        return reply.headers({ 'access-control-allow-methods': 'GET, PUT, POST, PATCH', 'access-control-allow-headers': 'content-type, last-event-id' }).code(204).send();
    }
    if (req.url.startsWith('/api')) reply.header('cache-control', 'no-store');
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    if (err instanceof HttpError) return fail(reply, err.code, err.message, err.details);
    if (err instanceof RunnerError) return fail(reply, err.code, err.message);
    if (err instanceof NotFoundError) return fail(reply, 'NOT_FOUND', err.message);
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: { code: 'VALIDATION', message: 'The request could not be read. Send JSON.' } });
    process.stderr.write(`${err.stack ?? err.message}\n`);
    return fail(reply, 'INTERNAL', 'Something went wrong in the local server.');
  });

  /* ---------- health and settings ---------- */
  app.get('/api/health', () => options.health());
  app.get('/api/settings', () => store.settings());
  app.put('/api/settings', (req) => store.saveSettings(parse(SettingsInput, req.body)));

  /* ---------- runs ---------- */
  app.post('/api/runs', async (req, reply) => {
    const body = parse(RunRequest, req.body);
    const service = body.service ?? (await store.settings()).service;
    if (!service) throw new HttpError('VALIDATION', 'Some of the values are not valid.', ['service: Say which service you sell, here or in the settings.']);
    const run = await runner.start(parse(RunInput, { ...body, service }));
    return reply.code(202).header('location', `/api/runs/${run.id}`).send(await store.runSummary(run));
  });
  app.get('/api/runs', async () => {
    await closeStaleRuns(store, runner);
    return { runs: await Promise.all((await store.runs()).map((r) => store.runSummary(r))) };
  });
  app.get<{ Params: { id: string } }>('/api/runs/:id', (req) => store.runDetail(id(RunId, req.params.id, 'Run')));
  app.post<{ Params: { id: string } }>('/api/runs/:id/cancel', async (req) => {
    const run = await store.run(id(RunId, req.params.id, 'Run'));
    await runner.cancel(run.id);
    return store.runDetail(run.id);
  });
  app.get<{ Params: { id: string }; Querystring: { after?: string } }>('/api/runs/:id/events', async (req, reply) => {
    const run = await store.run(id(RunId, req.params.id, 'Run'));
    await streamEvents(store, run, req, reply);
  });

  /* ---------- leads ---------- */
  app.get<{ Params: { id: string } }>('/api/leads/:id', (req) => store.leadDetail(id(LeadId, req.params.id, 'Lead')));
  app.patch<{ Params: { id: string } }>('/api/leads/:id', async (req) => {
    const leadId = id(LeadId, req.params.id, 'Lead');
    const patch = parse(LeadPatch, req.body);
    await store.leadDetail(leadId);
    const lead = await store.lead(leadId);
    await store.saveLead({ ...lead, ...(patch.status ? { status: patch.status } : {}), ...(patch.message ? { message: patch.message } : {}) });
    return store.leadDetail(leadId);
  });
  const rebuilding = new Map<string, Promise<void>>();
  app.get<{ Params: { id: string } }>('/api/leads/:id/report.pdf', async (req, reply) => {
    const lead = await store.leadDetail(id(LeadId, req.params.id, 'Lead'));
    const file = store.reportPath(lead.id);
    if (options.rebuildReport && (await isOlderThanSettings(store, file))) {
      // The contact line comes from the settings, so refresh the report. The old one still works if this fails.
      const job = rebuilding.get(lead.id) ?? options.rebuildReport(lead.id).finally(() => rebuilding.delete(lead.id));
      rebuilding.set(lead.id, job);
      await job.catch(() => {});
    }
    const pdf = await readFile(file).catch(() => { throw new HttpError('NOT_FOUND', 'The report was not found.'); });
    const plain = lead.name.normalize('NFKD').replace(/[^\w -]+/g, '').trim().slice(0, 60) || 'report';
    return reply.type('application/pdf').header('content-disposition', `inline; filename="${plain}.pdf"; filename*=UTF-8''${encodeURIComponent(`${Array.from(lead.name).slice(0, 60).join('')}.pdf`)}`).send(pdf);
  });
  app.get<{ Params: { id: string; name: string } }>('/api/leads/:id/screenshots/:name', async (req, reply) => {
    const lead = await store.leadDetail(id(LeadId, req.params.id, 'Lead'));
    const name = id(ScreenshotName, req.params.name, 'Screenshot');
    if (!lead.evidence.some((e) => e.screenshot === name)) throw new HttpError('NOT_FOUND', 'Screenshot was not found.');
    const image = await readFile(path.join(store.shotsDir(lead.id), name)).catch(() => { throw new HttpError('NOT_FOUND', 'Screenshot was not found.'); });
    return reply.type('image/jpeg').send(image);
  });

  app.get('/api/stats', async (): Promise<Stats> => {
    const leads = (await Promise.all((await store.runs()).map((r) => store.leads(r.id)))).flat().filter((l) => l.stage === 'saved');
    const count = <K extends string>(keys: readonly K[], values: K[]): Record<K, number> =>
      Object.fromEntries(keys.map((k) => [k, values.filter((x) => x === k).length])) as Record<K, number>;
    return {
      totalLeads: leads.length,
      byStatus: count(LeadStatus.options, leads.map((l) => l.status)),
      byProblemType: count(ProblemType.options, leads.flatMap((l) => [...new Set(l.problems.map((p) => p.type))])),
      byRank: count(RankLevel.options, leads.flatMap((l) => (l.rank ? [l.rank.level] : []))),
    };
  });

  /* ---------- web app, built by someone else ---------- */
  const hasWeb = existsSync(path.join(web, 'index.html'));
  if (hasWeb) await app.register(fastifyStatic, { root: web, wildcard: false, index: ['index.html'], setHeaders: (res) => { res.header('content-security-policy', "frame-ancestors 'none'"); } });
  else app.get('/', (_req, reply) => reply.type('text/plain; charset=utf-8').send(`${APP.name} ${APP.version} is running. The API is at /api. There is no web app in web/dist yet.\n`));
  app.setNotFoundHandler((req, reply) => {
    const wantsPage = req.method === 'GET' && !req.url.startsWith('/api') && (req.headers.accept ?? '').includes('text/html');
    return hasWeb && wantsPage ? reply.sendFile('index.html') : fail(reply, 'NOT_FOUND', 'There is nothing at this address.');
  });
  return app;
}

async function isOlderThanSettings(store: Store, file: string): Promise<boolean> {
  const time = (f: string): Promise<number> => stat(f).then((s) => s.mtimeMs, () => 0);
  return (await time(path.join(store.dir, 'settings.json'))) > (await time(file));
}

const STALE_MS = 2 * 3600_000;
/** Closes runs whose process is gone. Terminal runs count as stopped after two quiet hours. */
export async function closeStaleRuns(store: Store, runner: Runner): Promise<void> {
  for (const run of await store.runs()) {
    if (run.status !== 'running' || run.id === runner.activeRunId) continue;
    const quiet = Date.now() - (await stat(store.eventsPath(run.id)).then((s) => s.mtimeMs, () => 0));
    // A server run that just started may not be registered yet
    if (run.source === 'terminal' ? quiet > STALE_MS : quiet > 15_000) await store.finishRun(run.id, 'failed', { code: 'INTERRUPTED', message: MESSAGES.INTERRUPTED! });
  }
}

/** Server-sent events, replayed from the run's event file so a reconnect misses nothing. */
async function streamEvents(store: Store, run: Run, req: FastifyRequest<{ Querystring: { after?: string } }>, reply: FastifyReply): Promise<void> {
  const from = Number(req.headers['last-event-id'] ?? req.query.after ?? 0);
  let last = Number.isSafeInteger(from) && from >= 0 ? from : 0;
  if (run.status !== 'running' && !(await store.events(run.id, last)).length) {
    // 204 tells EventSource to stop reconnecting
    return void reply.code(204).send();
  }
  reply.hijack();
  const { raw } = reply;
  raw.writeHead(200, {
    ...(reply.getHeaders() as Record<string, string>),
    'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no',
  });
  raw.write('retry: 2000\n\n');
  let open = true;
  let beat = Date.now();
  raw.on('close', () => { open = false; });
  raw.on('error', () => { open = false; });
  while (open) {
    const events = await store.events(run.id, last).catch(() => []);
    for (const { id: n, event } of events) {
      last = n;
      raw.write(`id: ${n}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      if (event.type === 'run_finished') open = false;
    }
    if (!open) break;
    if (Date.now() - beat > 15_000) {
      raw.write(': still here\n\n');
      beat = Date.now();
    }
    await new Promise((ok) => setTimeout(ok, 250));
  }
  raw.end();
}
