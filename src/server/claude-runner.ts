/** Starts the user's own Claude Code for one run, follows its output and always closes the run. */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { GOOGLE_KEY } from '../leads/google-places.ts';
import { recordSearch } from '../leads/search-log.ts';
import { projectRoot, type Store } from '../leads/store.ts';
import { APP, type ApiErrorBody, type ErrorCode, type Run, type RunInput } from '../shared/index.ts';
import { browserHealth, CLAUDE, claudeHealth, type ClaudeCommand } from './health.ts';

export class RunnerError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string = MESSAGES[code] ?? code) {
    super(message);
    this.name = 'RunnerError';
    this.code = code;
  }
}

export interface Runner {
  readonly activeRunId: string | null;
  start(input: RunInput): Promise<Run>;
  cancel(runId: string): Promise<Run>;
  shutdown(): Promise<void>;
}

export const MESSAGES: Partial<Record<ErrorCode, string>> = {
  CLAUDE_NOT_INSTALLED: 'Claude Code was not found on this computer. Install it from https://code.claude.com and try again.',
  CLAUDE_NOT_SIGNED_IN: 'Claude Code is not signed in. Open a terminal, run "claude", sign in and try again.',
  CLAUDE_USAGE_LIMIT: 'Your Claude usage limit was reached. Leads saved so far are kept. Try again after it resets.',
  CLAUDE_FAILED: 'Claude stopped before the run was finished. Leads saved so far are kept.',
  NO_INTERNET: 'There seems to be no internet connection. Check it and try again.',
  NO_LEADS_FOUND: 'No leads were found. Try a larger area or a different type of business.',
  TURN_LIMIT: 'The run reached its step limit before it was finished. Leads saved so far are kept.',
  TIME_LIMIT: 'The run took too long and was stopped. Leads saved so far are kept.',
  INTERRUPTED: 'The run was interrupted because the server stopped. Leads saved so far are kept.',
  RUN_IN_PROGRESS: 'Another run is in progress. Wait for it to finish or cancel it.',
  RUN_NOT_ACTIVE: 'This run is not in progress.',
  BROWSER_NOT_READY: 'The browser used for checks is missing. Run: npm run setup',
};

/** Tools Claude gets. Everything else is denied without asking, and permission checks are never skipped. */
export function claudeArgs(turns: number): string[] {
  const settings = {
    permissions: {
      allow: ['Bash(npm run -s lp -- *)', 'WebSearch', 'Read(./**)', 'Edit(./work/**)'],
      deny: ['WebFetch'],
      blockReadsOutsideWorkingDirectories: true,
      blockWritesOutsideWorkingDirectories: true,
    },
    disableAllHooks: true,
  };
  return [
    '-p',
    '--output-format', 'stream-json', '--verbose',
    '--permission-mode', 'dontAsk',
    '--tools', 'Bash,Read,Write,Edit,WebSearch',
    '--strict-mcp-config',
    '--setting-sources', 'project',
    '--settings', JSON.stringify(settings),
    '--max-turns', String(turns),
    '--no-session-persistence',
  ];
}

export async function buildPrompt(runId: string): Promise<string> {
  const skill = await readFile(path.join(projectRoot(), '.claude', 'skills', APP.name, 'SKILL.md'), 'utf8');
  const body = skill.replace(/^---\n[\s\S]*?\n---\n/, '');
  // The city and other input stay out of the prompt. Claude reads them with "info".
  return `${body}\n\n---\n\nSERVER RUN. Run ID: ${runId}. You are in the run folder, and the work folder is ./work. Nobody can answer questions. Start with step 1.\n`;
}

/** Matches the messages listed at https://code.claude.com/docs/en/errors */
export function classifyFailure(text: string): ErrorCode | null {
  if (/not logged in|run \/login|failed to authenticate|authentication[_ ](?:failed|required)|login expired|oauth (?:token|session)|invalid api key|oauth_org_not_allowed|sign in again/i.test(text)) return 'CLAUDE_NOT_SIGNED_IN';
  if (/hit your .{0,40}(?:limit|budget)|usage limit|spend limit|credit balance|billing_error|rate_limit|request rejected \(429\)/i.test(text)) return 'CLAUDE_USAGE_LIMIT';
  if (/unable to connect|can't reach the api|no internet|check your internet|enotfound|connection refused|couldn't connect through your proxy|ehostunreach|enetunreach/i.test(text)) return 'NO_INTERNET';
  return null;
}

interface Active {
  runId: string;
  child: ChildProcess;
  done: Promise<Run>;
  /** Set when this server decides to stop the process. */
  stop: { status: 'cancelled' | 'failed'; code?: ErrorCode } | null;
}

export interface ClaudeRunnerOptions {
  command?: ClaudeCommand;
  /** Tests shorten this. */
  timeLimitMs?: number;
  killAfterMs?: number;
  checkBrowser?: () => Promise<{ ok: boolean | null }>;
}

export class ClaudeRunner implements Runner {
  private active: Active | null = null;
  private starting = false;
  private readonly store: Store;
  private readonly options: ClaudeRunnerOptions;
  constructor(store: Store, options: ClaudeRunnerOptions = {}) {
    this.store = store;
    this.options = options;
  }

  get activeRunId(): string | null {
    return this.active?.runId ?? null;
  }

  async start(input: RunInput): Promise<Run> {
    if (this.active || this.starting) throw new RunnerError('RUN_IN_PROGRESS');
    this.starting = true;
    try {
      const command = this.options.command ?? CLAUDE;
      const [claude, browser] = await Promise.all([claudeHealth(command), (this.options.checkBrowser ?? browserHealth)()]);
      if (!claude.installed.ok) throw new RunnerError('CLAUDE_NOT_INSTALLED');
      if (claude.signedIn.ok === false) throw new RunnerError('CLAUDE_NOT_SIGNED_IN');
      if (!browser.ok) throw new RunnerError('BROWSER_NOT_READY');

      const run = await this.store.createRun(input, 'server');
      try {
        const prompt = await buildPrompt(run.id);
        const { claude: c } = APP;
        // Arguments are passed as a list and the prompt through stdin, so no shell ever sees user input.
        const child = spawn(command.file, [...command.args, ...claudeArgs(c.turnsBase + c.turnsPerLead * input.limit)], {
          cwd: this.store.runDir(run.id),
          env: { ...process.env, [GOOGLE_KEY]: undefined, APP_RUN_ID: run.id, APP_DATA_DIR: this.store.dir, BASH_DEFAULT_TIMEOUT_MS: '300000', BASH_MAX_TIMEOUT_MS: '600000' },
          stdio: ['pipe', 'pipe', 'pipe'],
          detached: process.platform !== 'win32', // its own group, so cancel also stops the browser
          windowsHide: true,
        });
        const limit = this.options.timeLimitMs ?? Math.min(c.minutesMax, c.minutesBase + c.minutesPerLead * input.limit) * 60_000;
        const active: Active = { runId: run.id, child, stop: null, done: Promise.resolve(run) };
        this.active = active;
        active.done = this.follow(active, limit)
          .catch(() => this.close(run.id, 'failed', 'CLAUDE_FAILED'))
          .finally(() => { this.active = null; });
        active.done.catch(() => {}); // for example a full disk: nobody may be waiting for this promise
        child.stdin!.on('error', () => {});
        child.stdin!.end(prompt);
        return run;
      } catch (err) {
        await this.store.finishRun(run.id, 'failed', { code: 'CLAUDE_FAILED', message: MESSAGES.CLAUDE_FAILED! });
        throw err;
      }
    } finally {
      this.starting = false;
    }
  }

  private async follow(active: Active, limitMs: number): Promise<Run> {
    const { child, runId } = active;
    let failure: ErrorCode | null = null;
    let resultOk = false;
    let stderr = '';
    const searches = new Map<string, string>();
    const timer = setTimeout(() => this.halt(active, { status: 'failed', code: 'TIME_LIMIT' }), limitMs);
    child.stderr!.on('data', (d: Buffer) => { stderr = (stderr + d.toString()).slice(-4000); });

    const onLine = (line: string): void => {
      let m: StreamMessage;
      try {
        m = JSON.parse(line) as StreamMessage;
      } catch {
        return;
      }
      if (m.type === 'system' && m.subtype === 'api_retry') {
        if (m.error === 'authentication_failed') this.halt(active, { status: 'failed', code: 'CLAUDE_NOT_SIGNED_IN' });
        else if (m.error_status === null && !m.no_response && (m.attempt ?? 0) >= 5) this.halt(active, { status: 'failed', code: 'NO_INTERNET' });
        else void this.progress(runId, 'Claude is waiting to try again');
      } else if (m.type === 'assistant') {
        if (m.error) failure = classifyFailure(`${m.error} ${textOf(m)}`) ?? failure;
        for (const part of m.message?.content ?? []) {
          if (part.type !== 'tool_use' || part.name !== 'WebSearch' || typeof part.input?.query !== 'string') continue;
          if (part.id) searches.set(part.id, part.input.query);
          void this.progress(runId, `Searching the web: ${part.input.query.slice(0, 160)}`);
        }
      } else if (m.type === 'user' && Array.isArray(m.message?.content)) {
        for (const part of m.message.content) {
          const query = searches.get(part.tool_use_id ?? '');
          if (part.type !== 'tool_result' || part.is_error || query === undefined) continue;
          try {
            recordSearch(this.store, runId, query, typeof part.content === 'string' ? part.content : JSON.stringify(part.content ?? ''));
          } catch {
            // A full disk. The commands then report the missing search themselves.
          }
        }
      } else if (m.type === 'result') {
        resultOk = !m.is_error && m.subtype === 'success';
        if (resultOk) failure = null;
        else if (m.subtype === 'error_max_turns') failure = 'TURN_LIMIT';
        else failure = classifyFailure([m.result, ...(m.errors ?? [])].join(' ')) ?? failure;
      }
    };
    const lines = createInterface({ input: child.stdout! });
    lines.on('line', onLine);
    const linesDone = new Promise<void>((ok) => lines.once('close', ok));
    const spawnError = await new Promise<NodeJS.ErrnoException | null>((ok) => {
      child.once('error', ok);
      child.once('exit', () => ok(null));
    });
    clearTimeout(timer);
    if (spawnError) return this.close(runId, 'failed', spawnError.code === 'ENOENT' ? 'CLAUDE_NOT_INSTALLED' : 'CLAUDE_FAILED');
    // A leftover child can hold the pipe open, so do not wait for it forever.
    await Promise.race([linesDone, new Promise((ok) => setTimeout(ok, 2000).unref())]);

    if (active.stop?.status === 'cancelled') return this.close(runId, 'cancelled');
    const saved = (await this.store.leads(runId)).filter((l) => l.stage === 'saved').length;
    const run = await this.store.run(runId);
    // Claude finished its work even if something went wrong afterwards.
    const finished = existsSync(path.join(this.store.runDir(runId), 'finished.json')) || saved >= run.input.limit;
    if (saved && (finished || (resultOk && !active.stop))) return this.close(runId, 'completed');
    if (active.stop) return this.close(runId, 'failed', active.stop.code);
    if (resultOk || (finished && !failure)) return this.close(runId, 'failed', 'NO_LEADS_FOUND');
    return this.close(runId, 'failed', failure ?? classifyFailure(stderr) ?? 'CLAUDE_FAILED');
  }

  private close(runId: string, status: 'completed' | 'failed' | 'cancelled', code?: ErrorCode): Promise<Run> {
    const error: ApiErrorBody | undefined = code ? { code, message: MESSAGES[code] ?? code } : undefined;
    return this.store.finishRun(runId, status, error);
  }
  private progress(runId: string, message: string): Promise<void> {
    return this.store.addEvent(runId, { type: 'progress', message }).catch(() => {});
  }

  /** Asks the process group to stop, then forces it. */
  private halt(active: Active, stop: NonNullable<Active['stop']>): void {
    if (active.stop) return;
    active.stop = stop;
    const { child } = active;
    const send = (signal: NodeJS.Signals): void => {
      try {
        if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch {
        // Already gone.
      }
    };
    send('SIGTERM');
    const force = setTimeout(() => send('SIGKILL'), this.options.killAfterMs ?? 6000);
    void active.done.finally(() => {
      clearTimeout(force);
      send('SIGKILL'); // sweeps up any browser left in the group
    });
  }

  async cancel(runId: string): Promise<Run> {
    if (this.active?.runId !== runId) throw new RunnerError('RUN_NOT_ACTIVE');
    const { active } = this;
    this.halt(active, { status: 'cancelled' });
    return active.done;
  }

  async shutdown(): Promise<void> {
    if (!this.active) return;
    const { active } = this;
    this.halt(active, { status: 'failed', code: 'INTERRUPTED' });
    await active.done;
  }
}

interface StreamMessage {
  type?: string;
  subtype?: string;
  error?: string;
  error_status?: number | null;
  no_response?: unknown;
  attempt?: number;
  is_error?: boolean;
  result?: string;
  errors?: string[];
  message?: { content?: { type?: string; id?: string; tool_use_id?: string; is_error?: boolean; name?: string; text?: string; content?: unknown; input?: { query?: unknown } }[] };
}
const textOf = (m: StreamMessage): string => (Array.isArray(m.message?.content) ? m.message.content : []).map((c) => c.text ?? '').join(' ');
