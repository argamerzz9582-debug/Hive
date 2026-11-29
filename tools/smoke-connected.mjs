/* Connected-mode smoke: boots a real HIVE server, then walks the UI to
 * Settings → SERVER → CONNECT and asserts the app-bar SRV chip + ONLINE. */
import chromium from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { mkdir } from 'node:fs/promises';

const BASE = process.env.BASE_URL ?? 'http://localhost:4173';
const TOKEN = 'smoke-connected-token';
const OUT = 'tools/shots';
await mkdir(OUT, { recursive: true });

if (!process.env.LD_LIBRARY_PATH?.includes('/tmp/al2023/lib')) {
  process.env.LD_LIBRARY_PATH = `/tmp/al2023/lib${process.env.LD_LIBRARY_PATH ? `:${process.env.LD_LIBRARY_PATH}` : ''}`;
}

const server = spawn(
  process.execPath,
  ['--disable-warning=ExperimentalWarning', '--import', 'tsx', 'server/src/index.ts'],
  {
    env: { ...process.env, PORT: '8787', HIVE_TOKEN: TOKEN, HIVE_DATA_DIR: '/tmp/hive-smoke-data' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }
);
let serverLog = '';
server.stdout.on('data', (d) => (serverLog += d));
server.stderr.on('data', (d) => (serverLog += d));

const killAll = () => {
  try {
    server.kill('SIGTERM');
  } catch {
    /* gone */
  }
};
process.on('exit', killAll);

let failures = 0;
const ok = (name, cond, extra = '') => {
  if (cond) console.log(`  ✓ ${name}`);
  else {
    failures += 1;
    console.log(`  ✗ ${name} ${extra}`);
  }
};

try {
  // Wait for server
  let up = false;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch('http://127.0.0.1:8787/api/status', {
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      if (r.ok) {
        up = true;
        break;
      }
    } catch {
      /* booting */
    }
    await sleep(250);
  }
  ok('server up on :8787', up, serverLog.slice(-300));

  const pageErrors = [];
  const browser = await puppeteer.launch({
    args: [...chromium.args, '--no-sandbox'],
    executablePath: await chromium.executablePath(),
    headless: true,
    defaultViewport: null,
  });

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    page.on('pageerror', (e) => pageErrors.push(e.message));

    await page.goto(BASE, { waitUntil: 'networkidle0', timeout: 30000 });

    // Onboarding → clock in.
    await page.waitForSelector('#hive-name', { timeout: 10000 });
    await page.click('#hive-name', { clickCount: 3 });
    await page.type('#hive-name', 'Dunder Mifflin');
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('CLOCK IN'));
      btn?.click();
    });
    await sleep(2000);

    // Settings tab.
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('.nav-item')].find((b) => b.textContent.includes('Settings'));
      btn?.click();
    });
    await sleep(600);

    // Fill SERVER section + connect.
    await page.waitForSelector('#srv-token', { timeout: 10000 });
    await page.type('#srv-token', TOKEN);
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'CONNECT');
      btn?.click();
    });

    // App-bar chip should turn SRV (online) — WS connects to localhost (same
    // origin host, allowed in headless).
    let connected = false;
    for (let i = 0; i < 30; i++) {
      await sleep(300);
      const chip = await page.$('.srv-chip.online');
      if (chip) {
        connected = true;
        break;
      }
    }
    ok('SRV chip online after CONNECT', connected);
    await page.screenshot({ path: `${OUT}/13-connected-settings.png` });

    // Server panel should read ONLINE.
    const statusText = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('.settings-row')];
      const r = rows.find((x) => x.textContent.includes('Status'));
      return r?.textContent ?? '';
    });
    ok('server status row ONLINE', statusText.includes('ONLINE'), statusText);

    // Free AI Hub shows verified counts (honest: 0 verified in sandbox).
    const hub = await page.evaluate(() => document.body.innerText.includes('FREE AI HUB'));
    ok('FREE AI HUB visible', hub);

    // Board shows Michael goal bar when connected.
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('.nav-item')].find((b) => b.textContent.includes('Board'));
      btn?.click();
    });
    await sleep(500);
    const goalBar = await page.$('.michael-bar');
    ok('Michael goal bar on Board', !!goalBar);
    await page.screenshot({ path: `${OUT}/14-connected-board.png` });

    // Disconnect → chip OFF, goal bar gone.
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('.nav-item')].find((b) => b.textContent.includes('Settings'));
      btn?.click();
    });
    await sleep(400);
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'DISCONNECT');
      btn?.click();
    });
    await sleep(600);
    const chips = await page.$$('.srv-chip');
    const statusAfter = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('.settings-row')];
      const r = rows.find((x) => x.textContent.includes('Status'));
      return r?.textContent ?? '';
    });
    ok(
      'DISCONNECT → chip gone + status OFFLINE',
      chips.length === 0 && statusAfter.includes('OFFLINE'),
      `chips=${chips.length} status=${statusAfter}`
    );

    ok('no pageerrors', pageErrors.length === 0, pageErrors.join(' | '));
  } finally {
    await browser.close();
  }

  console.log(failures === 0 ? '\nCONNECTED SMOKE: ALL CHECKS PASSED' : `\nCONNECTED SMOKE: ${failures} FAILED`);
  process.exitCode = failures === 0 ? 0 : 1;
} catch (err) {
  console.error('connected smoke error:', err);
  console.error('server log tail:', serverLog.slice(-800));
  process.exitCode = 1;
} finally {
  killAll();
}
