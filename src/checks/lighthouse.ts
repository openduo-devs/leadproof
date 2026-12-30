import lighthouse from 'lighthouse';

export interface LabResult {
  score: number;
  lcpMs: number | null;
  fcpMs: number | null;
  tbtMs: number | null;
  cls: number | null;
  speedIndexMs: number | null;
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * Lighthouse mobile performance on a browser that is already open. Returns null when it could not finish.
 * Lighthouse keeps global state, so runs in one process wait for each other.
 */
export function runLab(url: string, debugPort: number, ua: string): Promise<LabResult | null> {
  const turn = queue.then(() => measure(url, debugPort, ua));
  queue = turn;
  return turn;
}

async function measure(url: string, debugPort: number, ua: string): Promise<LabResult | null> {
  try {
    const run = await lighthouse(url, {
      port: debugPort,
      output: 'json',
      logLevel: 'silent',
      onlyCategories: ['performance'],
      formFactor: 'mobile',
      emulatedUserAgent: ua,
      maxWaitForLoad: 35_000,
      disableFullPageScreenshot: true,
    });
    const lhr = run?.lhr;
    const score = lhr?.categories.performance?.score;
    if (!lhr || lhr.runtimeError || score === null || score === undefined) return null;
    const num = (id: string): number | null => {
      const v = lhr.audits[id]?.numericValue;
      return typeof v === 'number' && Number.isFinite(v) ? v : null;
    };
    return {
      score: Math.round(score * 100),
      lcpMs: num('largest-contentful-paint'),
      fcpMs: num('first-contentful-paint'),
      tbtMs: num('total-blocking-time'),
      cls: num('cumulative-layout-shift'),
      speedIndexMs: num('speed-index'),
    };
  } catch {
    return null;
  }
}
