// Runs the built frontend (dist/) in headless Chrome against mock.js.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, '..', 'dist');
const mock = fs.readFileSync(path.join(here, 'mock.js'), 'utf8');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChrome() {
  const candidates = [process.env.CHROME_PATH, '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'];
  const found = candidates.find((p) => p && fs.existsSync(p));
  if (!found) throw new Error('no Chrome or Chromium found; set CHROME_PATH');
  return found;
}

// start serves dist/ and launches the browser; call stop() when done.
export async function start() {
  if (!fs.existsSync(path.join(dist, 'index.html'))) throw new Error('run `npm run build` first');
  const server = http.createServer((req, res) => {
    const file = path.join(dist, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    const target = file.endsWith(path.sep) ? path.join(file, 'index.html') : file;
    if (!target.startsWith(dist) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': types[path.extname(target)] ?? 'application/octet-stream' });
    fs.createReadStream(target).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const browser = await puppeteer.launch({ executablePath: findChrome(), headless: true, args: ['--no-sandbox', '--font-render-hinting=none'] });
  return {
    browser,
    // open loads the app with mock options (see mock.js); page errors are collected.
    async open(mockOptions = {}, { width = 1280, height = 760 } = {}) {
      const page = await browser.newPage();
      await page.setViewport({ width, height });
      page.errors = [];
      page.on('pageerror', (e) => page.errors.push(e.message));
      await page.evaluateOnNewDocument(`window.__mock = ${JSON.stringify(mockOptions)};\n${mock}`);
      await page.goto(url, { waitUntil: 'networkidle0' });
      await sleep(300);
      return page;
    },
    async stop() {
      await browser.close();
      server.close();
    },
  };
}

// clickText clicks the first element matching selector whose text starts with text.
export async function clickText(page, selector, text, { double = false, button = 'left' } = {}) {
  for (const h of await page.$$(selector)) {
    const t = await h.evaluate((n) => n.textContent.trim());
    const box = await h.boundingBox();
    if (box && (t === text || t.startsWith(text))) {
      await page.mouse.click(box.x + Math.min(box.width / 2, 60), box.y + box.height / 2, { clickCount: double ? 2 : 1, button });
      return;
    }
  }
  throw new Error(`no ${selector} with text "${text}"`);
}

export async function combo(page, key) {
  await page.keyboard.down('Control');
  await page.keyboard.down('Shift');
  await page.keyboard.press(key);
  await page.keyboard.up('Shift');
  await page.keyboard.up('Control');
}

export async function connect(page, name) {
  await clickText(page, '#session-list li.session', name, { double: true });
}

// terminalText returns the visible text of every shown terminal, left to right.
export const terminalText = (page) => page.evaluate(() =>
  [...document.querySelectorAll('.pane:not(.hidden) .xterm-rows')].map((r) => r.innerText));

// waitFor polls fn (run in the page) until it returns something truthy.
export async function waitFor(page, fn, arg, timeout = 3000) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await page.evaluate(fn, arg);
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${fn}`);
    await sleep(50);
  }
}

export async function waitForText(page, text, timeout = 3000) {
  const end = Date.now() + timeout;
  for (;;) {
    const all = (await terminalText(page)).join('\n');
    if (all.includes(text)) return;
    if (Date.now() > end) throw new Error(`timed out waiting for "${text}" in:\n${all}`);
    await sleep(50);
  }
}

export const openDialog = (page) => page.evaluate(() => document.querySelector('dialog[open]')?.id ?? null);
