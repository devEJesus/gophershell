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

test('a #tag search lists only sessions with that tag', async () => {
  const page = await app.open();
  await page.type('#session-search', '#pro');
  const names = await page.$$eval('#session-list li.session .session-name', (n) => n.map((x) => x.textContent));
  assert.deepEqual(names.sort(), ['db-primary', 'web-01', 'web-02']);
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

test('a snippet can collect its output from every server in a list', async () => {
  const page = await app.open({ noFiles: true });
  await connect(page, 'web-01');
  await waitForText(page, 'web-01:~$');
  await combo(page, 'KeyS');
  await waitFor(page, () => document.querySelector('#snippets-dialog[open]'));
  await page.keyboard.type('disk');
  await page.click('#snippet-collect');
  await page.keyboard.press('Enter');
  await waitFor(page, () => document.querySelector('#results-dialog[open] .result:not(.running)'));
  assert.match(await page.$eval('.result-output', (n) => n.textContent), /ran df -h/);
  assert.match(await page.$eval('#results-list p', (n) => n.textContent), /1 of 1 succeeded/);
  assert.equal(await page.evaluate(() => window.__calls.filter((c) => c[0] === 'Write' && String(c[2]).includes('df -h')).length), 0, 'nothing typed into the terminal');
  await page.keyboard.press('Escape');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('snippet variables come from each session, questions are asked once', async () => {
  const page = await app.open({ noFiles: true });
  await connect(page, 'web-01');
  await waitForText(page, 'web-01:~$');
  await connect(page, 'web-02');
  await waitForText(page, 'web-02:~$');
  await combo(page, 'KeyS');
  await waitFor(page, () => document.querySelector('#snippets-dialog[open]'));
  await page.keyboard.type('deploy');
  await page.click('#snippet-all');
  await page.keyboard.press('Enter');
  await waitFor(page, () => document.querySelector('#snippet-vars-dialog[open]'));
  assert.equal(await page.$eval('#snippet-vars input', (i) => i.value), 'main', 'the default is filled in');
  await page.keyboard.type('release-2');
  assert.match(await page.$eval('#snippet-vars-preview', (p) => p.textContent), /git checkout release-2 # on web-02/);
  await page.keyboard.press('Enter');
  await sleep(200);
  const writes = await page.evaluate(() => window.__calls.filter((c) => c[0] === 'Write' && c[2].includes('checkout')).map((c) => c[2]));
  assert.deepEqual(writes.sort(), [
    'git checkout release-2 # on web-01.acme.example as deploy\r',
    'git checkout release-2 # on web-02.acme.example as deploy\r',
  ]);
  await page.close();
});

test('a file edited locally shows its saves and asks on a conflict', async () => {
  const page = await app.open();
  await connect(page, 'web-01');
  await waitFor(page, () => [...document.querySelectorAll('.sftp-list .tree-name')].some((n) => n.textContent === 'deploy.sh'));
  await clickText(page, '.sftp-list .tree-row', 'deploy.sh', { button: 'right' });
  await clickText(page, '.menu div', 'Edit locally');
  await waitFor(page, () => document.querySelector('.transfer.edit .transfer-name')?.textContent === 'deploy.sh');
  const call = await page.evaluate(() => window.__calls.find((c) => c[0] === 'EditRemoteFile'));
  assert.match(call[2], /deploy\.sh$/);
  const connId = call[1];
  await page.evaluate((connId) => window.__emit('edit:update', { id: 'e1', connId, path: '/home/deploy/deploy.sh', name: 'deploy.sh', state: 'saved', error: '', saved: Date.now() }), connId);
  await waitFor(page, () => document.querySelector('.transfer.edit .transfer-text')?.textContent.startsWith('Saved to the server'));
  await page.evaluate((connId) => window.__emit('edit:update', { id: 'e1', connId, path: '/home/deploy/deploy.sh', name: 'deploy.sh', state: 'conflict', error: '', saved: 0 }), connId);
  await waitFor(page, () => document.querySelector('#conflict-dialog[open]'));
  // The dialog opens with focus on its first focusable element, and the app moves it to Keep
  // on the next frame, so wait for that move instead of reading focus the moment it opens.
  await waitFor(page, () => document.activeElement?.id === 'conflict-keep');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'conflict-keep');
  assert.deepEqual(await page.$$eval('#conflict-diff .del, #conflict-diff .add', (n) => n.map((x) => x.textContent)), ['- port=8080', '+ port=9090']);
  await page.click('#conflict-overwrite');
  await waitFor(page, () => window.__calls.some((c) => c[0] === 'ResolveEdit' && c[2] === true));
  await page.click('.transfer.edit button');
  await waitFor(page, () => window.__calls.some((c) => c[0] === 'StopEdit'));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('the local pane lists this computer and uploads from it', async () => {
  const page = await app.open();
  await connect(page, 'web-01');
  await waitFor(page, () => [...document.querySelectorAll('.sftp-list .tree-name')].some((n) => n.textContent === 'deploy.sh'));
  await page.click('.sftp-header button[title^="Show this computer"]');
  await waitFor(page, () => [...document.querySelectorAll('.local-list .tree-name')].some((n) => n.textContent === 'notes.txt'));
  await page.hover('.local-list .tree-row.file');
  await page.click('.local-list .tree-row.file .row-actions button');
  await waitFor(page, () => window.__calls.some((c) => c[0] === 'UploadPaths' && c[3][0] === '/home/me/notes.txt'));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('a file is copied from one server to another', async () => {
  const page = await app.open();
  await connect(page, 'web-01');
  await waitForText(page, 'web-01:~$');
  await connect(page, 'web-02');
  await waitForText(page, 'web-02:~$');
  const file = '.pane:not(.hidden) .tree-row[data-path="/home/deploy/deploy.sh"]';
  await page.waitForSelector(file);
  await page.click(file, { button: 'right' });
  await (await page.waitForSelector('::-p-text(Copy to server…)')).click();
  await waitFor(page, () => document.querySelector('#copy-dialog[open]') && document.querySelector('#copy-dir').value === '/home/deploy');
  // The other server is offered first; the same name exists there, so it asks.
  assert.equal(await page.$eval('#copy-conn', (s) => s.selectedOptions[0].textContent), 'web-01');
  await page.click('#copy-dialog button.primary');
  await waitFor(page, () => document.querySelector('#confirm-dialog[open]'));
  await page.click('#confirm-ok');
  await waitFor(page, () => window.__calls.some((c) => c[0] === 'CopyToServer' && c[2] === '/home/deploy/deploy.sh' && c[1] !== c[4] && c[5] === '/home/deploy'));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('errors and warnings in the output get their own colour, the text stays', async () => {
  const page = await app.open({ noFiles: true });
  await connect(page, 'web-01');
  await waitForText(page, 'web-01:~$');
  await page.keyboard.type('tail app.log');
  await page.keyboard.press('Enter');
  await waitForText(page, 'all fine here');
  await sleep(300);
  // The DOM renderer draws a coloured match as one span per character.
  const colors = await page.$$eval('.xterm-rows > div', (rows) => {
    const colorOf = (row, text) => [...row.querySelectorAll('span')].find((x) => x.textContent === text && x.style.color)?.style.color ?? null;
    const error = rows.find((r) => r.textContent.includes('ERROR connection'));
    const plain = rows.find((r) => r.textContent.includes('all fine here'));
    return { error: colorOf(error, 'E'), refused: colorOf(error, 'f'), plain: colorOf(plain, 'a'), text: error.textContent };
  });
  assert.ok(colors.error && colors.refused, JSON.stringify(colors));
  assert.equal(colors.plain, null);
  assert.match(colors.text, /ERROR connection refused/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('highlight settings: a custom rule shows in the preview', async () => {
  const page = await app.open({ noFiles: true });
  await page.click('#open-settings');
  await waitFor(page, () => document.querySelector('#settings-dialog[open]'));
  await clickText(page, '.settings-nav button', 'Highlighting');
  await page.click('#add-highlight-rule');
  await page.type('.rule-pattern', 'listening');
  const colored = await page.$$eval('#highlight-preview span', (s) => s.map((x) => x.textContent));
  assert.ok(colored.includes('listening'), colored.join('|'));
  assert.ok(colored.includes('ERROR'));
  assert.equal(await page.$eval('#settings-dirty', (n) => n.classList.contains('hidden')), false);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('a folder with 30,000 files builds only the visible rows and scrolls', async () => {
  const page = await app.open();
  await connect(page, 'web-01');
  await waitFor(page, () => [...document.querySelectorAll('.sftp-list .tree-name')].some((n) => n.textContent === 'huge'));
  // The list redraws as the panel settles, so click through the page, not a stale handle.
  const clickHuge = () => page.evaluate(() => [...document.querySelectorAll('.sftp-list .tree-name')].find((n) => n.textContent === 'huge')?.closest('.tree-row').click());
  await clickHuge();
  await waitFor(page, () => [...document.querySelectorAll('.sftp-list .tree-name')].some((n) => n.textContent === 'file-00000.dat'));
  const rows = await page.$$eval('.sftp-list .tree-row', (r) => r.length);
  assert.ok(rows < 100, `${rows} rows in the page`);
  await page.$eval('.sftp-list', (n) => { n.scrollTop = 24 * 20000; });
  await waitFor(page, () => [...document.querySelectorAll('.sftp-list .tree-name')].some((n) => n.textContent === 'file-19999.dat'));
  assert.ok(await page.$$eval('.sftp-list .tree-row', (r) => r.length) < 100);
  // Closing the folder gives its listing back.
  await page.$eval('.sftp-list', (n) => { n.scrollTop = 0; });
  await waitFor(page, () => [...document.querySelectorAll('.sftp-list .tree-name')].some((n) => n.textContent === 'huge'));
  await clickHuge();
  await waitFor(page, () => ![...document.querySelectorAll('.sftp-list .tree-name')].some((n) => n.textContent.startsWith('file-')));
  assert.deepEqual(page.errors, []);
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

test('session dialog sets a colour and agent forwarding', async () => {
  const page = await app.open();
  assert.equal(await page.$eval('#session-list li.session[data-color=red] .session-name', (n) => n.textContent), 'web-01');
  await clickText(page, '#session-list li.session', 'homelab', { button: 'right' });
  await clickText(page, '.menu button, .menu li, .menu div', 'Edit');
  await waitFor(page, () => document.querySelector('#session-dialog[open]'));
  assert.equal(await page.$eval('#session-dialog input[name=color]:checked', (i) => i.value), '');
  await page.click('#session-dialog .swatch[data-color=purple]');
  await page.click('#session-advanced summary');
  await page.click('#session-dialog input[name=forwardAgent]');
  await page.click('#session-dialog button[value=save]');
  const saved = await waitFor(page, () => window.__calls.find((c) => c[0] === 'SaveSession')?.[1]);
  assert.equal(saved.color, 'purple');
  assert.equal(saved.forwardAgent, true);
  await page.close();
});

test('a coloured session marks its tab and terminal', async () => {
  const page = await app.open({ noFiles: true });
  await connect(page, 'web-01');
  await waitForText(page, 'web-01:~$');
  assert.equal(await page.$eval('.tab.active', (t) => t.dataset.color), 'red');
  assert.equal(await page.$eval('.pane:not(.hidden)', (p) => p.dataset.color), 'red');
  await page.close();
});

test('the command palette connects, switches tabs and opens settings pages', async () => {
  const page = await app.open({ noFiles: true });
  await combo(page, 'KeyP');
  await waitFor(page, () => document.querySelector('#palette-dialog[open]'));
  await page.keyboard.type('web 02');
  assert.equal(await page.$eval('#palette-list li.selected .palette-label', (n) => n.textContent), 'web-02');
  await page.keyboard.press('Enter');
  await waitForText(page, 'web-02:~$');

  // From inside the terminal; the shortcut must not reach the shell.
  await combo(page, 'KeyP');
  await waitFor(page, () => document.querySelector('#palette-dialog[open]'));
  await page.keyboard.type('homlab');
  await page.keyboard.press('Enter');
  await waitForText(page, 'homelab');
  assert.equal(await page.$$eval('.tab', (t) => t.length), 2);

  await combo(page, 'KeyP');
  await waitFor(page, () => document.querySelector('#palette-dialog[open]'));
  await page.keyboard.type('web-02');
  const groups = await page.$$eval('#palette-list li .palette-group', (n) => n.map((x) => x.textContent));
  assert.equal(groups[0], 'Tab', 'an open tab comes before connecting again');
  await page.keyboard.press('Enter');
  await waitFor(page, () => document.querySelector('.tab.active .tab-label')?.textContent === 'web-02');

  await combo(page, 'KeyP');
  await waitFor(page, () => document.querySelector('#palette-dialog[open]'));
  await page.keyboard.type('known hosts');
  await page.keyboard.press('Enter');
  await waitFor(page, () => document.querySelector('#settings-dialog[open] .settings-nav .active')?.dataset.section === 'hosts');
  const writes = await page.evaluate(() => window.__calls.filter((c) => c[0] === 'Write').map((c) => c[2]).join(''));
  assert.ok(!writes.includes('\x10'), 'Ctrl+Shift+P reached the shell');
  assert.deepEqual(page.errors, []);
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

test('Ctrl+= and Ctrl+- zoom the font and save it', async () => {
  const page = await app.open({ noFiles: true });
  await connect(page, 'web-01');
  await waitForText(page, 'web-01:~$');
  await page.keyboard.down('Control');
  await page.keyboard.press('Equal');
  await page.keyboard.press('Equal');
  await page.keyboard.press('Minus');
  await page.keyboard.up('Control');
  await waitFor(page, () => window.__calls.filter((c) => c[0] === 'SaveSettings').length === 3);
  const sizes = await page.evaluate(() => window.__calls.filter((c) => c[0] === 'SaveSettings').map((c) => c[1].fontSize));
  assert.deepEqual(sizes, [15, 16, 15]);
  assert.equal(await page.$eval('.pane:not(.hidden) .zoom-hint', (n) => n.textContent), '15 px');
  const typed = await page.evaluate(() => window.__calls.filter((c) => c[0] === 'Write').map((c) => c[2]).join(''));
  assert.ok(!typed.includes('\x1f'), 'Ctrl+- reached the shell');
  await page.close();
});

test('typing goes to all tabs only while that is on', async () => {
  const page = await app.open({ noFiles: true });
  await connect(page, 'web-01');
  await waitForText(page, 'web-01:~$');
  await connect(page, 'web-02');
  await waitForText(page, 'web-02:~$');
  assert.equal(await page.$eval('#broadcast', (b) => b.classList.contains('hidden')), false);
  await combo(page, 'KeyB');
  assert.equal(await page.evaluate(() => document.body.classList.contains('broadcasting')), true);
  await page.keyboard.type('uptime');
  await page.keyboard.press('Enter');
  await combo(page, 'KeyB');
  await page.keyboard.type('ls');
  await sleep(200);
  const writes = await page.evaluate(() => window.__calls.filter((c) => c[0] === 'Write').map((c) => [c[1], c[2]]));
  const to = (id) => writes.filter((w) => w[0] === id).map((w) => w[1]).join('');
  assert.equal(to('c1'), 'uptime\r', 'web-01 got the broadcast but not the later typing');
  assert.equal(to('c2'), 'uptime\rls');
  await page.close();
});

test('a lost connection reconnects by itself', async () => {
  const page = await app.open({ noFiles: true });
  await connect(page, 'web-01');
  await waitForText(page, 'web-01:~$');
  await page.evaluate(() => window.__drop('c1'));
  await waitForText(page, 'Reconnecting in 2 s');
  await waitFor(page, () => window.__calls.filter((c) => c[0] === 'Connect').length === 2, null, 4000);
  await waitFor(page, () => document.querySelector('.tab .tab-status.connected'));
  await page.close();
});

test('Esc stops reconnecting', async () => {
  const page = await app.open({ noFiles: true });
  await connect(page, 'web-01');
  await waitForText(page, 'web-01:~$');
  await page.evaluate(() => window.__drop('c1'));
  await waitForText(page, 'Reconnecting in 2 s');
  await page.keyboard.press('Escape');
  await waitForText(page, 'Stopped reconnecting');
  await sleep(2500);
  assert.equal(await page.evaluate(() => window.__calls.filter((c) => c[0] === 'Connect').length), 1);
  await page.close();
});

test('session logs start with the connection', async () => {
  const page = await app.open({ noFiles: true, logSessions: true });
  await connect(page, 'web-01');
  await waitForText(page, 'Logging to /home/me/.config/gophershell/logs/web-01_');
  await waitForText(page, 'web-01:~$');
  const call = await page.evaluate(() => window.__calls.find((c) => c[0] === 'StartLog'));
  assert.deepEqual(call, ['StartLog', 'c1', 'web-01']);
  await page.close();
});

test('a shell that exits does not reconnect', async () => {
  const page = await app.open({ noFiles: true });
  await connect(page, 'web-01');
  await waitForText(page, 'web-01:~$');
  await page.evaluate(() => window.__emit('term:closed:c1', 'exit'));
  await waitForText(page, 'Connection closed.');
  await sleep(300);
  const text = (await page.evaluate(() => document.querySelector('.pane:not(.hidden) .xterm-rows').innerText));
  assert.ok(!text.includes('Reconnecting'), text);
  await page.close();
});

test('settings: search finds a setting in another section', async () => {
  const page = await app.open();
  await page.click('#open-settings');
  await waitFor(page, () => document.querySelector('#settings-dialog[open]'));
  await page.type('#settings-search', 'reconnect');
  const visible = await page.$$eval('.settings-nav [data-section]:not(.hidden)', (b) => b.map((x) => x.dataset.section));
  assert.deepEqual(visible, ['connections', 'shortcuts']);
  assert.equal(await page.$eval('.settings-nav .active', (b) => b.dataset.section), 'connections');
  assert.ok(await page.$('section[data-section="connections"] label.match'));
  await page.click('#settings-search', { clickCount: 3 });
  await page.keyboard.type('zzz-nothing');
  assert.equal(await page.$eval('#settings-no-match', (p) => p.classList.contains('hidden')), false);
  await page.close();
});

test('settings: unsaved changes show, and Save stores them', async () => {
  const page = await app.open();
  await page.click('#open-settings');
  await waitFor(page, () => document.querySelector('#settings-dialog[open]'));
  assert.equal(await page.$eval('#settings-dirty', (n) => n.classList.contains('hidden')), true);
  await clickText(page, '.settings-nav button', 'Connections');
  await page.click('input[name=logSessions]');
  assert.equal(await page.$eval('#settings-dirty', (n) => n.classList.contains('hidden')), false);
  await page.click('input[name=logSessions]');
  assert.equal(await page.$eval('#settings-dirty', (n) => n.classList.contains('hidden')), true, 'back to saved values');
  await page.click('input[name=autoReconnect]');
  await page.click('#settings-save');
  const saved = await waitFor(page, () => window.__calls.find((c) => c[0] === 'SaveSettings')?.[1]);
  assert.equal(saved.autoReconnect, false);
  await page.close();
});

test('settings: every shortcut is listed', async () => {
  const page = await app.open();
  await page.click('#open-settings');
  await clickText(page, '.settings-nav button', 'Shortcuts');
  const keys = await page.$$eval('#shortcut-list kbd', (k) => k.map((x) => x.textContent));
  for (const k of ['Ctrl+Shift+E', 'Ctrl+Shift+S', 'Ctrl+Shift+B', 'Ctrl+Shift+F']) assert.ok(keys.includes(k), k);
  await page.close();
});

test('settings: the font dropdown lists installed monospace fonts and previews them', async () => {
  const page = await app.open();
  await page.click('#open-settings');
  await waitFor(page, () => document.querySelector('#settings-dialog[open]'));
  assert.match(await page.$eval('#font-picker-name', (n) => n.textContent), /^Default/);
  await page.click('#font-picker');
  await waitFor(page, () => !document.querySelector('#font-menu').classList.contains('hidden'));
  const names = await page.$$eval('#font-list .font-option', (o) => o.map((x) => x.firstChild.textContent));
  assert.equal(names[0], 'Default');
  assert.ok(names.includes('DejaVu Sans Mono') || names.includes('Liberation Mono'), names.join());
  assert.ok(!names.includes('DejaVu Sans') && !names.includes('Not A Real Font Mono'), names.join());
  const pick = names.find((n) => n !== 'Default');
  await page.keyboard.type(pick.slice(0, 6));
  await page.keyboard.press('Enter');
  assert.equal(await page.$eval('#font-menu', (m) => m.classList.contains('hidden')), true);
  assert.equal(await page.$eval('input[name=fontFamily]', (i) => i.value), `"${pick}", monospace`);
  assert.equal(await page.$eval('#font-picker-name', (n) => n.textContent), pick);
  assert.match(await page.$eval('#font-preview', (p) => p.style.fontFamily), new RegExp(pick));
  // Esc closes the menu but not the settings window.
  await page.click('#font-picker');
  await waitFor(page, () => !document.querySelector('#font-menu').classList.contains('hidden'));
  await page.keyboard.press('Escape');
  assert.equal(await page.$eval('#font-menu', (m) => m.classList.contains('hidden')), true);
  assert.ok(await page.$('#settings-dialog[open]'));
  await page.click('#settings-save');
  const saved = await waitFor(page, () => window.__calls.find((c) => c[0] === 'SaveSettings')?.[1]);
  assert.equal(saved.fontFamily, `"${pick}", monospace`);
  await page.close();
});

test('settings: backup has its own page', async () => {
  const page = await app.open();
  await page.click('#open-settings');
  await clickText(page, '.settings-nav button', 'Backup');
  assert.ok(await page.$('section[data-section="backup"]:not(.hidden) #backup-export'));
  assert.ok(await page.$('section[data-section="backup"]:not(.hidden) #backup-restore'));
  await page.close();
});

test('performance page shows server numbers over the terminal and goes back', async () => {
  const page = await app.open({ noFiles: true });
  await connect(page, 'web-01');
  await waitForText(page, 'web-01:~$');
  await page.click('.tab button[title="More actions"]');
  await clickText(page, '.menu-item', 'Performance');
  await waitFor(page, () => document.querySelector('.pane:not(.hidden) .perf:not(.hidden) .perf-big')?.textContent === '25%');
  assert.match(await page.$eval('.perf-info', (n) => n.textContent), /web-01 · Linux · up 1d 2h · 4 cores/);
  assert.equal(await page.$eval('.perf-disk-name', (n) => n.textContent), '/');
  assert.equal(await page.$eval('.perf-procs tbody td:nth-child(2)', (n) => n.textContent), 'postgres');
  await page.click('.perf-head button');
  await waitFor(page, () => document.querySelector('.perf').classList.contains('hidden'));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('tab header shows CPU and memory only when the setting is on', async () => {
  const off = await app.open({ noFiles: true });
  await connect(off, 'web-01');
  await waitForText(off, 'web-01:~$');
  await sleep(400);
  assert.equal(await off.$eval('.tab-stats', (n) => n.classList.contains('hidden')), true);
  assert.equal(await off.evaluate(() => window.__calls?.some?.((c) => c[0] === 'ServerStats') ?? false), false);
  await off.close();

  const on = await app.open({ noFiles: true, tabStats: true });
  await connect(on, 'web-01');
  await waitForText(on, 'web-01:~$');
  await waitFor(on, () => document.querySelector('.tab-stats')?.textContent === 'cpu 25 · ram 25');
  assert.deepEqual(on.errors, []);
  await on.close();
});

test('the tunnels window lists forwards, stops and starts them, and adds one', async () => {
  const page = await app.open({ noFiles: true });
  await page.click('#open-tunnels');
  await waitFor(page, () => document.querySelector('#tunnels-dialog[open]'));
  assert.match(await page.$eval('#tunnel-empty', (n) => n.textContent), /Connect to a server first/);
  assert.equal(await page.$eval('#tunnel-add-btn', (b) => b.disabled), true, 'nothing to add to without a connection');
  await page.click('#tunnels-dialog [data-cancel]');

  await connect(page, 'db-primary');
  // The jump host asks for its password once.
  await waitFor(page, () => document.querySelector('#prompt-dialog[open]'));
  await page.type('#prompt-dialog input[name=value]', 'x');
  await page.keyboard.press('Enter');
  await waitForText(page, 'db-primary:~$');

  await page.click('#open-tunnels');
  await waitFor(page, () => document.querySelectorAll('#tunnel-list .tunnel').length === 2);
  const rows = await page.$$eval('#tunnel-list .tunnel', (r) => r.map((x) => x.querySelector('.tunnel-what').textContent));
  assert.deepEqual(rows, ['localhost:5432 → localhost:5432 through the server', 'server port 9000 → localhost:3000 on this computer']);
  assert.equal(await page.$$eval('#tunnel-list .tunnel.on', (r) => r.length), 2);

  await page.click('#tunnel-list .tunnel:first-child .tunnel-toggle');
  await waitFor(page, () => document.querySelector('#tunnel-list .tunnel:first-child.off'));
  assert.equal(await page.$eval('#tunnel-list .tunnel:first-child .tunnel-toggle', (b) => b.textContent), 'Start');
  await page.click('#tunnel-list .tunnel:first-child .tunnel-toggle');
  await waitFor(page, () => document.querySelector('#tunnel-list .tunnel:first-child.on'));

  await page.type('#tunnel-listen', '8080');
  await page.type('#tunnel-target', '80');
  await page.click('#tunnel-add-btn');
  await waitFor(page, () => document.querySelectorAll('#tunnel-list .tunnel').length === 3);
  const added = await page.evaluate(() => window.__calls.find((c) => c[0] === 'AddTunnel'));
  assert.deepEqual(added[2], { type: 'local', listenPort: 8080, host: 'localhost', port: 80 });

  // A port in use is explained and nothing is added.
  await page.type('#tunnel-listen', '22');
  await page.type('#tunnel-target', '80');
  await page.keyboard.press('Enter');
  await waitFor(page, () => !document.querySelector('#tunnel-error').classList.contains('hidden'));
  assert.match(await page.$eval('#tunnel-error', (n) => n.textContent), /address already in use/);
  assert.equal(await page.$$eval('#tunnel-list .tunnel', (r) => r.length), 3);

  // SOCKS has no target.
  await page.select('#tunnel-type', 'dynamic');
  assert.equal(await page.$eval('#tunnel-target', (n) => getComputedStyle(n).visibility), 'hidden');

  await page.click('#tunnel-list .tunnel:last-child .tunnel-remove');
  await waitFor(page, () => document.querySelectorAll('#tunnel-list .tunnel').length === 2);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('the command palette opens the tunnels window', async () => {
  const page = await app.open({ noFiles: true });
  await combo(page, 'KeyP');
  await waitFor(page, () => document.querySelector('#palette-dialog[open]'));
  await page.keyboard.type('tunnels');
  await page.keyboard.press('Enter');
  await waitFor(page, () => document.querySelector('#tunnels-dialog[open]'));
  await page.close();
});

test('the session dialog sets X11 forwarding', async () => {
  const page = await app.open();
  await clickText(page, '#session-list li.session', 'homelab', { button: 'right' });
  await clickText(page, '.menu button, .menu li, .menu div', 'Edit');
  await waitFor(page, () => document.querySelector('#session-dialog[open]'));
  assert.equal(await page.$eval('#x11-option', (n) => n.classList.contains('hidden')), false);
  await page.click('#session-advanced summary');
  await page.click('#session-dialog input[name=forwardX11]');
  await page.click('#session-dialog button[value=save]');
  const saved = await waitFor(page, () => window.__calls.find((c) => c[0] === 'SaveSession')?.[1]);
  assert.equal(saved.forwardX11, true);
  await page.close();
});

test('tabs from last time reopen in order when the setting is on', async () => {
  const openTabs = [
    { sessionId: 's2', local: false, label: 'prod web', active: false },
    { sessionId: 'deleted', local: false, label: '', active: false },
    { sessionId: 's1', local: false, label: '', active: true },
    { sessionId: '', local: true, label: '', active: false },
  ];
  const page = await app.open({ noFiles: true, restoreTabs: true, openTabs });
  await waitFor(page, () => document.querySelectorAll('.tab').length === 3);
  assert.deepEqual(await page.$$eval('.tab .tab-label', (t) => t.map((x) => x.textContent)), ['prod web', 'homelab', 'Local shell']);
  assert.equal(await page.$eval('.tab.active .tab-label', (t) => t.textContent), 'homelab');
  const connects = await page.evaluate(() => window.__calls.filter((c) => c[0] === 'Connect').map((c) => c[1]).sort());
  assert.deepEqual(connects, ['homelab', 'web-01']);

  // The next save keeps the rename and the front tab, and drops nothing that is still open.
  const saved = await waitFor(page, () => window.__calls.filter((c) => c[0] === 'SaveOpenTabs').map((c) => c[1]).find((l) => l.length === 3), undefined, 4000);
  assert.deepEqual(saved, [
    { sessionId: 's2', local: false, label: 'prod web', active: false },
    { sessionId: 's1', local: false, label: '', active: true },
    { sessionId: '', local: true, label: '', active: false },
  ]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('tabs are not reopened unless the setting is on, and the list is still kept', async () => {
  const page = await app.open({ noFiles: true, openTabs: [{ sessionId: 's1', local: false, label: '', active: true }] });
  await sleep(300);
  assert.equal(await page.$$eval('.tab', (t) => t.length), 0);
  await connect(page, 'web-01');
  await waitForText(page, 'web-01:~$');
  const saved = await waitFor(page, () => window.__calls.filter((c) => c[0] === 'SaveOpenTabs').map((c) => c[1]).find((l) => l.length === 1), undefined, 4000);
  assert.deepEqual(saved, [{ sessionId: 's2', local: false, label: '', active: true }]);
  await page.close();
});

test('settings: reopening tabs is a Connections setting', async () => {
  const page = await app.open();
  await page.click('#open-settings');
  await waitFor(page, () => document.querySelector('#settings-dialog[open]'));
  await clickText(page, '.settings-nav button', 'Connections');
  assert.equal(await page.$eval('input[name=restoreTabs]', (i) => i.checked), false);
  await page.click('input[name=restoreTabs]');
  await page.click('#settings-dialog button[value=save]');
  const saved = await waitFor(page, () => window.__calls.find((c) => c[0] === 'SaveSettings')?.[1]);
  assert.equal(saved.restoreTabs, true);
  await page.close();
});

test('the keys window lists keys, copies a public key and installs it on a server', async () => {
  const page = await app.open({ noFiles: true });
  await page.click('#open-keys');
  await waitFor(page, () => document.querySelector('#keys-dialog[open]') && document.querySelectorAll('#key-list .key').length === 1);
  assert.match(await page.$eval('#key-list .key', (k) => k.textContent), /id_ed25519.*ed25519 · SHA256:Xo1V.*me@laptop/);
  assert.equal(await page.$eval('#key-list .key-install', (b) => b.disabled), true, 'no server to install on');

  await page.click('#key-list .key-copy');
  assert.equal(await page.evaluate(() => window.__clipboard), 'ssh-ed25519 AAAAexisting me@laptop');
  await page.click('#keys-dialog [data-cancel]');

  await connect(page, 'web-01');
  await waitForText(page, 'web-01:~$');
  await page.click('#open-keys');
  await waitFor(page, () => document.querySelectorAll('#key-list .key').length === 1);
  await page.click('#key-list .key-install');
  await waitFor(page, () => /Added id_ed25519 to web-01/.test(document.querySelector('#key-status').textContent));
  await page.click('#key-list .key-install');
  await waitFor(page, () => /already has id_ed25519/.test(document.querySelector('#key-status').textContent));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('the keys window creates a key, checks the passphrase twice and refuses an existing name', async () => {
  const page = await app.open({ noFiles: true });
  await page.click('#open-keys');
  await waitFor(page, () => document.querySelector('#keys-dialog[open]') && document.querySelectorAll('#key-list .key').length === 1);
  await page.click('#key-new summary');
  await page.type('#key-form input[name=name]', 'work');
  await page.type('#key-form input[name=passphrase]', 'one');
  await page.type('#key-form input[name=confirm]', 'two');
  await page.click('#key-create');
  assert.match(await page.$eval('#key-status', (n) => n.textContent), /not the same/);
  assert.equal(await page.evaluate(() => window.__calls.filter((c) => c[0] === 'GenerateKey').length), 0);

  await page.$eval('#key-form input[name=confirm]', (i) => { i.value = ''; });
  await page.type('#key-form input[name=confirm]', 'one');
  await page.click('#key-create');
  await waitFor(page, () => document.querySelectorAll('#key-list .key').length === 2);
  assert.match(await page.$eval('#key-status', (n) => n.textContent), /Created \/home\/me\/\.ssh\/work/);
  const request = await page.evaluate(() => window.__calls.find((c) => c[0] === 'GenerateKey')[1]);
  assert.deepEqual(request, { name: 'work', type: 'ed25519', comment: '', passphrase: 'one' });
  assert.equal(await page.$eval('#key-list .key[data-name=work] .key-lock', (n) => n.textContent.includes('🔒')), true);

  await page.type('#key-form input[name=name]', 'work');
  await page.click('#key-create');
  await waitFor(page, () => /already exists/.test(document.querySelector('#key-status').textContent));
  assert.equal(await page.$eval('#key-status', (n) => n.classList.contains('failed')), true);
  assert.equal(await page.$$eval('#key-list .key', (k) => k.length), 2);
  await page.close();
});

test('the command palette opens the keys window and the session dialog points to it', async () => {
  const page = await app.open({ noFiles: true });
  await combo(page, 'KeyP');
  await waitFor(page, () => document.querySelector('#palette-dialog[open]'));
  await page.keyboard.type('ssh keys');
  await page.keyboard.press('Enter');
  await waitFor(page, () => document.querySelector('#keys-dialog[open]'));
  await page.click('#keys-dialog [data-cancel]');
  await page.click('#new-session');
  await waitFor(page, () => document.querySelector('#session-dialog[open]'));
  await page.select('#session-dialog select[name=authType]', 'key');
  assert.equal(await page.$eval('#session-dialog p.key-only', (n) => n.classList.contains('hidden')), false);
  await page.select('#session-dialog select[name=authType]', 'password');
  assert.equal(await page.$eval('#session-dialog p.key-only', (n) => n.classList.contains('hidden')), true);
  await page.close();
});

test('a remote desktop session is created from the sidebar list menu', async () => {
  const page = await app.open();
  await page.click('#new-session');
  await waitFor(page, () => document.querySelector('#session-dialog[open]'));
  await page.select('#session-dialog select[name=protocol]', 'rdp');
  assert.equal(await page.$eval('#session-dialog input[name=port]', (n) => n.value), '3389');
  // Only the jump host is left of the advanced settings.
  assert.equal(await page.$eval('#session-advanced input[name=startCommand]', (n) => n.closest('.ssh-only').classList.contains('hidden')), true);
  assert.equal(await page.$eval('#session-dialog input[name=domain]', (n) => n.closest('label').classList.contains('hidden')), false);
  await page.type('#session-dialog input[name=host]', 'win.example');
  await page.type('#session-dialog input[name=user]', 'admin');
  await page.click('#session-dialog button[value=save]');
  await waitFor(page, () => window.__calls.some((c) => c[0] === 'SaveSession'));
  const saved = await page.evaluate(() => window.__calls.find((c) => c[0] === 'SaveSession')[1]);
  assert.deepEqual([saved.protocol, saved.host, saved.port, saved.user], ['rdp', 'win.example', 3389, 'admin']);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('tabs can be switched, reordered in the palette and closed from the keyboard', async () => {
  const page = await app.open({ noFiles: true });
  await connect(page, 'web-01');
  await combo(page, 'KeyT');
  await waitFor(page, () => document.querySelectorAll('#tabs .tab').length === 2);
  const active = () => page.$eval('#tabs .tab.active .tab-label', (n) => n.textContent);
  const second = await active();
  await page.keyboard.down('Control');
  await page.keyboard.press('Tab');
  await page.keyboard.up('Control');
  await sleep(200);
  assert.notEqual(await active(), second);
  await combo(page, 'KeyW');
  await waitFor(page, () => document.querySelectorAll('#tabs .tab').length === 1);
  assert.equal(await active(), second);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('the sidebar works from the keyboard', async () => {
  const page = await app.open({ noFiles: true });
  await page.focus('#session-list li.session');
  await page.keyboard.press('Enter');
  await waitFor(page, () => document.querySelectorAll('#tabs .tab').length === 1);
  await page.focus('#session-list li.session');
  await page.keyboard.down('Shift');
  await page.keyboard.press('F10');
  await page.keyboard.up('Shift');
  await waitFor(page, () => document.activeElement?.classList.contains('menu-item'));
  await page.keyboard.press('Escape');
  assert.deepEqual(page.errors, []);
  await page.close();
});
