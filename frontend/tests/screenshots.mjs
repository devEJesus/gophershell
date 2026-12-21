// Regenerates the README screenshots in docs/screenshots from the mock backend:
//   npm run build && npm run screenshots
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { start, sleep, clickText, combo, connect, waitFor, waitForText } from './harness.mjs';

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'screenshots');
const shot = (page, name) => page.screenshot({ path: path.join(out, `${name}.png`) });
const run = async (page, cmd) => { await page.keyboard.type(cmd); await page.keyboard.press('Enter'); await sleep(250); };
const app = await start();

{ // Sessions, terminal, files panel and the update popup.
  const page = await app.open({ update: { available: true, latest: 'v0.9.1', url: 'https://example.com', canInstall: true } });
  await connect(page, 'web-01');
  await waitForText(page, 'web-01:~$');
  await run(page, 'ls -la');
  await run(page, 'git log --oneline -3');
  for (const dir of ['app', 'releases', 'logs']) {
    await clickText(page, '.sftp-list .tree-name', dir);
    await sleep(300);
  }
  await shot(page, 'main');
  await page.close();
}
{ // Split view, then the snippets palette over it.
  const page = await app.open({ noFiles: true });
  await connect(page, 'web-01');
  await waitForText(page, 'web-01:~$');
  await run(page, 'uptime');
  await combo(page, 'KeyE');
  await waitFor(page, () => document.querySelectorAll('.pane:not(.hidden)').length === 2);
  await sleep(300);
  await run(page, 'df -h /');
  await shot(page, 'split');
  await combo(page, 'KeyS');
  await sleep(300);
  await page.click('#snippet-all');
  await page.focus('#snippet-search');
  await page.keyboard.type('disk');
  await sleep(200);
  await shot(page, 'snippets');
  await page.close();
}
{ // The command palette over two tabs.
  const page = await app.open({ noFiles: true });
  await connect(page, 'web-01');
  await waitForText(page, 'web-01:~$');
  await connect(page, 'homelab');
  await waitForText(page, 'homelab');
  await combo(page, 'KeyP');
  await sleep(300);
  await page.keyboard.type('web');
  await sleep(200);
  await shot(page, 'palette');
  await page.close();
}
{ // Session with a colour, a jump host, port forwards and agent forwarding.
  const page = await app.open();
  await clickText(page, '#session-list li.session', 'db-primary', { button: 'right' });
  await clickText(page, '.menu button, .menu li, .menu div', 'Edit');
  await sleep(400);
  await shot(page, 'session');
  await page.close();
}
{ // Settings: themes, and the known hosts list.
  const page = await app.open();
  await connect(page, 'web-01');
  await waitForText(page, 'web-01:~$');
  await page.click('#open-settings');
  await sleep(400);
  await shot(page, 'settings');
  await clickText(page, '.settings-nav button', 'Known hosts');
  await sleep(400);
  await shot(page, 'known-hosts');
  await page.close();
}
{ // Second factor during login.
  const page = await app.open({ noFiles: true });
  await connect(page, 'vpn-gateway');
  await waitFor(page, () => document.querySelector('#prompt-dialog[open]'));
  await page.keyboard.type('pw');
  await page.keyboard.press('Enter');
  await waitFor(page, () => document.querySelector('#auth-dialog[open]'));
  await page.keyboard.type('12');
  await sleep(200);
  await shot(page, 'two-factor');
  await page.close();
}
{ // Import dialog, as offered on first start.
  const cand = (source, name, host, user, authType, extra = {}) => ({ source, session: { name, host, port: 22, user, authType, folder: '', ...extra }, exists: false, duplicate: false, note: '' });
  const page = await app.open({ importScan: {
    sources: [
      { name: 'OpenSSH', path: '/home/me/.ssh/config', found: true, count: 3, error: '' },
      { name: 'MobaXterm', path: '/home/me/MobaXterm/MobaXterm.ini', found: true, count: 2, error: '' },
    ],
    candidates: [
      cand('OpenSSH', 'gitlab-runner', 'runner.acme.example', 'ci', 'key', { keyPath: '~/.ssh/ci_ed25519' }),
      cand('OpenSSH', 'db-replica', '10.0.2.16', 'deploy', 'agent', { jumpHost: 'deploy@bastion.acme.example:22' }),
      { ...cand('OpenSSH', 'web-01', 'web-01.acme.example', 'deploy', 'agent'), exists: true },
      cand('MobaXterm', 'router', '192.168.1.1', 'admin', 'password', { folder: 'Home network' }),
      cand('MobaXterm', 'nas', '192.168.1.30', 'admin', 'key', { keyPath: 'C:\\keys\\nas.ppk', folder: 'Home network' }),
    ],
  } });
  await sleep(500);
  await shot(page, 'import');
  await page.close();
}
{ // Find in scrollback.
  const page = await app.open({ noFiles: true });
  await connect(page, 'web-01');
  await waitForText(page, 'web-01:~$');
  await run(page, 'ls -la');
  await run(page, 'git log --oneline -3');
  await combo(page, 'KeyF');
  await sleep(200);
  await page.keyboard.type('deploy');
  await sleep(300);
  await shot(page, 'search');
  await page.close();
}
{ // The performance page.
  const page = await app.open({ noFiles: true, wiggle: true });
  await connect(page, 'web-01');
  await waitForText(page, 'web-01:~$');
  await page.click('.tab button[title^="Performance"]');
  await sleep(40000);
  await shot(page, 'performance');
  await page.close();
}
await app.stop();
console.log(`screenshots written to ${out}`);
