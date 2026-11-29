/* Headless smoke test: boots the app, walks the onboarding → floor → every
 * tab, captures screenshots and any console/page errors. */
import chromium from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';
import { mkdir } from 'node:fs/promises';

const BASE = process.env.BASE_URL ?? 'http://localhost:4173';
const OUT = 'tools/shots';
await mkdir(OUT, { recursive: true });

// The chromium build links against the bundled Amazon Linux libs; they only
// auto-extract inside AWS Lambda, so unpack them here and point the loader at
// them (see tools prep in the README).
if (!process.env.LD_LIBRARY_PATH?.includes('/tmp/al2023/lib')) {
  process.env.LD_LIBRARY_PATH = `/tmp/al2023/lib${process.env.LD_LIBRARY_PATH ? `:${process.env.LD_LIBRARY_PATH}` : ''}`;
}

const errors = [];
const browser = await puppeteer.launch({
  args: [...chromium.args, '--no-sandbox'],
  executablePath: await chromium.executablePath(),
  headless: true,
  defaultViewport: null
});

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  page.on('pageerror', (e) => {
    errors.push(`pageerror: ${e.message}`);
    console.log('PAGEERROR:', e.message);
  });
  page.on('console', (m) => {
    if (m.type() === 'error') {
      errors.push(`console: ${m.text()}`);
      console.log('CONSOLE-ERR:', m.text());
    }
  });

  await page.goto(BASE, { waitUntil: 'networkidle0', timeout: 30000 });
  await page.screenshot({ path: `${OUT}/01-onboarding.png` });

  // Clock in.
  await page.waitForSelector('#hive-name', { timeout: 10000 });
  await page.click('#hive-name', { clickCount: 3 });
  await page.type('#hive-name', 'Dunder Mifflin');
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('CLOCK IN'));
    btn?.click();
  });
  await new Promise((r) => setTimeout(r, 2500));
  await page.screenshot({ path: `${OUT}/02-floor.png` });

  // Tap through the nav.
  const tabs = ['Team', 'Board', 'Memory', 'Settings'];
  for (const [i, t] of tabs.entries()) {
    await page.evaluate((label) => {
      const btn = [...document.querySelectorAll('.nav-item')].find((b) => b.textContent.includes(label));
      btn?.click();
    }, t);
    await new Promise((r) => setTimeout(r, 700));
    await page.screenshot({ path: `${OUT}/0${i + 3}-${t.toLowerCase()}.png` });
  }

  // Hire sheet (FAB, only on floor/team/board) — pick the Free AI engine so
  // the new router is covered.
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.nav-item')].find((b) => b.textContent.includes('Team'));
    btn?.click();
  });
  await new Promise((r) => setTimeout(r, 400));
  await page.evaluate(() => document.querySelector('.fab')?.click());
  await new Promise((r) => setTimeout(r, 500));
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.sheet-panel .chip-btn')].find((b) =>
      b.textContent.includes('Free AI')
    );
    btn?.click();
  });
  await new Promise((r) => setTimeout(r, 300));
  await page.screenshot({ path: `${OUT}/07-hire-sheet.png` });

  // Actually hire someone.
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.sheet-panel button')].find((b) => b.textContent.trim() === 'HIRE');
    btn?.click();
  });
  await new Promise((r) => setTimeout(r, 800));
  await page.screenshot({ path: `${OUT}/08-after-hire.png` });

  // Board tabs: ask me.
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.nav-item')].find((b) => b.textContent.includes('Board'));
    btn?.click();
  });
  await new Promise((r) => setTimeout(r, 500));
  await page.evaluate(() => {
    const tab = [...document.querySelectorAll('.tab')].find((b) => b.textContent.includes('ASK ME'));
    tab?.click();
  });
  await new Promise((r) => setTimeout(r, 500));
  await page.screenshot({ path: `${OUT}/09-ask-me.png` });

  // Open an agent detail from Team — prefer the free-route hire (last card).
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.nav-item')].find((b) => b.textContent.includes('Team'));
    btn?.click();
  });
  await new Promise((r) => setTimeout(r, 500));
  await page.evaluate(() => {
    const cards = [...document.querySelectorAll('.agent-card')];
    (cards[cards.length - 1] ?? cards[0])?.click();
  });
  await new Promise((r) => setTimeout(r, 900));
  await page.screenshot({ path: `${OUT}/10-agent-detail.png` });

  // Send a message on the free-route agent: exercises the router error path
  // headlessly (endpoints unreachable from the sandbox → visible fallback).
  const hasComposer = await page.$('.composer-input');
  if (hasComposer) {
    await page.type('.composer-input', 'Quick check: summarize the office in one line.');
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('.composer button')].find((b) => b.textContent.includes('SEND'));
      btn?.click();
    });
    await new Promise((r) => setTimeout(r, 12000));
    await page.screenshot({ path: `${OUT}/12-free-route.png` });
  } else {
    const where = await page.evaluate(() => ({
      url: location.href,
      text: document.body.innerText.slice(0, 300),
      tabs: [...document.querySelectorAll('.nav-item')].map((n) => n.textContent)
    }));
    console.log('NO COMPOSER — page state:', JSON.stringify(where, null, 2));
    await page.screenshot({ path: `${OUT}/12-no-composer.png` });
  }

  // Let the simulation run a bit and re-shoot the floor.
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.nav-item')].find((b) => b.textContent.includes('Floor'));
    btn?.click();
  });
  await new Promise((r) => setTimeout(r, 4000));
  await page.screenshot({ path: `${OUT}/11-floor-later.png` });

  console.log('SMOKE OK');
  console.log('errors:', errors.length);
  for (const e of errors.slice(0, 20)) console.log(' -', e);
  process.exitCode = errors.length ? 1 : 0;
} finally {
  await browser.close();
}
