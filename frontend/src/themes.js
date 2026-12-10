// Themes set both the app colours (CSS variables) and the terminal's colours.
// `term` follows xterm.js ITheme; ANSI colours left out use xterm's defaults.
// Palettes of Dracula, Nord, Gruvbox, Solarized, Catppuccin and Tokyo Night
// follow their published (MIT-licensed) colour definitions.

export const THEMES = {
    'gopher-dark': {
        name: 'Gophershell Dark',
        dark: true,
        ui: { bg: '#1e1f22', bg2: '#26272b', bg3: '#2f3136', border: '#3a3c42', text: '#d8dae0', muted: '#8b8f98', accent: '#4f8cff', danger: '#e5534b', ok: '#3fb950', warn: '#d29922' },
        term: { background: '#1e1f22', foreground: '#d8dae0', cursor: '#d8dae0', selectionBackground: '#4f8cff55' },
    },
    'gopher-light': {
        name: 'Gophershell Light',
        dark: false,
        ui: { bg: '#ffffff', bg2: '#f3f4f6', bg3: '#e6e8ec', border: '#d0d4dc', text: '#1f2328', muted: '#656d76', accent: '#2f6feb', danger: '#cf222e', ok: '#1a7f37', warn: '#9a6700' },
        term: {
            background: '#ffffff', foreground: '#24292f', cursor: '#24292f', selectionBackground: '#2f6feb33',
            black: '#24292f', red: '#cf222e', green: '#116329', yellow: '#7d4e00', blue: '#0969da', magenta: '#8250df', cyan: '#1b7c83', white: '#6e7781',
            brightBlack: '#57606a', brightRed: '#a40e26', brightGreen: '#1a7f37', brightYellow: '#633c01', brightBlue: '#218bff', brightMagenta: '#a475f9', brightCyan: '#3192aa', brightWhite: '#8c959f',
        },
    },
    dracula: {
        name: 'Dracula',
        dark: true,
        ui: { bg: '#282a36', bg2: '#21222c', bg3: '#343746', border: '#44475a', text: '#f8f8f2', muted: '#8b93b8', accent: '#bd93f9', danger: '#ff5555', ok: '#50fa7b', warn: '#ffb86c' },
        term: {
            background: '#282a36', foreground: '#f8f8f2', cursor: '#f8f8f2', selectionBackground: '#44475a',
            black: '#21222c', red: '#ff5555', green: '#50fa7b', yellow: '#f1fa8c', blue: '#bd93f9', magenta: '#ff79c6', cyan: '#8be9fd', white: '#f8f8f2',
            brightBlack: '#6272a4', brightRed: '#ff6e6e', brightGreen: '#69ff94', brightYellow: '#ffffa5', brightBlue: '#d6acff', brightMagenta: '#ff92df', brightCyan: '#a4ffff', brightWhite: '#ffffff',
        },
    },
    nord: {
        name: 'Nord',
        dark: true,
        ui: { bg: '#2e3440', bg2: '#3b4252', bg3: '#434c5e', border: '#4c566a', text: '#e5e9f0', muted: '#9aa3b5', accent: '#88c0d0', danger: '#bf616a', ok: '#a3be8c', warn: '#ebcb8b' },
        term: {
            background: '#2e3440', foreground: '#d8dee9', cursor: '#d8dee9', selectionBackground: '#4c566a',
            black: '#3b4252', red: '#bf616a', green: '#a3be8c', yellow: '#ebcb8b', blue: '#81a1c1', magenta: '#b48ead', cyan: '#88c0d0', white: '#e5e9f0',
            brightBlack: '#4c566a', brightRed: '#bf616a', brightGreen: '#a3be8c', brightYellow: '#ebcb8b', brightBlue: '#81a1c1', brightMagenta: '#b48ead', brightCyan: '#8fbcbb', brightWhite: '#eceff4',
        },
    },
    gruvbox: {
        name: 'Gruvbox Dark',
        dark: true,
        ui: { bg: '#282828', bg2: '#32302f', bg3: '#3c3836', border: '#504945', text: '#ebdbb2', muted: '#a89984', accent: '#83a598', danger: '#fb4934', ok: '#b8bb26', warn: '#fabd2f' },
        term: {
            background: '#282828', foreground: '#ebdbb2', cursor: '#ebdbb2', selectionBackground: '#504945',
            black: '#282828', red: '#cc241d', green: '#98971a', yellow: '#d79921', blue: '#458588', magenta: '#b16286', cyan: '#689d6a', white: '#a89984',
            brightBlack: '#928374', brightRed: '#fb4934', brightGreen: '#b8bb26', brightYellow: '#fabd2f', brightBlue: '#83a598', brightMagenta: '#d3869b', brightCyan: '#8ec07c', brightWhite: '#ebdbb2',
        },
    },
    'solarized-dark': {
        name: 'Solarized Dark',
        dark: true,
        ui: { bg: '#002b36', bg2: '#073642', bg3: '#0b4453', border: '#1c5361', text: '#93a1a1', muted: '#6c8389', accent: '#268bd2', danger: '#dc322f', ok: '#859900', warn: '#b58900' },
        term: {
            background: '#002b36', foreground: '#839496', cursor: '#93a1a1', selectionBackground: '#073642',
            black: '#073642', red: '#dc322f', green: '#859900', yellow: '#b58900', blue: '#268bd2', magenta: '#d33682', cyan: '#2aa198', white: '#eee8d5',
            brightBlack: '#002b36', brightRed: '#cb4b16', brightGreen: '#586e75', brightYellow: '#657b83', brightBlue: '#839496', brightMagenta: '#6c71c4', brightCyan: '#93a1a1', brightWhite: '#fdf6e3',
        },
    },
    'catppuccin-mocha': {
        name: 'Catppuccin Mocha',
        dark: true,
        ui: { bg: '#1e1e2e', bg2: '#181825', bg3: '#313244', border: '#45475a', text: '#cdd6f4', muted: '#a6adc8', accent: '#cba6f7', danger: '#f38ba8', ok: '#a6e3a1', warn: '#f9e2af' },
        term: {
            background: '#1e1e2e', foreground: '#cdd6f4', cursor: '#f5e0dc', selectionBackground: '#585b7088',
            black: '#45475a', red: '#f38ba8', green: '#a6e3a1', yellow: '#f9e2af', blue: '#89b4fa', magenta: '#f5c2e7', cyan: '#94e2d5', white: '#bac2de',
            brightBlack: '#585b70', brightRed: '#f38ba8', brightGreen: '#a6e3a1', brightYellow: '#f9e2af', brightBlue: '#89b4fa', brightMagenta: '#f5c2e7', brightCyan: '#94e2d5', brightWhite: '#a6adc8',
        },
    },
    'tokyo-night': {
        name: 'Tokyo Night',
        dark: true,
        ui: { bg: '#1a1b26', bg2: '#16161e', bg3: '#292e42', border: '#3b4261', text: '#c0caf5', muted: '#7f87ad', accent: '#7aa2f7', danger: '#f7768e', ok: '#9ece6a', warn: '#e0af68' },
        term: {
            background: '#1a1b26', foreground: '#c0caf5', cursor: '#c0caf5', selectionBackground: '#33467c',
            black: '#15161e', red: '#f7768e', green: '#9ece6a', yellow: '#e0af68', blue: '#7aa2f7', magenta: '#bb9af7', cyan: '#7dcfff', white: '#a9b1d6',
            brightBlack: '#414868', brightRed: '#f7768e', brightGreen: '#9ece6a', brightYellow: '#e0af68', brightBlue: '#7aa2f7', brightMagenta: '#bb9af7', brightCyan: '#7dcfff', brightWhite: '#c0caf5',
        },
    },
};

export const DEFAULT_THEME = 'gopher-dark';

const systemDark = window.matchMedia('(prefers-color-scheme: dark)');

// resolveTheme turns a theme setting ("system" or an ID) into a theme object.
export function resolveTheme(id) {
    if (id === 'system') return THEMES[systemDark.matches ? 'gopher-dark' : 'gopher-light'];
    return THEMES[id] ?? THEMES[DEFAULT_THEME];
}

// applyUiTheme sets the app's CSS variables and the native control colours.
export function applyUiTheme(theme) {
    const root = document.documentElement.style;
    for (const [key, value] of Object.entries(theme.ui)) {
        root.setProperty(`--${key.replace(/\d/, '-$&')}`, value);
    }
    root.setProperty('color-scheme', theme.dark ? 'dark' : 'light');
}

// onSystemThemeChange calls fn when the OS switches between light and dark.
export function onSystemThemeChange(fn) {
    systemDark.addEventListener('change', fn);
}
