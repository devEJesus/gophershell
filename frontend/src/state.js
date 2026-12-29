// State shared between modules. Both are mutated in place, never reassigned,
// so every module sees the same objects.

export const settings = {
    theme: 'gopher-dark',
    cursorStyle: 'block',
    cursorBlink: true,
    renderer: 'dom',
    hardwareAcceleration: true,
    fontFamily: 'monospace',
    fontSize: 14,
    scrollback: 3000,
    filesOnConnect: true,
    copyOnSelect: false,
    followTerminal: false,
    tabStats: false,
    fileOpen: 'download',
    editorCommand: 'vim',
    localEditor: '',
    ctrlVPaste: false,
    confirmMultilinePaste: true,
    checkUpdates: true,
    restoreTabs: false,
    autoReconnect: true,
    logSessions: false,
    logFolder: '',
    highlight: true,
    highlightPresets: ['errors', 'warnings', 'success', 'levels', 'timestamps'],
    highlightRules: [],
    minContrast: 1,
};

// Every open tab, in no particular order.
export const tabs = new Set();
// Tabs that are not terminals (remote desktops): { header, pane }.
export const views = new Set();
