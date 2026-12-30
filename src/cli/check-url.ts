import { checkWebsite } from '../checks/website.ts';
import { normalizeUrl } from '../leads/clean.ts';
import { rankLead } from '../leads/rank.ts';
import { now, Store } from '../leads/store.ts';
import { StepError } from '../leads/workflow.ts';
import { writeReport } from '../report/render.ts';
import { suggestProblems, type Lead } from '../shared/index.ts';

/** Checks one address without Claude and writes a report with the built-in wording. */
export async function checkUrlReport(store: Store, input: string, options: { skipLab: boolean }): Promise<void> {
  const say = (s: string): void => void process.stdout.write(`${s}\n`);
  const url = normalizeUrl(input);
  if (!url) throw new StepError('That is not a valid web address.');
  // Kept apart from runs, so single checks do not appear in the lead list or the stats.
  const checks = new Store(`${store.dir}/checks`);
  const settings = await store.settings();
  const host = new URL(url).hostname.replace(/^www\./, '');
  const run = await checks.createRun({ city: 'Not given', businessType: 'website', service: settings.service || 'Website help', limit: 1 }, 'terminal');
  const id = `${run.id}-01`;
  const result = await checkWebsite(url, { shotsDir: checks.shotsDir(id), skipLab: options.skipLab, onProgress: (m) => say(`  ${m}...`) });
  await checks.saveEvidence(id, result.evidence);
  const mark = { ok: 'ok     ', problem: 'PROBLEM', info: 'info   ', unknown: 'unknown' };
  say('');
  for (const e of result.evidence) say(`${mark[e.status]}  ${e.id}  ${e.display}`);

  const problems = suggestProblems(result.evidence).slice(0, 3);
  const lead: Lead = {
    id, runId: run.id, name: host, businessType: 'website', city: host, stage: 'checked', createdAt: now(), updatedAt: now(),
    sources: [{ provider: 'web_address', url, retrievedAt: now() }],
    website: { status: 'has_website', url: result.finalUrl ?? url, searches: [], socialUrls: [] },
    problems, message: '', messageEvidenceIds: [], status: 'not_sent',
    ...(problems[0] ? { fixFirst: problems.length > 1 ? `Start with number 1. ${problems[0].fix}` : problems[0].fix } : {}),
    rank: rankLead({ problems, websiteStatus: 'has_website', hasContactForm: false, service: run.input.service, phone: result.phones[0], email: result.emails[0] }),
  };
  say('');
  if (!problems.length) {
    await checks.saveLead({ ...lead, stage: 'skipped', skipReason: 'No problems were found.' });
    await checks.finishRun(run.id, 'completed');
    const unknown = result.evidence.filter((e) => e.status === 'unknown').length;
    say(unknown > 8 ? 'The website could not be checked, so there is no report.' : 'No problems were found, so there is no report to write.');
    return;
  }
  const report = await writeReport(checks, lead, result.evidence, settings);
  await checks.saveLead({ ...lead, stage: 'saved' });
  await checks.finishRun(run.id, 'completed');
  say(`Report: ${report}`);
}
