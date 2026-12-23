import '@xterm/xterm/css/xterm.css';
import './style.css';
import { activate } from './tabs.js';
import { restoreTabs } from './connect.js';
import { loadSettings } from './settings.js';
import { refreshSessions, importSessions } from './sessions.js';
import { checkForUpdate } from './update.js';
// Modules that only set up event listeners.
import './split.js';
import './broadcast.js';
import './dragdrop.js';
import './snippets.js';
import './tunnels.js';
import './keys.js';
import './palette.js';

activate(null);
loadSettings()
    .then(refreshSessions)
    .then(() => importSessions({ startup: true }))
    .then(restoreTabs)
    .then(() => checkForUpdate());
