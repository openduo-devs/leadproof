/**
 * Installs packages and Chromium, then checks the computer.
 * Node runs this file directly, before anything is installed, so it may import only Node's own modules.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const root = path.dirname(import.meta.dirname);
// npm refuses to install a project while its allow-scripts setting comes from the environment.
// Without it npm falls back to package.json and .npmrc, so this never allows more install scripts.
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_config_allow[-_]scripts$/i.test(key)));

function run(args: string[]): void {
  const { status, error } = spawnSync(process.execPath, args, { cwd: root, env, stdio: 'inherit' });
  if (error) process.stderr.write(`${error.message}\n`);
  if (status !== 0) process.exit(status ?? 1);
}

const npm = process.env.npm_execpath;
if (!npm) {
  process.stderr.write('Start this with: npm run setup\n');
  process.exit(1);
}
run([npm, 'install', '--no-fund', '--no-audit']);
run([path.join(root, 'node_modules', 'playwright', 'cli.js'), 'install', 'chromium']);
run(['--import', 'tsx', path.join(root, 'src', 'cli', 'main.ts'), 'doctor']);
