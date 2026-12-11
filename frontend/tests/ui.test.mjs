// UI smoke tests: the real frontend against the mock backend in headless Chrome.
// Run with `npm run build && npm run test:ui`.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, sleep, clickText, combo, connect, waitFor, waitForText } from './harness.mjs';

let app;
before(async () => { app = await start(); });
after(async () => { await app?.stop(); });

test('loads with sessions in folders and no errors', async () => {
  const page = await app.open();
  const names = await page.$$eval('#session-list li.session .session-name', (n) => n.map((x) => x.textContent));
  assert.ok(names.includes('web-01') && names.includes('homelab'), names.join());
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('connects, runs a command and opens the files panel', async () => {
  const page = await app.open();
  await connect(page, 'web-01');
  await waitForText(page, 'web-01:~$');
  await page.keyboard.type('uptime');
  await page.keyboard.press('Enter');
  await waitForText(page, 'load average');
  await waitFor(page, () => [...document.querySelectorAll('.sftp-list .tree-name')].some((n) => n.textContent === 'deploy.sh'));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('split view shows two shells and unsplits', async () => {
  const page = await app.open({ noFiles: true });
  await connect(page, 'web-01');
  await waitForText(page, 'web-01:~$');
  await combo(page, 'KeyE');
  await waitFor(page, () => document.querySelectorAll('.pane:not(.hidden)').length === 2);
  assert.equal(await page.$eval('.split-divider', (d) => d.classList.contains('hidden')), false);
  await combo(page, 'KeyE');
  await waitFor(page, () => document.querySelectorAll('.pane:not(.hidden)').length === 1);
  assert.equal(await page.$$eval('.tab', (t) => t.length), 2, 'unsplit keeps both tabs');
  await page.close();
});

test('a snippet goes to every open tab', async () => {
  const page = await app.open({ noFiles: true });
  await connect(page, 'web-01');
  await waitForText(page, 'web-01:~$');
  await combo(page, 'KeyE');
  await waitFor(page, () => document.querySelectorAll('.pane:not(.hidden)').length === 2);
  await sleep(200);
  await combo(page, 'KeyS');
  await waitFor(page, () => document.querySelector('#snippets-dialog[open]'));
  await page.keyboard.type('disk');
  await page.click('#snippet-all');
  await page.keyboard.press('Enter');
  await waitFor(page, () => [...document.querySelectorAll('.pane:not(.hidden) .xterm-rows')].filter((r) => r.innerText.includes('Mounted on')).length === 2);
  await page.close();
});

test('pasting several lines asks first', async () => {
  const page = await app.open({ noFiles: true });
  await connect(page, 'web-01');
  await waitForText(page, 'web-01:~$');
  await page.evaluate(() => { window.__clipboard = 'echo one\necho two\n'; });
  await combo(page, 'KeyV');
  await waitFor(page, () => document.querySelector('#confirm-dialog[open]'));
  assert.match(await page.$eval('#confirm-title', (n) => n.textContent), /Paste 2 lines/);
  await page.click('#confirm-cancel');
  await sleep(200);
  const writes = await page.evaluate(() => window.__calls.filter((c) => c[0] === 'Write').map((c) => c[2]).join(''));
  assert.ok(!writes.includes('echo one'), 'cancelled paste was sent');
  await page.close();
});

test('session dialog edits jump host and forwards, SOCKS has no target', async () => {
  const page = await app.open();
  await clickText(page, '#session-list li.session', 'db-primary', { button: 'right' });
  await clickText(page, '.menu button, .menu li, .menu div', 'Edit');
  await waitFor(page, () => document.querySelector('#session-dialog[open]'));
  assert.equal(await page.$eval('#session-dialog input[name=jumpHost]', (i) => i.value), 'deploy@bastion.acme.example:22');
  assert.equal(await page.$$eval('#forward-list .forward-row', (r) => r.length), 2);
  await page.click('#add-forward');
  await page.select('#forward-list .forward-row:last-child .fwd-type', 'dynamic');
  await page.type('#forward-list .forward-row:last-child .fwd-listen', '1080');
  assert.equal(await page.$eval('#forward-list .forward-row:last-child .fwd-host', (n) => getComputedStyle(n).visibility), 'hidden');
  await page.click('#session-dialog button[value=save]');
  const saved = await waitFor(page, () => window.__calls.find((c) => c[0] === 'SaveSession')?.[1]);
  assert.deepEqual(saved.forwards.at(-1), { type: 'dynamic', listenPort: 1080, host: 'localhost', port: 0 });
  await page.close();
});

test('a jump host asks for its own password', async () => {
  const page = await app.open({ noFiles: true });
  await connect(page, 'db-primary');
  await waitFor(page, () => document.querySelector('#prompt-dialog[open]'));
  assert.equal(await page.$eval('#prompt-title', (n) => n.textContent), 'Jump host password');
  await page.keyboard.type('bastion-pw');
  await page.keyboard.press('Enter');
  await waitForText(page, 'Forwarding localhost:5432');
  const set = await page.evaluate(() => window.__calls.find((c) => c[0] === 'SetJumpSecret'));
  assert.deepEqual(set, ['SetJumpSecret', 'deploy@bastion.acme.example:22', 'bastion-pw']);
  await page.close();
});

test('a second factor is asked in its own dialog', async () => {
  const page = await app.open({ noFiles: true });
  await connect(page, 'vpn-gateway');
  await waitFor(page, () => document.querySelector('#prompt-dialog[open]'));
  await page.keyboard.type('pw');
  await page.keyboard.press('Enter');
  await waitFor(page, () => document.querySelector('#auth-dialog[open]'));
  assert.match(await page.$eval('#auth-instruction', (n) => n.textContent), /authenticator/);
  assert.equal(await page.$eval('#auth-questions input', (i) => i.type), 'password');
  await page.keyboard.type('123456');
  await page.keyboard.press('Enter');
  await waitForText(page, 'vpn-gateway:~$');
  assert.equal(await page.$$eval('#auth-questions input', (i) => i.length), 0, 'answers left in the page');
  await page.close();
});

test('a changed host key warns, focuses Cancel and can be trusted', async () => {
  const page = await app.open({ noFiles: true });
  await connect(page, 'rebuilt');
  await waitFor(page, () => document.querySelector('#confirm-dialog[open]'));
  assert.equal(await page.$eval('#confirm-title', (n) => n.textContent), 'Host key changed');
  await sleep(100);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'confirm-cancel', 'Enter must not trust by accident');
  await page.click('#confirm-ok');
  await waitForText(page, 'rebuilt:~$');
  const call = await page.evaluate(() => window.__calls.find((c) => c[0] === 'TrustChangedHostKey'));
  assert.deepEqual(call, ['TrustChangedHostKey', 'rebuilt.acme.example:22']);
  await page.close();
});

test('known hosts lists keys and removes only Gophershell entries', async () => {
  const page = await app.open();
  await page.click('#open-settings');
  await clickText(page, '.settings-nav button', 'Known hosts');
  await waitFor(page, () => document.querySelectorAll('#known-hosts .known-host').length === 3);
  assert.equal(await page.$$eval('#known-hosts .known-host button', (b) => b.length), 2);
  await clickText(page, '#known-hosts .known-host button', 'Remove');
  await waitFor(page, () => document.querySelectorAll('#known-hosts .known-host').length === 2);
  await page.close();
});

test('the update popup offers an in-place update', async () => {
  const page = await app.open({ update: { available: true, latest: 'v0.8.1', url: 'https://example.com', canInstall: true } });
  await waitFor(page, () => !document.querySelector('#update-toast').classList.contains('hidden'));
  assert.equal(await page.$eval('#update-toast-main', (b) => b.textContent), 'Update now');
  await page.close();
});
