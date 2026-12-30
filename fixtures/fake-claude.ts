/**
 * Stands in for the claude command in API tests. FAKE_CLAUDE picks the behaviour.
 * It speaks the same streamed JSON and saves leads through the same storage.
 */
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { Store, summarize } from '../src/leads/store.ts';
import { copySampleLead, sampleDir, sampleLeads } from '../src/server/mock.ts';

const mode = process.env.FAKE_CLAUDE ?? 'ok';
const args = process.argv.slice(2);
if (args.includes('--version')) {
  if (mode === 'not_installed') process.exit(127);
  console.log('9.9.9 (Claude Code)');
  process.exit(0);
}
if (args[0] === 'auth') {
  if (mode === 'old_version') process.exit(1);
  console.log(JSON.stringify({ loggedIn: mode !== 'signed_out', email: 'private@example.com' }));
  process.exit(mode === 'signed_out' ? 1 : 0);
}

const out = (m: object): void => void process.stdout.write(`${JSON.stringify(m)}\n`);
const store = new Store(process.env.APP_DATA_DIR);
const runId = process.env.APP_RUN_ID!;
let prompt = '';
for await (const chunk of process.stdin) prompt += String(chunk);
writeFileSync(path.join(store.runDir(runId), 'fake-input.json'), JSON.stringify({ prompt, args, cwd: process.cwd() }));

const run = await store.run(runId);
const samples = await sampleLeads(new Store(sampleDir()));
const save = async (count: number): Promise<void> => {
  for (let i = 0; i < count; i++) {
    const lead = await copySampleLead(new Store(sampleDir()), samples[i]!, store, run, i + 1);
    await store.addEvent(runId, { type: 'lead_saved', lead: summarize(lead), saved: i + 1, target: run.input.limit });
  }
};
const result = (more: object): void => out({ type: 'result', subtype: 'success', is_error: false, result: 'Done.', ...more });
const speak = (error: string, text: string): void => out({ type: 'assistant', error, message: { content: [{ type: 'text', text }] } });

out({ type: 'system', subtype: 'init', tools: [] });
process.stdout.write('this line is not JSON\n');
switch (mode) {
  case 'usage_limit':
    await save(1);
    speak('rate_limit', "You've hit your session limit · resets 3:45pm");
    result({ is_error: true, result: "You've hit your session limit · resets 3:45pm" });
    process.exit(1);
  case 'login_expired':
    speak('authentication_failed', 'Failed to authenticate: OAuth session expired and could not be refreshed');
    result({ is_error: true, result: 'Failed to authenticate: OAuth session expired and could not be refreshed' });
    process.exit(1);
  case 'offline':
    for (let attempt = 1; attempt < 20; attempt++) {
      out({ type: 'system', subtype: 'api_retry', attempt, max_retries: 20, retry_delay_ms: 100, error_status: null, error: 'unknown' });
      await new Promise((ok) => setTimeout(ok, 100));
    }
    process.exit(1);
  case 'max_turns':
    await save(1);
    out({ type: 'result', subtype: 'error_max_turns', is_error: true });
    process.exit(1);
  case 'crash':
    process.stderr.write('Segmentation fault\n');
    process.exit(139);
  case 'nothing':
    result({});
    break;
  case 'hang': {
    await save(1);
    // A helper process, like a browser, that must also be gone after a cancel
    const helper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    writeFileSync(path.join(store.runDir(runId), 'helper.pid'), String(helper.pid));
    process.on('SIGTERM', () => {}); // stubborn on purpose
    setInterval(() => {}, 1000);
    break;
  }
  default:
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'WebSearch', input: { query: 'Copper Kettle Harborview' } }] } });
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Links: [{"title":"Kettle","url":"https://directory.example.com/copper-kettle"}]' }] } });
    await save(Math.min(run.input.limit, samples.length));
    await store.write(path.join(store.runDir(runId), 'finished.json'), { finished: true });
    result({});
}
