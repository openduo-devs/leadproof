/** JSON files under /data. Every write goes to a temporary file first, so a crash cannot leave half a file. */
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { z } from 'zod';
import {
  APP, Evidence, Lead, LeadId, Run, RunEvent, RunId, RunInput, Settings,
  type LeadDetail, type LeadSummary, type Rank, type RunDetail, type RunSummary,
} from '../shared/index.ts';

/** Finds the project folder from either src/ or dist/src/. */
export function projectRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  while (!existsSync(path.join(dir, 'package.json')) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  return dir;
}
export const defaultDataDir = (): string => process.env.APP_DATA_DIR || path.join(projectRoot(), 'data');

export class NotFoundError extends Error {
  constructor(what: string) {
    super(`${what} was not found.`);
    this.name = 'NotFoundError';
  }
}

export const now = (): string => new Date().toISOString();
type NewEvent = RunEvent extends infer E ? (E extends { at: string } ? Omit<E, 'at'> : never) : never;

const RANK_ORDER: Record<Rank['level'], number> = { high: 0, medium: 1, low: 2 };

export class Store {
  readonly dir: string;
  constructor(dir: string = defaultDataDir()) {
    this.dir = path.resolve(dir);
  }

  /* ---------- paths: ids are validated, so they can never climb out of the data folder ---------- */
  runDir(runId: string): string {
    return path.join(this.dir, 'runs', RunId.parse(runId));
  }
  leadDir(leadId: string): string {
    const id = LeadId.parse(leadId);
    return path.join(this.runDir(id.slice(0, id.lastIndexOf('-'))), 'leads', id);
  }
  shotsDir(leadId: string): string {
    return path.join(this.leadDir(leadId), 'screenshots');
  }
  reportPath(leadId: string): string {
    return path.join(this.leadDir(leadId), 'report.pdf');
  }
  workDir(runId: string): string {
    return path.join(this.runDir(runId), 'work');
  }
  /** Real web search results seen by the server. Outside the work folder, so Claude cannot change it. */
  searchLogPath(runId: string): string {
    return path.join(this.runDir(runId), 'searches.jsonl');
  }
  cacheDir(): string {
    return path.join(this.dir, 'cache');
  }

  async write(file: string, value: unknown): Promise<void> {
    await mkdir(path.dirname(file), { recursive: true });
    const temp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
    await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`);
    await rename(temp, file);
  }
  private async read<T extends z.ZodType>(file: string, schema: T, what: string): Promise<z.infer<T>> {
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new NotFoundError(what);
      throw err;
    }
    return schema.parse(JSON.parse(text)) as z.infer<T>;
  }

  /* ---------- settings ---------- */
  async settings(): Promise<Settings> {
    return this.read(path.join(this.dir, 'settings.json'), Settings, 'Settings').catch((err) => {
      if (err instanceof NotFoundError) return Settings.parse({});
      throw err;
    });
  }
  async saveSettings(settings: Settings): Promise<Settings> {
    await this.write(path.join(this.dir, 'settings.json'), settings);
    return settings;
  }

  /* ---------- runs ---------- */
  async createRun(raw: z.input<typeof RunInput>, source: Run['source']): Promise<Run> {
    const input = RunInput.parse(raw);
    const day = now().slice(0, 10).replaceAll('-', '');
    const id = `r${day}-${[...randomBytes(6)].map((b) => (b % 36).toString(36)).join('')}`;
    const run: Run = {
      id, input, source, status: 'running', partial: false, startedAt: now(),
      attribution: { text: APP.osm.attribution, url: APP.osm.attributionUrl },
    };
    await mkdir(this.workDir(id), { recursive: true });
    await this.saveRun(run);
    await this.addEvent(id, { type: 'run_started', input });
    return run;
  }
  run(runId: string): Promise<Run> {
    return this.read(path.join(this.runDir(runId), 'run.json'), Run, 'Run');
  }
  saveRun(run: Run): Promise<void> {
    return this.write(path.join(this.runDir(run.id), 'run.json'), run);
  }
  async runs(): Promise<Run[]> {
    const names = await readdir(path.join(this.dir, 'runs')).catch(() => []);
    const runs = await Promise.all(names.filter((n) => RunId.safeParse(n).success).map((n) => this.run(n).catch(() => null)));
    return runs.filter((r): r is Run => r !== null).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  /** Closes a run once. A second call changes nothing, so a cancel and a normal end cannot fight. */
  async finishRun(runId: string, status: Exclude<Run['status'], 'running'>, error?: Run['error']): Promise<Run> {
    const run = await this.run(runId);
    if (run.status !== 'running') return run;
    const saved = (await this.leads(runId)).filter((l) => l.stage === 'saved').length;
    const done: Run = { ...run, status, partial: status !== 'completed' && saved > 0, finishedAt: now(), ...(error ? { error } : {}) };
    await this.saveRun(done);
    await this.addEvent(runId, { type: 'run_finished', status, partial: done.partial, leadCount: saved, ...(error ? { error } : {}) });
    return done;
  }

  /* ---------- events ---------- */
  eventsPath(runId: string): string {
    return path.join(this.runDir(runId), 'events.jsonl');
  }
  async addEvent(runId: string, event: NewEvent): Promise<void> {
    await appendFile(this.eventsPath(runId), `${JSON.stringify(RunEvent.parse({ ...event, at: now() }))}\n`);
  }
  /** Events after the given number. An event's number is its line in the file, starting at 1. */
  async events(runId: string, after = 0): Promise<{ id: number; event: RunEvent }[]> {
    const text = await readFile(this.eventsPath(runId), 'utf8').catch(() => '');
    const complete = text.slice(0, text.lastIndexOf('\n') + 1).split('\n').slice(0, -1);
    return complete.slice(after).flatMap((line, i) => {
      try {
        return [{ id: after + i + 1, event: RunEvent.parse(JSON.parse(line)) }];
      } catch {
        return [];
      }
    });
  }

  /* ---------- leads ---------- */
  lead(leadId: string): Promise<Lead> {
    return this.read(path.join(this.leadDir(leadId), 'lead.json'), Lead, 'Lead');
  }
  async saveLead(lead: Lead): Promise<Lead> {
    const next = Lead.parse({ ...lead, updatedAt: now() });
    await this.write(path.join(this.leadDir(lead.id), 'lead.json'), next);
    return next;
  }
  async leads(runId: string): Promise<Lead[]> {
    const names = await readdir(path.join(this.runDir(runId), 'leads')).catch(() => []);
    const leads = await Promise.all(names.filter((n) => LeadId.safeParse(n).success).sort().map((n) => this.lead(n).catch(() => null)));
    return leads.filter((l): l is Lead => l !== null);
  }
  async evidence(leadId: string): Promise<Evidence[]> {
    return this.read(path.join(this.leadDir(leadId), 'evidence.json'), Evidence.array(), 'Evidence').catch((err) => {
      if (err instanceof NotFoundError) return [];
      throw err;
    });
  }
  saveEvidence(leadId: string, evidence: Evidence[]): Promise<void> {
    return this.write(path.join(this.leadDir(leadId), 'evidence.json'), Evidence.array().parse(evidence));
  }
  async deleteRun(runId: string): Promise<void> {
    await rm(this.runDir(runId), { recursive: true, force: true });
  }

  /* ---------- views used by the API and the CLI ---------- */
  async runSummary(run: Run): Promise<RunSummary> {
    const leads = await this.leads(run.id);
    return { ...run, leadCount: leads.filter((l) => l.stage === 'saved').length, skippedCount: leads.filter((l) => l.stage === 'skipped').length };
  }
  async runDetail(runId: string): Promise<RunDetail> {
    const run = await this.run(runId);
    const leads = await this.leads(runId);
    const skipped = leads.filter((l) => l.stage === 'skipped');
    const saved = leads.filter((l) => l.stage === 'saved').map(summarize).sort(byRank);
    return {
      ...run, leadCount: saved.length, skippedCount: skipped.length, leads: saved,
      skipped: skipped.map((l) => ({ id: l.id, name: l.name, reason: l.skipReason ?? '' })),
    };
  }
  async leadDetail(leadId: string): Promise<LeadDetail> {
    const lead = await this.lead(leadId);
    if (lead.stage !== 'saved') throw new NotFoundError('Lead');
    const evidence = await this.evidence(leadId);
    return {
      ...lead, evidence,
      reportUrl: `/api/leads/${leadId}/report.pdf`,
      screenshots: evidence
        .filter((e) => (e.check === 'screenshot_mobile' || e.check === 'screenshot_desktop') && e.screenshot)
        .map((e) => ({ name: e.screenshot!, url: `/api/leads/${leadId}/screenshots/${e.screenshot}`, evidenceId: e.id })),
    };
  }
}

export const byRank = (a: LeadSummary, b: LeadSummary): number =>
  RANK_ORDER[a.rank.level] - RANK_ORDER[b.rank.level] || b.rank.score - a.rank.score || a.name.localeCompare(b.name);

export function summarize(lead: Lead): LeadSummary {
  return {
    id: lead.id, runId: lead.runId, name: lead.name, city: lead.city, businessType: lead.businessType,
    ...(lead.phone ? { phone: lead.phone } : {}), ...(lead.email ? { email: lead.email } : {}),
    status: lead.status, updatedAt: lead.updatedAt,
    websiteStatus: lead.website.status, ...(lead.website.url ? { websiteUrl: lead.website.url } : {}),
    rank: lead.rank ?? { level: 'low', score: 0, reasons: ['Not ranked'] },
    problems: lead.problems.map((p) => ({ type: p.type, title: p.title, severity: p.severity })),
  };
}
