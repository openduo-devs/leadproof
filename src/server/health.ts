import { execFile } from 'node:child_process';
import { googleKey } from '../leads/google-places.ts';
import { browserReady } from '../checks/browser.ts';
import { APP, type Health } from '../shared/index.ts';

/** How to start Claude Code. Tests swap in a fake process. */
export interface ClaudeCommand {
  file: string;
  args: string[];
}
export const CLAUDE: ClaudeCommand = { file: 'claude', args: [] };

interface Output {
  code: number | null;
  missing: boolean;
  stdout: string;
}
const run = (command: ClaudeCommand, args: string[]): Promise<Output> =>
  new Promise((ok) => {
    execFile(command.file, [...command.args, ...args], { timeout: 15_000, windowsHide: true }, (err, stdout) => {
      const code = (err as { code?: unknown } | null)?.code;
      ok({ code: err ? (typeof code === 'number' ? code : null) : 0, missing: code === 'ENOENT', stdout: String(stdout) });
    });
  });

export type Item = Health['node'];
const node = (): Item => {
  const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
  const ok = major > 22 || (major === 22 && minor >= 19);
  return { ok, detail: ok ? `Version ${process.versions.node}` : `Version ${process.versions.node} is too old. Install Node 22.19 or newer.` };
};

export async function claudeHealth(command: ClaudeCommand = CLAUDE): Promise<{ installed: Item; signedIn: Item }> {
  const version = await run(command, ['--version']);
  if (version.missing || version.code !== 0) {
    return {
      installed: { ok: false, detail: 'Claude Code was not found. Install it from https://code.claude.com and try again.' },
      signedIn: { ok: null, detail: 'Install Claude Code first.' },
    };
  }
  const installed = { ok: true, detail: `Version ${/\d+\.\d+\.\d+/.exec(version.stdout)?.[0] ?? 'unknown'}` };
  // The answer also holds account details. Only the yes or no is read, nothing is kept.
  const auth = await run(command, ['auth', 'status']);
  let loggedIn: boolean | null = null;
  try {
    const value = (JSON.parse(auth.stdout) as { loggedIn?: unknown }).loggedIn;
    if (typeof value === 'boolean') loggedIn = value;
  } catch {
    // Older versions do not have this command, so the state stays unknown.
  }
  const detail = loggedIn ? 'Signed in' : loggedIn === false ? 'Not signed in. Open a terminal, run "claude" and sign in.' : 'Could not be detected.';
  return { installed, signedIn: { ok: loggedIn, detail } };
}

let browserCache: { at: number; value: Promise<Item> } | undefined;
export function browserHealth(): Promise<Item> {
  // A working browser is remembered for ten minutes, a missing one is looked for again.
  if (!browserCache || Date.now() - browserCache.at > 600_000) browserCache = { at: Date.now(), value: browserReady() };
  const { value } = browserCache;
  void value.then((b) => { if (!b.ok) browserCache = undefined; });
  return value;
}

export async function getHealth(mock: boolean, command: ClaudeCommand = CLAUDE, activeRunId: string | null = null): Promise<Health> {
  const [claude, browser] = await Promise.all([claudeHealth(command), browserHealth()]);
  const n = node();
  return {
    app: APP.name, version: APP.version, mock,
    ready: Boolean(n.ok && claude.installed.ok && claude.signedIn.ok !== false && browser.ok),
    node: n, claudeInstalled: claude.installed, claudeSignedIn: claude.signedIn, browser,
    googleMaps: googleKey() ? { ok: true, detail: 'A key is set. It has not been tested.' } : { ok: null, detail: 'Optional, not set up.' },
    activeRunId,
  };
}
