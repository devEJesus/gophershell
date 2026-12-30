// A fake Wails backend with sample servers, injected before the app loads.
// UI tests and the README screenshots run the real frontend against it in a
// headless browser. window.__mock (set before this runs) changes its answers:
//   noFiles: don't open the files panel on connect
//   update: what CheckUpdate returns
//   importScan: what ScanImports returns (shows the import dialog at startup)
//   logSessions: turn session logs on
//   tabStats: show server load in tabs
//   wiggle: make the ServerStats numbers move, for screenshots
//   restoreTabs, openTabs: turn "reopen tabs" on, and what LoadOpenTabs returns
// window.__drop(id) ends a connection as if the network broke.
// window.__calls records backend calls that tests check.
(() => {
  const opts = window.__mock ?? {};
  const calls = (window.__calls = []);
  const listeners = new Map();
  const emit = (name, ...data) => { for (const cb of listeners.get(name) ?? []) cb(...data); };
  const b64 = (text) => btoa(unescape(encodeURIComponent(text)));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  window.__emit = emit;
  window.__drop = (id) => emit(`term:closed:${id}`, 'lost');

  window.runtime = new Proxy({
    EventsOnMultiple(name, cb) { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(cb); return () => {}; },
    EventsOff(...names) { for (const n of names) listeners.delete(n); },
    EventsEmit(name, ...data) { emit(name, ...data); },
    ClipboardGetText: async () => window.__clipboard ?? '',
    ClipboardSetText: async (t) => { window.__clipboard = t; return true; },
    CanResolveFilePaths: () => false,
  }, { get: (t, k) => t[k] ?? (() => {}) });

  const base = { port: 22, forwards: [], jumpHost: '' };
  const sessions = [
    { ...base, id: 's1', name: 'homelab', host: '192.168.1.20', user: 'pi', authType: 'auto', folder: '' },
    { ...base, id: 's2', name: 'web-01', tags: ['prod'], host: 'web-01.acme.example', user: 'deploy', authType: 'agent', folder: 'Acme / Production', color: 'red' },
    { ...base, id: 's3', name: 'web-02', tags: ['prod'], host: 'web-02.acme.example', user: 'deploy', authType: 'agent', folder: 'Acme / Production', color: 'red' },
    { ...base, id: 's4', name: 'db-primary', tags: ['prod'], host: '10.0.2.15', user: 'deploy', authType: 'agent', folder: 'Acme / Production',
      jumpHost: 'deploy@bastion.acme.example:22', color: 'red', forwardAgent: true,
      forwards: [{ type: 'local', listenPort: 5432, host: 'localhost', port: 5432 }, { type: 'remote', listenPort: 9000, host: 'localhost', port: 3000 }] },
    { ...base, id: 's5', name: 'staging', host: 'staging.acme.example', user: 'deploy', authType: 'agent', folder: 'Acme / Staging', color: 'yellow' },
    { ...base, id: 's6', name: 'build-box', host: 'build.home.example', port: 2222, user: 'me', authType: 'key', keyPath: '~/.ssh/id_ed25519', folder: 'Personal' },
    { ...base, id: 's7', name: 'vpn-gateway', host: 'vpn.acme.example', user: 'admin', authType: 'password', folder: 'Acme / Production' },
    { ...base, id: 's8', name: 'rebuilt', host: 'rebuilt.acme.example', user: 'deploy', authType: 'agent', folder: 'Personal' },
  ];
  const snippets = [
    { id: 'n1', name: 'Disk usage', command: 'df -h /', run: true },
    { id: 'n2', name: 'Restart nginx', command: 'sudo systemctl restart nginx', run: true },
    { id: 'n3', name: 'Follow app log', command: 'tail -f ~/app/logs/app.log', run: false },
    { id: 'n4', name: 'Who is logged in', command: 'w', run: true },
    { id: 'n5', name: 'Deploy a branch', command: 'git checkout {{?branch:main}} # on {{host}} as {{user}}', run: true },
  ];
  const settings = {
    theme: 'gopher-dark', cursorStyle: 'block', cursorBlink: false, renderer: 'dom', hardwareAcceleration: true,
    fontFamily: '"JetBrains Mono", "DejaVu Sans Mono", monospace', fontSize: 14, scrollback: 3000,
    filesOnConnect: !opts.noFiles, copyOnSelect: false, followTerminal: false, tabStats: Boolean(opts.tabStats), fileOpen: 'download', editorCommand: 'vim',
    ctrlVPaste: false, confirmMultilinePaste: true, checkUpdates: true,
    restoreTabs: Boolean(opts.restoreTabs), autoReconnect: true, logSessions: Boolean(opts.logSessions), logFolder: '',
    highlight: true, highlightPresets: ['errors', 'warnings', 'success', 'levels', 'timestamps'], highlightRules: [], minContrast: 1,
  };
  const knownHosts = [
    { hosts: '(hashed)', keyType: 'ssh-ed25519', fingerprint: 'SHA256:q3bX0m8nLqv2F1pM0x7c2YzR2V9eWb1n4Jt8kQe3h5s', file: '/home/me/.ssh/known_hosts', line: 1, removable: false },
    { hosts: 'web-01.acme.example', keyType: 'ssh-ed25519', fingerprint: 'SHA256:Xo1Vb8r2fQnK3m9TzL0p4sW7eYc6uJ5hG2dA8kN1qRw', file: '/home/me/.config/gophershell/known_hosts', line: 1, removable: true },
    { hosts: '[build.home.example]:2222', keyType: 'ecdsa-sha2-nistp256', fingerprint: 'SHA256:7fHc2Lk9pQ1wZ8xV3bN6mT0rY4uE5sD2aG9jK1lP0oI', file: '/home/me/.config/gophershell/known_hosts', line: 2, removable: true },
  ];

  const keys = [{ path: '/home/me/.ssh/id_ed25519', name: 'id_ed25519', type: 'ed25519', fingerprint: 'SHA256:Xo1Vb8r2fQnK3m9TzL0p4sW7eYc6uJ5hG2dA8kN1qRw', comment: 'me@laptop', encrypted: false, publicKey: 'ssh-ed25519 AAAAexisting me@laptop' }];
  const installed = new Set();
  const conns = new Map();
  // Port forwards of open connections; port 22 is "in use".
  const tunnels = [];
  let nextTunnel = 1;
  const addTunnel = (connName, f, running = true) => {
    const t = { id: `t${nextTunnel++}`, connection: connName, type: f.type, listenPort: f.listenPort, host: f.host, port: f.port, running, error: '' };
    tunnels.push(t);
    return t;
  };
  const jumpSecrets = new Map();
  let trustedRebuilt = false;
  let next = 1;
  const G = '\x1b[1;32m', B = '\x1b[1;34m', D = '\x1b[0m';
  const prompt = (c) => `${G}${c.s.user}@${c.s.name}${D}:${B}~${D}$ `;
  const disk = { 'web-01': ['40G', '9.4G', '29G', '25%'], 'web-02': ['40G', '17G', '21G', '45%'], 'db-primary': ['200G', '121G', '69G', '64%'] };
  const commands = {
    'ls -la': () => `total 32\r\ndrwxr-xr-x 6 deploy deploy 4096 Dec 10 14:02 ${B}.${D}\r\n-rw-r--r-- 1 deploy deploy  807 Dec  1 09:12 .profile\r\ndrwxr-xr-x 3 deploy deploy 4096 Dec 10 13:40 ${B}app${D}\r\ndrwxr-xr-x 2 deploy deploy 4096 Dec  9 18:21 ${B}backups${D}\r\n-rwxr-xr-x 1 deploy deploy 2318 Dec  8 11:05 ${G}deploy.sh${D}\r\ndrwxr-xr-x 2 deploy deploy 4096 Dec  9 18:21 ${B}logs${D}\r\n`,
    'df -h /': (c) => { const d = disk[c.s.name] ?? ['32G', '11G', '20G', '35%']; return `Filesystem      Size  Used Avail Use% Mounted on\r\n/dev/sda1        ${d[0].padEnd(4)}  ${d[1].padEnd(4)}  ${d[2].padEnd(4)} ${d[3].padStart(3)} /\r\n`; },
    'tail app.log': () => '2026-12-16 09:41:07 INFO listening on :8080\r\n2026-12-16 09:41:10 ERROR connection refused\r\nall fine here\r\n',
    'uptime': () => ' 14:32:07 up 41 days,  3:12,  1 user,  load average: 0.08, 0.11, 0.09\r\n',
    'git log --oneline -3': () => `\x1b[33m4f2a1c9${D} Cache product images\r\n\x1b[33m91be03d${D} Fix checkout total rounding\r\n\x1b[33m0c7d5e2${D} Upgrade to Go 1.27\r\n`,
  };
  const banner = () => 'Welcome to Ubuntu 24.04.1 LTS (GNU/Linux 6.8.0-49-generic x86_64)\r\n\r\n  System load:  0.08               Processes:             131\r\n  Usage of /:   23.4% of 77.35GB   Users logged in:       0\r\n  Memory usage: 18%                IPv4 address for eth0: 203.0.113.10\r\n\r\nLast login: Thu Dec 10 09:41:22 2026 from 198.51.100.7\r\n';
  const out = (id, text) => emit(`term:data:${id}`, b64(text));
  const files = {
    '/home/deploy': [['app', 0, true], ['backups', 0, true], ['logs', 0, true], ['huge', 0, true], ['.profile', 807], ['deploy.sh', 2318]],
    '/home/deploy/app': [['releases', 0, true], ['shared', 0, true], ['current', 0, true], ['.env', 512], ['config.yml', 1843]],
    '/home/deploy/app/releases': [['2026-12-09', 0, true], ['2026-12-10', 0, true]],
    '/home/deploy/huge': Array.from({ length: 30000 }, (_, i) => [`file-${String(i).padStart(5, '0')}.dat`, 1024 + i]),
    '/home/deploy/logs': [['access.log', 48234112], ['app.log', 1288421], ['error.log', 20480]],
  };

  // The second factor of vpn-gateway, asked like a keyboard-interactive server does.
  const askCode = (s) => new Promise((resolve, reject) => {
    window.__answerAuth = (id, answers, ok) => (ok && answers[0] === '123456' ? resolve() : reject('login cancelled'));
    emit('auth:prompt', { id: 'a1', host: `${s.user}@${s.host}:${s.port}`, user: s.user, instruction: 'Enter the code from your authenticator app.', questions: ['Verification code: '], echos: [false] });
  });

  const App = {
    ListSessions: async () => sessions.map((s) => ({ ...s })),
    ListFolders: async () => ['Acme / Production', 'Acme / Staging', 'Personal'],
    GetSettings: async () => ({ ...settings }),
    DefaultSettings: async () => ({ ...settings }),
    SaveSettings: async (s) => { calls.push(['SaveSettings', s]); return Object.assign(settings, s); },
    StartLog: async (id, name) => { calls.push(['StartLog', id, name]); return `/home/me/.config/gophershell/logs/${name}_2026-12-11_14-32-07.log`; },
    SessionSecret: async (id) => { calls.push(['SessionSecret', id]); return ''; },
    TouchSession: async (id) => { calls.push(['TouchSession', id]); },
    SaveSession: async (s) => { calls.push(['SaveSession', s]); return s; },
    ScanImports: async () => opts.importScan ?? { candidates: [], sources: [] },
    Version: async () => 'v0.8.0',
    Platform: async () => 'linux',
    ConfigFolder: async () => '/home/me/.config/gophershell',
    CheckUpdate: async () => opts.update ?? { available: false },
    ListSnippets: async () => snippets.map((s) => ({ ...s })),
    EditRemoteFile: async (connId, path) => {
      calls.push(['EditRemoteFile', connId, path]);
      return { id: 'e1', connId, path, name: path.split('/').pop(), state: 'open', error: '', saved: 0 };
    },
    PickUpload: async () => [],
    FinishUpload: async () => {},
    SftpChmod: async (...a) => { calls.push(['SftpChmod', ...a]); },
    RDPError: async () => ({ message: '', changed: '' }),
    UploadPaths: async (connId, dir, paths) => { calls.push(['UploadPaths', connId, dir, paths]); return 't0'; },
    CopyToServer: async (from, path, isDir, to, dir) => { calls.push(['CopyToServer', from, path, isDir, to, dir]); return 't1'; },
    AckOutput: async (id, n) => { calls.push(['AckOutput', id, n]); },
    RunCommand: async (connId, command) => {
      calls.push(['RunCommand', connId, command]);
      return { stdout: `ran ${command}\n`, stderr: '', exit: 0, error: '', truncated: false, millis: 120 };
    },
    ServerStats: async (connId) => {
      calls.push(['ServerStats', connId]);
      const n = calls.length;
      const w = opts.wiggle ? (Math.sin(n * 0.7) + Math.sin(n * 0.23) * 0.6) : 0;
      return {
        supported: true, os: 'Linux', host: 'web-01', cores: 4, uptime: 93784, load: [0.52, 0.4, 0.31],
        cpu: 25 + w * 12, memTotal: 8 * 2 ** 30, memUsed: (opts.wiggle ? 3.4 + w * 0.2 : 2) * 2 ** 30, swapTotal: opts.wiggle ? 2 * 2 ** 30 : 0, swapUsed: opts.wiggle ? 2 ** 28 : 0,
        netRx: 2048 + (opts.wiggle ? (w + 1.6) * 90000 : 0), netTx: 1024 + (opts.wiggle ? (w + 1.6) * 30000 : 0),
        disks: [
          { mount: '/', device: '/dev/sda1', total: 100 * 2 ** 30, used: 40 * 2 ** 30, percent: 40 },
          ...(opts.wiggle ? [{ mount: '/var/lib/postgresql', device: '/dev/sdb1', total: 500 * 2 ** 30, used: 436 * 2 ** 30, percent: 87.2 }] : []),
        ],
        procs: [{ pid: 1234, name: 'postgres', cpu: 12.5, mem: 3.1 }, ...(opts.wiggle ? [{ pid: 2210, name: 'node', cpu: 8.2, mem: 6.4 }, { pid: 988, name: 'nginx', cpu: 1.4, mem: 0.6 }] : [])], time: Date.now(),
      };
    },
    LocalHome: async () => '/home/me',
    LocalList: async (dir) => (dir === '/home/me' ? [
      { name: 'Documents', size: 0, mode: 'drwxr-xr-x', modTime: 0, isDir: true },
      { name: 'notes.txt', size: 120, mode: '-rw-r--r--', modTime: 0, isDir: false },
    ] : []),
    LocalMkdir: async () => {},
    DownloadInto: async (connId, path, isDir, dir) => { calls.push(['DownloadInto', connId, path, isDir, dir]); return 't1'; },
    EditDiff: async () => [{ op: ' ', text: 'set -e' }, { op: '-', text: 'port=8080' }, { op: '+', text: 'port=9090' }, { op: '…', text: '4 unchanged lines' }],
    ResolveEdit: async (id, overwrite) => { calls.push(['ResolveEdit', id, overwrite]); },
    StopEdit: async (id) => { calls.push(['StopEdit', id]); },
    // Real installed fonts on this machine and on CI, plus a proportional one and one that does not exist.
    ListFonts: async () => ['DejaVu Sans', 'DejaVu Sans Mono', 'Liberation Mono', 'Not A Real Font Mono'],
    ListKnownHosts: async () => knownHosts.map((h) => ({ ...h })),
    RemoveKnownHost: async (line, fp) => { calls.push(['RemoveKnownHost', line, fp]); knownHosts.splice(knownHosts.findIndex((h) => h.removable && h.line === line), 1); },
    TrustChangedHostKey: async (host) => { calls.push(['TrustChangedHostKey', host]); trustedRebuilt = true; },
    SetJumpSecret: async (hop, secret) => { calls.push(['SetJumpSecret', hop, secret]); jumpSecrets.set(hop, secret); },
    AnswerAuthPrompt: async (id, answers, ok) => { calls.push(['AnswerAuthPrompt', id, answers, ok]); window.__answerAuth?.(id, answers, ok); },
    TakeNotices: async (id) => conns.get(id)?.notices ?? [],
    Connect: async (s, secret) => {
      calls.push(['Connect', s.name, secret]);
      await sleep(150);
      if (s.jumpHost && !jumpSecrets.has(s.jumpHost)) throw `jump host password required: ${s.jumpHost}`;
      if (s.name === 'rebuilt' && !trustedRebuilt) throw `HOST KEY CHANGED for ${s.host}:22 (was SHA256:oldOldOldOldOldOldOldOldOldOldOldOldOldOldOl, now SHA256:newNewNewNewNewNewNewNewNewNewNewNewNewNewNe). Possible man-in-the-middle attack; connection refused`;
      if (s.authType === 'password' && !secret) throw 'password required';
      if (s.name === 'vpn-gateway') await askCode(s);
      const id = `c${next++}`;
      const notices = (s.forwards ?? []).map((f) => (f.type === 'local'
        ? `Forwarding localhost:${f.listenPort} to ${f.host}:${f.port} through the server`
        : f.type === 'remote'
          ? `Forwarding port ${f.listenPort} on the server to ${f.host}:${f.port} on this computer`
          : `Started a SOCKS proxy on localhost:${f.listenPort} through the server`));
      conns.set(id, { s, line: '', notices });
      for (const f of s.forwards ?? []) addTunnel(s.name, f);
      return id;
    },
    ListKeys: async () => keys.map((k) => ({ ...k })),
    GenerateKey: async (req) => {
      calls.push(['GenerateKey', req]);
      const name = req.name || `id_${req.type}`;
      if (keys.some((k) => k.name === name)) throw `/home/me/.ssh/${name} already exists; pick another name (an existing key is never overwritten)`;
      const key = { path: `/home/me/.ssh/${name}`, name, type: req.type, fingerprint: 'SHA256:newKeyNewKeyNewKeyNewKeyNewKeyNewKeyNewKey00', comment: req.comment || 'me@laptop', encrypted: Boolean(req.passphrase), publicKey: `ssh-${req.type} AAAAnew ${req.comment || 'me@laptop'}` };
      keys.push(key);
      return key;
    },
    InstallKey: async (connId, path) => {
      calls.push(['InstallKey', connId, path]);
      if (installed.has(`${connId}${path}`)) return 'present';
      installed.add(`${connId}${path}`);
      return 'added';
    },
    LoadOpenTabs: async () => opts.openTabs ?? [],
    SaveOpenTabs: async (list) => { calls.push(['SaveOpenTabs', list]); },
    ListConnections: async () => {
      const seen = new Set();
      return [...conns].filter(([, c]) => c.s.host && !seen.has(c.s.name) && seen.add(c.s.name)).map(([id, c]) => ({ id, name: c.s.name }));
    },
    ListTunnels: async () => tunnels.map((t) => ({ ...t })),
    AddTunnel: async (connId, f) => {
      calls.push(['AddTunnel', connId, f]);
      if (f.listenPort === 22) throw `could not forward localhost:22 to ${f.host}:${f.port} through the server: listen tcp 127.0.0.1:22: bind: address already in use`;
      return addTunnel(conns.get(connId).s.name, f);
    },
    StopTunnel: async (id) => { calls.push(['StopTunnel', id]); tunnels.find((t) => t.id === id).running = false; },
    StartTunnel: async (id) => { calls.push(['StartTunnel', id]); tunnels.find((t) => t.id === id).running = true; },
    RemoveTunnel: async (id) => { calls.push(['RemoveTunnel', id]); tunnels.splice(tunnels.findIndex((t) => t.id === id), 1); },
    Duplicate: async (id) => { const nid = `c${next++}`; conns.set(nid, { s: conns.get(id).s, line: '', dup: true }); return nid; },
    StartShell: async (id) => { const c = conns.get(id); setTimeout(() => out(id, (c.dup ? '' : banner()) + prompt(c)), 60); },
    StartLocalShell: async (id) => { conns.set(id, { s: { user: 'me', name: 'laptop' }, line: '' }); setTimeout(() => out(id, prompt(conns.get(id))), 60); },
    // A tiny shell: echoes typing and answers the commands above.
    Write: async (id, data) => {
      const c = conns.get(id);
      calls.push(['Write', id, data]);
      for (const ch of data) {
        if (ch === '\r') {
          const cmd = c.line.trim();
          c.line = '';
          const run = commands[cmd];
          out(id, '\r\n' + (run ? run(c) : cmd ? `${cmd.split(' ')[0]}: done\r\n` : '') + prompt(c));
        } else if (ch === '\x7f') {
          if (c.line) { c.line = c.line.slice(0, -1); out(id, '\b \b'); }
        } else if (ch >= ' ') {
          c.line += ch;
          out(id, ch);
        }
      }
    },
    SftpHome: async () => '/home/deploy',
    SftpList: async (id, dir) => (files[dir] ?? []).map(([name, size, isDir]) => ({ name, size, isDir: Boolean(isDir), mode: isDir ? 'drwxr-xr-x' : '-rw-r--r--', modTime: 1765400000 })),
  };
  window.go = { main: { App: new Proxy(App, { get: (t, k) => t[k] ?? (async () => null) }) } };
})();
