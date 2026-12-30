/** Mock mode: the same API on fictional data, with no Claude, browser or internet. */
import { cp, mkdir, rm, utimes } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { now, projectRoot, Store, summarize } from '../leads/store.ts';
import { finishRun } from '../leads/workflow.ts';
import { APP, ErrorCode, type Health, type Lead, type Run, type RunInput } from '../shared/index.ts';
import { MESSAGES, RunnerError, type Runner } from './claude-runner.ts';

export const sampleDir = (): string => path.join(projectRoot(), 'fixtures', 'sample');

/** Fresh copy of the sample data on every start, kept away from real data. */
export async function mockStore(dir: string): Promise<Store> {
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  await cp(sampleDir(), dir, { recursive: true });
  // Older than every report, so nothing is rebuilt until the settings really change.
  await utimes(path.join(dir, 'settings.json'), new Date(0), new Date(0));
  return new Store(dir);
}

export const mockHealth = (runner: Runner): Health => ({
  app: APP.name, version: APP.version, mock: true, ready: true,
  node: { ok: true, detail: `Version ${process.versions.node}` },
  claudeInstalled: { ok: true, detail: 'Mock mode, Claude is not used' },
  claudeSignedIn: { ok: true, detail: 'Mock mode, Claude is not used' },
  browser: { ok: true, detail: 'Mock mode, the browser is not used' },
  googleMaps: { ok: null, detail: 'Mock mode, Google is not used' },
  activeRunId: runner.activeRunId,
});

/** Copies one saved sample lead into a run under a new id. */
export async function copySampleLead(from: Store, sample: Lead, store: Store, run: Run, number: number): Promise<Lead> {
  const id = `${run.id}-${String(number).padStart(2, '0')}`;
  await mkdir(store.leadDir(id), { recursive: true });
  await cp(from.leadDir(sample.id), store.leadDir(id), { recursive: true });
  const lead = await store.saveLead({ ...sample, id, runId: run.id, city: run.input.city, businessType: run.input.businessType, status: 'not_sent', createdAt: now() });
  // The report was made with the sample settings, so it is as new as this lead.
  await utimes(store.reportPath(id), new Date(), new Date()).catch(() => {});
  return lead;
}

export async function sampleLeads(store: Store): Promise<Lead[]> {
  const leads = (await Promise.all((await store.runs()).map((r) => store.leads(r.id)))).flat();
  return leads.filter((l) => l.stage === 'saved').sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

const PREFLIGHT: ErrorCode[] = ['CLAUDE_NOT_INSTALLED', 'CLAUDE_NOT_SIGNED_IN', 'BROWSER_NOT_READY'];

/**
 * Plays a run on a timer. Entering "fail:CLAUDE_USAGE_LIMIT" (or any other error code) as the city
 * plays that failure, so every error state can be designed.
 */
export class MockRunner implements Runner {
  private active: { id: string; cancelled: boolean; done: Promise<void> } | null = null;
  private readonly store: Store;
  private readonly samples: Store;
  private readonly stepMs: number;
  constructor(store: Store, stepMs = 900) {
    this.store = store;
    this.samples = new Store(sampleDir());
    this.stepMs = stepMs;
  }
  get activeRunId(): string | null {
    return this.active?.id ?? null;
  }

  async start(input: RunInput): Promise<Run> {
    if (this.active) throw new RunnerError('RUN_IN_PROGRESS');
    const code = ErrorCode.safeParse(/^fail:([A-Z_]+)$/.exec(input.city)?.[1]);
    if (code.success && PREFLIGHT.includes(code.data)) throw new RunnerError(code.data);
    const active = { id: '', cancelled: false, done: Promise.resolve() };
    this.active = active;
    const run = await this.store.createRun(input, 'mock');
    active.id = run.id;
    active.done = this.play(run, active, code.success ? code.data : null).catch(() => {}).finally(() => { this.active = null; });
    return run;
  }

  private async play(run: Run, active: { cancelled: boolean }, fail: ErrorCode | null): Promise<void> {
    const { store } = this;
    const pause = async (): Promise<boolean> => { await sleep(this.stepMs); return !active.cancelled; };
    const samples = (await sampleLeads(this.samples)).filter((l) => run.input.leadType === 'any' || l.website.status !== 'has_website');
    const total = fail === 'NO_LEADS_FOUND' || fail === 'NO_INTERNET' ? 0 : Math.min(run.input.limit, samples.length, fail ? 1 : Infinity);
    if (!(await pause())) return;
    if (fail !== 'NO_INTERNET') {
      await store.saveRun({ ...run, place: `${run.input.city}, Example County` });
      await store.addEvent(run.id, { type: 'businesses_found', count: total ? total + 4 : 0, provider: 'OpenStreetMap' });
    }
    for (let i = 0; i < total; i++) {
      const sample = samples[i]!;
      const leadId = `${run.id}-${String(i + 1).padStart(2, '0')}`;
      const at = { leadId, name: sample.name };
      if (!(await pause())) return;
      if (!sample.website.listedUrl) await store.addEvent(run.id, { type: 'progress', message: `Searching the web: ${sample.name} ${run.input.city}` });
      await store.addEvent(run.id, { type: 'website_verified', ...at, status: sample.website.status });
      if (sample.website.status === 'has_website') {
        if (!(await pause())) return;
        await store.addEvent(run.id, { type: 'check_started', ...at });
        if (!(await pause())) return;
        const evidence = await this.samples.evidence(sample.id);
        await store.addEvent(run.id, { type: 'check_finished', ...at, problems: evidence.filter((e) => e.status === 'problem').length, unknown: evidence.filter((e) => e.status === 'unknown').length });
      }
      if (!(await pause())) return;
      const lead = await copySampleLead(this.samples, sample, store, run, i + 1);
      await store.addEvent(run.id, { type: 'lead_saved', lead: summarize(lead), saved: i + 1, target: run.input.limit });
    }
    if (!(await pause())) return;
    if (fail) await store.finishRun(run.id, 'failed', { code: fail, message: MESSAGES[fail] ?? 'The run failed.' });
    else await finishRun(store, run.id);
  }

  async cancel(runId: string): Promise<Run> {
    const { active } = this;
    if (active?.id !== runId) throw new RunnerError('RUN_NOT_ACTIVE');
    active.cancelled = true;
    const run = await this.store.finishRun(runId, 'cancelled');
    await active.done;
    return run;
  }
  async shutdown(): Promise<void> {
    if (this.active) await this.cancel(this.active.id);
  }
}
