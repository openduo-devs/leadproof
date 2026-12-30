import path from 'node:path';
import { projectRoot, Store } from '../leads/store.ts';
import { writeReport } from '../report/render.ts';
import { APP } from '../shared/index.ts';
import { buildApp, closeStaleRuns } from './app.ts';
import { ClaudeRunner, type Runner } from './claude-runner.ts';
import { getHealth } from './health.ts';
import { mockHealth, MockRunner, mockStore } from './mock.ts';

const mock = process.argv.includes('--mock');
const port = Number(process.env.PORT) || APP.port;
const store = mock ? await mockStore(path.join(projectRoot(), 'data', 'mock')) : new Store();
const runner: Runner = mock ? new MockRunner(store) : new ClaudeRunner(store);
// Lets a front end on its own development server call this API. Mock mode allows the usual Vite address.
const devOrigins = (process.env.DEV_ORIGIN ?? (mock ? 'http://localhost:5173,http://127.0.0.1:5173' : '')).split(',').map((s) => s.trim()).filter(Boolean);

const app = await buildApp({
  store, runner, devOrigins,
  port: () => port,
  health: () => (mock ? Promise.resolve(mockHealth(runner)) : getHealth(false, undefined, runner.activeRunId)),
  rebuildReport: async (id) => { await writeReport(store, await store.lead(id), await store.evidence(id)); },
});
if (!mock) await closeStaleRuns(store, runner);

let closing = false;
const stop = async (): Promise<void> => {
  if (closing) return;
  closing = true;
  await runner.shutdown().catch(() => {});
  await app.close();
  process.exit(0);
};
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());

try {
  // Loopback only. Other devices on the network cannot reach this server.
  await app.listen({ host: '127.0.0.1', port });
  process.stdout.write(`${APP.name}${mock ? ' (mock data)' : ''} is running at http://127.0.0.1:${port}\nPress Ctrl+C to stop.\n`);
} catch (err) {
  const used = (err as NodeJS.ErrnoException).code === 'EADDRINUSE';
  process.stderr.write(used ? `Port ${port} is already in use. Stop the other program or set PORT to another number.\n` : `${(err as Error).message}\n`);
  process.exit(1);
}
