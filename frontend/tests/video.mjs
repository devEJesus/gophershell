// Records the promo video from the mock backend (sample servers, no real hosts):
//   npm run build && node tests/video.mjs [out-folder]
// Writes gophershell.mp4 (16:9, 1920x1080) and gophershell-vertical.mp4 (9:16, 1080x1920,
// for Shorts and Reels). Needs ffmpeg. Captions are added by ffmpeg from the timeline below.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { start, sleep, clickText, combo, connect, waitFor, waitForText } from './harness.mjs';

const out = path.resolve(process.argv[2] ?? path.join(os.homedir(), 'Videos', 'gophershell'));
fs.mkdirSync(out, { recursive: true });
const font = process.env.VIDEO_FONT ?? '/usr/share/fonts/liberation/LiberationSans-Bold.ttf';

const app = await start();
// A small CSS viewport at a high pixel ratio makes the interface large in the 1920x1080 video.
const page = await app.open({ wiggle: true }, { width: 1024, height: 576 });
await page.setViewport({ width: 1024, height: 576, deviceScaleFactor: 1.875 });
// The performance page reads the server every 2 s; at 400 ms the graphs fill in a short clip.
await page.evaluate(() => {
  const si = window.setInterval.bind(window);
  window.setInterval = (fn, ms, ...a) => si(fn, ms === 2000 ? 400 : ms, ...a);
});

// The screencast only stores frames when the page changes, so a still page would shorten the
// video and push the captions out of step. A one-pixel flicker keeps the frames coming.
await page.evaluate(() => {
  const style = document.createElement('style');
  style.textContent = '@keyframes beat { from { opacity: .02 } to { opacity: .03 } } #beat { position: fixed; right: 0; bottom: 0; width: 1px; height: 1px; background: #fff; z-index: 99999; animation: beat 33ms steps(2) infinite; }';
  const dot = document.createElement('div');
  dot.id = 'beat';
  document.head.append(style);
  document.body.append(dot);
});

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
await client.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: 1920, maxHeight: 1080, everyNthFrame: 1 });
t0 = Date.now();

await say('All your SSH servers in one window', 3.2);
await say('A terminal in every tab', 4.2, async () => {
  await connect(page, 'web-01');
  await waitForText(page, 'web-01:~$');
  await sleep(400);
  await type('uptime');
});
await say('The server\u2019s files, right next to it', 3.4, async () => {
  await waitFor(page, () => document.querySelector('.sftp-list .tree-name'));
  await clickText(page, '.sftp-list .tree-name', 'app');
});
await say('See how busy the server is', 8, async () => {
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
  card.style.cssText = 'position:fixed;inset:0;z-index:9999;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;background:#1e1f22;color:#e6e6e6;font:600 64px/1.1 system-ui,sans-serif;text-align:center';
  card.innerHTML = '<div>Gophershell</div><div style="font-size:34px;font-weight:400;color:#8b8f98">Free and open source SSH client<br>for Linux and Windows</div><div style="font-size:38px;color:#4f8cff">gophershell.edgardev.pt</div>';
  document.body.append(card);
});
await sleep(3800);
await client.send('Page.stopScreencast');
await page.close();
await app.stop();
if (page.errors.length) console.warn('page errors:', page.errors);

// Captions: bottom bar on the 16:9 video; in the empty band above the picture on the vertical one.
// An end-card caption is not needed, the card carries its own text.
const list = path.join(framesDir, 'frames.txt');
fs.writeFileSync(list, frames.map((f, i) => {
  const next = frames[i + 1]?.at ?? f.at + 0.2;
  return `file '${f.file}'\nduration ${Math.max(next - f.at, 0.001).toFixed(4)}`;
}).join('\n') + `\nfile '${frames.at(-1).file}'\n`);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gophershell-video-'));
const filters = (size, y) => captions.map((c, i) => {
  const file = path.join(dir, `c${i}.txt`);
  fs.writeFileSync(file, c.text);
  return `drawtext=fontfile=${font}:textfile=${file}:fontcolor=white:fontsize=${size}:box=1:boxcolor=0x131209@0.82:boxborderw=22:x=(w-text_w)/2:y=${y}:enable='between(t,${c.from.toFixed(2)},${c.to.toFixed(2)})'`;
}).join(',');
const ff = (args) => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { stdio: 'inherit' });

ff(['-f', 'concat', '-safe', '0', '-i', list, '-vf', `fps=30,scale=1920:1080:flags=lanczos,${filters(54, 'h-th-60')}`, '-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', '30', '-an', path.join(out, 'gophershell.mp4')]);
ff(['-f', 'concat', '-safe', '0', '-i', list, '-filter_complex',
  `[0:v]fps=30,split[a][b];[a]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=40:6,eq=brightness=-0.15[bg];` +
  `[b]scale=1080:-2:flags=lanczos[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2+120,${filters(70, '300')}[v]`,
  '-map', '[v]', '-c:v', 'libx264', '-crf', '19', '-pix_fmt', 'yuv420p', '-r', '30', '-an', path.join(out, 'gophershell-vertical.mp4')]);
fs.rmSync(framesDir, { recursive: true });
console.log(`videos written to ${out}`);
