import net, { type AddressInfo } from 'node:net';
import { chromium, type Browser } from 'playwright';
import type { Guard } from './guard.ts';

export interface CheckBrowser {
  browser: Browser;
  debugPort: number;
  close(): Promise<void>;
}

async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((ok) => probe.listen(0, '127.0.0.1', ok));
  const { port } = probe.address() as AddressInfo;
  await new Promise((ok) => probe.close(ok));
  return port;
}

const isRoot = (): boolean => process.getuid?.() === 0;

/** Launches Chromium with its sandbox on. Falls back only where the system cannot provide one. */
export async function launchChromium(args: string[] = [], proxy?: string): Promise<Browser> {
  const options = { args, ...(proxy ? { proxy: { server: proxy, bypass: '<-loopback>' } } : {}) };
  if (isRoot()) return chromium.launch(options);
  try {
    return await chromium.launch({ ...options, chromiumSandbox: true });
  } catch (err) {
    if (!/sandbox|namespace|SUID/i.test(String(err))) throw err;
    process.stderr.write('Warning: Chromium could not start its sandbox on this system, continuing without it.\n');
    return chromium.launch(options);
  }
}

/** A browser whose whole network, loopback included, goes through the guard. */
export async function openCheckBrowser(guard: Guard): Promise<CheckBrowser> {
  const proxy = await guard.listen();
  const debugPort = await freePort();
  const browser = await launchChromium(
    [
      `--remote-debugging-port=${debugPort}`,
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--disable-quic',
      '--no-first-run',
    ],
    proxy,
  );
  return { browser, debugPort, close: () => browser.close() };
}

export async function browserReady(): Promise<{ ok: boolean; detail: string }> {
  try {
    const browser = await launchChromium();
    const version = browser.version();
    await browser.close();
    return { ok: true, detail: `Chromium ${version}` };
  } catch {
    return { ok: false, detail: 'Chromium is not installed or could not start. Run: npm run setup' };
  }
}
