// Records the promo videos from the mock backend (sample servers, no real hosts):
//   npm run build && node tests/video.mjs [out-folder]
// Writes gophershell.mp4 (16:9, 1920x1080) and gophershell-vertical.mp4 (9:16, 1080x1920, for
// Shorts and Reels). The vertical one is recorded again in a narrow window, so the interface
// fills the frame. Needs ffmpeg. Captions are added by ffmpeg from the timeline of each take.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { start, sleep, clickText, combo, connect, waitFor, waitForText } from './harness.mjs';

const out = path.resolve(process.argv[2] ?? path.join(os.homedir(), 'Videos', 'gophershell'));
fs.mkdirSync(out, { recursive: true });
const font = process.env.VIDEO_FONT ?? '/usr/share/fonts/liberation/LiberationSans-Bold.ttf';
const ff = (args) => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { stdio: 'inherit' });

const app = await start();

// take records one run through the app and returns the frames and the caption timeline.
async function take(tall) {
  // A small CSS viewport at a high pixel ratio makes the interface large in the video.
  const view = tall ? { width: 450, height: 650, deviceScaleFactor: 2.4 } : { width: 1024, height: 576, deviceScaleFactor: 1.875 };
  const page = await app.open({ wiggle: true, noFiles: tall }, view);
  await page.setViewport(view);
  await page.evaluate((isTall) => {
    // The performance page reads the server every 2 s; at 400 ms the graphs fill in a short clip.
    const si = window.setInterval.bind(window);
    window.setInterval = (fn, ms, ...a) => si(fn, ms === 2000 ? 400 : ms, ...a);
    if (!isTall) return;
    const style = document.createElement('style');
    style.textContent = `
      body.vt-list #app { grid-template-columns: 1fr; } body.vt-list main { display: none; }
      body.vt-term #app { grid-template-columns: 1fr; } body.vt-term #sidebar { display: none; }
      body.vt-files .sftp { position: absolute; inset: 0; width: auto !important; z-index: 15; }
      .perf-grid { grid-template-columns: 1fr 1fr; } .perf-big { font-size: 22px; }
      #session-list li.session { font-size: 15px; padding-top: 7px; padding-bottom: 7px; }`;
    document.head.append(style);
    document.body.classList.add('vt-list');
  }, tall);
  const mode = (name) => page.evaluate((n) => { document.body.classList.remove('vt-list', 'vt-term'); if (n) document.body.classList.add(n); }, name);

  const captions = [];
  let t0 = 0;
  const now = () => (Date.now() - t0) / 1000;
  async function say(text, seconds, work) {
    const from = now();
    if (work) await work();
    const rest = seconds - (now() - from);
    if (rest > 0) await sleep(rest * 1000);
    captions.push({ from, to: now(), text });
  }
  const type = async (text) => { await page.keyboard.type(text, { delay: 70 }); await page.keyboard.press('Enter'); };

  // Frames come from the browser with their own timestamps, so a still page lasts as long as it
  // really did. (page.screencast() plays frames at a fixed rate and would drift from the captions.)
  const framesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gophershell-frames-'));
  const frames = [];
  const client = await page.createCDPSession();
  client.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    const file = path.join(framesDir, `${frames.length}.jpg`);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    frames.push({ at: metadata.timestamp, file });
    client.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });
  await client.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: 1920, maxHeight: 1920, everyNthFrame: 1 });
  t0 = Date.now();

  await say('All your SSH servers in one window', 3.2);
  await say('A terminal in every tab', 4.2, async () => {
    await connect(page, 'web-01');
    if (tall) await mode('vt-term');
    await waitForText(page, 'web-01:~$');
    await sleep(400);
    await type('uptime');
  });
  await say('The server\u2019s files, right next to it', 3.4, async () => {
    if (tall) {
      await page.evaluate(() => document.body.classList.add('vt-files'));
      await page.click('.tab.active button[title="Toggle SFTP browser"]');
    }
    await waitFor(page, () => document.querySelector('.sftp-list .tree-name'));
    await clickText(page, '.sftp-list .tree-name', 'app');
  });
  await say('See how busy the server is', 8, async () => {
    if (tall) {
      await page.click('.tab.active button[title="Toggle SFTP browser"]');
      await page.evaluate(() => document.body.classList.remove('vt-files'));
    }
    await page.click('.tab.active button[title^="Performance"]');
  });
  await page.click('.perf:not(.hidden) .perf-head button');
  await sleep(300);
  await say('Split a tab into two shells', 3.4, async () => {
    await page.click('.pane:not(.hidden) .term');
    await combo(page, 'KeyE');
    await waitFor(page, () => document.querySelectorAll('.pane:not(.hidden)').length === 2);
  });
  await say('One command, every tab', 4.4, async () => {
    await sleep(500);
    await page.click('.pane.focused .term');
    await combo(page, 'KeyS');
    await waitFor(page, () => document.querySelector('#snippets-dialog[open]'));
    await page.click('#snippet-all');
    await page.focus('#snippet-search');
    await page.keyboard.type('disk', { delay: 90 });
    await sleep(600);
    await page.keyboard.press('Enter');
    await sleep(300);
  });
  await page.evaluate(() => {
    const card = document.createElement('div');
    card.style.cssText = 'position:fixed;inset:0;z-index:9999;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2.5vw;background:#1e1f22;color:#e6e6e6;font:600 min(64px,11vw)/1.1 system-ui,sans-serif;text-align:center';
    card.innerHTML = '<div>Gophershell</div><div style="font-size:min(34px,6vw);font-weight:400;color:#8b8f98">Free and open source SSH client<br>for Linux and Windows</div><div style="font-size:min(38px,6.4vw);color:#4f8cff">gophershell.edgardev.pt</div>';
    document.body.append(card);
  });
  await sleep(3800);
  await client.send('Page.stopScreencast');
  if (page.errors.length) console.warn('page errors:', page.errors);
  await page.close();

  const list = path.join(framesDir, 'frames.txt');
  fs.writeFileSync(list, frames.map((f, i) => {
    const next = frames[i + 1]?.at ?? f.at + 0.2;
    return `file '${f.file}'\nduration ${Math.max(next - f.at, 0.001).toFixed(4)}`;
  }).join('\n') + `\nfile '${frames.at(-1).file}'\n`);
  return { list, framesDir, captions };
}

// wrap breaks a caption into lines of at most `max` characters.
function wrap(text, max) {
  const lines = [];
  for (const word of text.split(' ')) {
    if (lines.length && (lines.at(-1) + ' ' + word).length <= max) lines[lines.length - 1] += ' ' + word;
    else lines.push(word);
  }
  return lines.join('\n');
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gophershell-video-'));
// drawtext filters: the same captions, in a bottom bar (wide) or centred in the top band (tall).
const drawtexts = (captions, { size, y, maxChars }) => captions.map((c, i) => {
  const file = path.join(tmp, `c${i}-${size}.txt`);
  fs.writeFileSync(file, wrap(c.text, maxChars));
  return `drawtext=fontfile=${font}:textfile=${file}:fontcolor=white:fontsize=${size}:line_spacing=12:text_align=center:box=1:boxcolor=0x131209@0.82:boxborderw=22:x=(w-text_w)/2:y=${y}:enable='between(t,${c.from.toFixed(2)},${c.to.toFixed(2)})'`;
}).join(',');
const encode = (name, ...extra) => ['-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', '30', '-an', ...extra, path.join(out, name)];

const wide = await take(false);
fs.writeFileSync(path.join(out, 'captions.json'), JSON.stringify(wide.captions.map((c) => ({ from: +c.from.toFixed(1), to: +c.to.toFixed(1), text: c.text })), null, 2));
ff(['-f', 'concat', '-safe', '0', '-i', wide.list, '-vf',
  `fps=30,scale=1920:1080:flags=lanczos,${drawtexts(wide.captions, { size: 54, y: 'h-th-60', maxChars: 60 })}`, ...encode('gophershell.mp4')]);
fs.rmSync(wide.framesDir, { recursive: true });

const tall = await take(true);
// The take is 1080 wide; a 360 px band above it carries the captions.
ff(['-f', 'concat', '-safe', '0', '-i', tall.list, '-vf',
  `fps=30,scale=1080:-2:flags=lanczos,pad=1080:1920:0:360:color=0x131209,${drawtexts(tall.captions, { size: 78, y: '(360-text_h)/2', maxChars: 23 })}`,
  ...encode('gophershell-vertical.mp4')]);
fs.rmSync(tall.framesDir, { recursive: true });
fs.rmSync(tmp, { recursive: true });
await app.stop();
console.log(`videos written to ${out}`);
