export namespace main {
	
	export class HighlightRule {
	    name: string;
	    pattern: string;
	    color: string;
	    ignoreCase: boolean;
	
	    static createFrom(source: any = {}) {
	        return new HighlightRule(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	        this.pattern = source["pattern"];
	        this.color = source["color"];
	        this.ignoreCase = source["ignoreCase"];
	    }
	}
	export class Settings {
	    theme: string;
	    cursorStyle: string;
	    cursorBlink: boolean;
	    renderer: string;
	    hardwareAcceleration: boolean;
	    fontFamily: string;
	    fontSize: number;
	    scrollback: number;
	    filesOnConnect: boolean;
	    copyOnSelect: boolean;
	    followTerminal: boolean;
	    tabStats: boolean;
	    fileOpen: string;
	    editorCommand: string;
	    localEditor: string;
	    ctrlVPaste: boolean;
	    confirmMultilinePaste: boolean;
	    checkUpdates: boolean;
	    restoreTabs: boolean;
	    autoReconnect: boolean;
	    logSessions: boolean;
	    logFolder: string;
	    highlight: boolean;
	    highlightPresets: string[];
	    highlightRules: HighlightRule[];
	    minContrast: number;
	
	    static createFrom(source: any = {}) {
	        return new Settings(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.theme = source["theme"];
	        this.cursorStyle = source["cursorStyle"];
	        this.cursorBlink = source["cursorBlink"];
	        this.renderer = source["renderer"];
	        this.hardwareAcceleration = source["hardwareAcceleration"];
	        this.fontFamily = source["fontFamily"];
	        this.fontSize = source["fontSize"];
	        this.scrollback = source["scrollback"];
	        this.filesOnConnect = source["filesOnConnect"];
	        this.copyOnSelect = source["copyOnSelect"];
	        this.followTerminal = source["followTerminal"];
	        this.tabStats = source["tabStats"];
	        this.fileOpen = source["fileOpen"];
	        this.editorCommand = source["editorCommand"];
	        this.localEditor = source["localEditor"];
	        this.ctrlVPaste = source["ctrlVPaste"];
	        this.confirmMultilinePaste = source["confirmMultilinePaste"];
	        this.checkUpdates = source["checkUpdates"];
	        this.restoreTabs = source["restoreTabs"];
	        this.autoReconnect = source["autoReconnect"];
	        this.logSessions = source["logSessions"];
	        this.logFolder = source["logFolder"];
	        this.highlight = source["highlight"];
	        this.highlightPresets = source["highlightPresets"];
	        this.highlightRules = this.convertValues(source["highlightRules"], HighlightRule);
	        this.minContrast = source["minContrast"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class Snippet {
	    id: string;
	    name: string;
	    command: string;
	    run: boolean;
	
	    static createFrom(source: any = {}) {
	        return new Snippet(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.command = source["command"];
	        this.run = source["run"];
	    }
	}
	export class Forward {
	    type: string;
	    listenPort: number;
	    host: string;
	    port: number;
	
	    static createFrom(source: any = {}) {
	        return new Forward(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.type = source["type"];
	        this.listenPort = source["listenPort"];
	        this.host = source["host"];
	        this.port = source["port"];
	    }
	}
	export class Session {
	    id: string;
	    protocol?: string;
	    domain?: string;
	    resolution?: string;
	    name: string;
	    host: string;
	    port: number;
	    user: string;
	    authType: string;
	    keyPath: string;
	    folder: string;
	    savePassword: boolean;
	    startCommand?: string;
	    jumpHost: string;
	    proxyCommand: string;
	    forwards: Forward[];
	    forwardAgent: boolean;
	    forwardX11: boolean;
	    color: string;
	    favorite: boolean;
	    tags: string[];
	    lastUsed: number;
	
	    static createFrom(source: any = {}) {
	        return new Session(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.protocol = source["protocol"];
	        this.domain = source["domain"];
	        this.resolution = source["resolution"];
	        this.name = source["name"];
	        this.host = source["host"];
	        this.port = source["port"];
	        this.user = source["user"];
	        this.authType = source["authType"];
	        this.keyPath = source["keyPath"];
	        this.folder = source["folder"];
	        this.savePassword = source["savePassword"];
	        this.startCommand = source["startCommand"];
	        this.jumpHost = source["jumpHost"];
	        this.proxyCommand = source["proxyCommand"];
	        this.forwards = this.convertValues(source["forwards"], Forward);
	        this.forwardAgent = source["forwardAgent"];
	        this.forwardX11 = source["forwardX11"];
	        this.color = source["color"];
	        this.favorite = source["favorite"];
	        this.tags = source["tags"];
	        this.lastUsed = source["lastUsed"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class Backup {
	    format: string;
	    version: number;
	    created: string;
	    app: string;
	    sessions: Session[];
	    folders: string[];
	    snippets: Snippet[];
	    settings?: Settings;
	    knownHosts?: string[];
	    rdpCerts?: Record<string, string>;
	
	    static createFrom(source: any = {}) {
	        return new Backup(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.format = source["format"];
	        this.version = source["version"];
	        this.created = source["created"];
	        this.app = source["app"];
	        this.sessions = this.convertValues(source["sessions"], Session);
	        this.folders = source["folders"];
	        this.snippets = this.convertValues(source["snippets"], Snippet);
	        this.settings = this.convertValues(source["settings"], Settings);
	        this.knownHosts = source["knownHosts"];
	        this.rdpCerts = source["rdpCerts"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class ConnInfo {
	    id: string;
	    name: string;
	
	    static createFrom(source: any = {}) {
	        return new ConnInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	    }
	}
	export class DiffLine {
	    op: string;
	    text: string;
	
	    static createFrom(source: any = {}) {
	        return new DiffLine(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.op = source["op"];
	        this.text = source["text"];
	    }
	}
	export class DiskStat {
	    mount: string;
	    device: string;
	    total: number;
	    used: number;
	    percent: number;
	
	    static createFrom(source: any = {}) {
	        return new DiskStat(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.mount = source["mount"];
	        this.device = source["device"];
	        this.total = source["total"];
	        this.used = source["used"];
	        this.percent = source["percent"];
	    }
	}
	export class ExecResult {
	    stdout: string;
	    stderr: string;
	    exit: number;
	    error: string;
	    truncated: boolean;
	    millis: number;
	
	    static createFrom(source: any = {}) {
	        return new ExecResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.stdout = source["stdout"];
	        this.stderr = source["stderr"];
	        this.exit = source["exit"];
	        this.error = source["error"];
	        this.truncated = source["truncated"];
	        this.millis = source["millis"];
	    }
	}
	export class FileEntry {
	    name: string;
	    size: number;
	    mode: string;
	    modTime: number;
	    isDir: boolean;
	
	    static createFrom(source: any = {}) {
	        return new FileEntry(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	        this.size = source["size"];
	        this.mode = source["mode"];
	        this.modTime = source["modTime"];
	        this.isDir = source["isDir"];
	    }
	}
	
	
	export class ImportCandidate {
	    session: Session;
	    source: string;
	    exists: boolean;
	    duplicate: boolean;
	    note: string;
	
	    static createFrom(source: any = {}) {
	        return new ImportCandidate(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.session = this.convertValues(source["session"], Session);
	        this.source = source["source"];
	        this.exists = source["exists"];
	        this.duplicate = source["duplicate"];
	        this.note = source["note"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class ImportSource {
	    name: string;
	    path: string;
	    found: boolean;
	    count: number;
	    error: string;
	
	    static createFrom(source: any = {}) {
	        return new ImportSource(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	        this.path = source["path"];
	        this.found = source["found"];
	        this.count = source["count"];
	        this.error = source["error"];
	    }
	}
	export class ImportScan {
	    candidates: ImportCandidate[];
	    sources: ImportSource[];
	
	    static createFrom(source: any = {}) {
	        return new ImportScan(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.candidates = this.convertValues(source["candidates"], ImportCandidate);
	        this.sources = this.convertValues(source["sources"], ImportSource);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	export class KeyInfo {
	    path: string;
	    name: string;
	    type: string;
	    fingerprint: string;
	    comment: string;
	    encrypted: boolean;
	    publicKey: string;
	
	    static createFrom(source: any = {}) {
	        return new KeyInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.path = source["path"];
	        this.name = source["name"];
	        this.type = source["type"];
	        this.fingerprint = source["fingerprint"];
	        this.comment = source["comment"];
	        this.encrypted = source["encrypted"];
	        this.publicKey = source["publicKey"];
	    }
	}
	export class KeyRequest {
	    name: string;
	    type: string;
	    comment: string;
	    passphrase: string;
	
	    static createFrom(source: any = {}) {
	        return new KeyRequest(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	        this.type = source["type"];
	        this.comment = source["comment"];
	        this.passphrase = source["passphrase"];
	    }
	}
	export class KnownHost {
	    hosts: string;
	    keyType: string;
	    fingerprint: string;
	    file: string;
	    line: number;
	    removable: boolean;
	
	    static createFrom(source: any = {}) {
	        return new KnownHost(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.hosts = source["hosts"];
	        this.keyType = source["keyType"];
	        this.fingerprint = source["fingerprint"];
	        this.file = source["file"];
	        this.line = source["line"];
	        this.removable = source["removable"];
	    }
	}
	export class OpenTab {
	    sessionId: string;
	    local: boolean;
	    label: string;
	    active: boolean;
	
	    static createFrom(source: any = {}) {
	        return new OpenTab(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.sessionId = source["sessionId"];
	        this.local = source["local"];
	        this.label = source["label"];
	        this.active = source["active"];
	    }
	}
	export class ProcStat {
	    pid: number;
	    name: string;
	    cpu: number;
	    mem: number;
	
	    static createFrom(source: any = {}) {
	        return new ProcStat(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.pid = source["pid"];
	        this.name = source["name"];
	        this.cpu = source["cpu"];
	        this.mem = source["mem"];
	    }
	}
	export class RDPFailure {
	    message: string;
	    changed: string;
	
	    static createFrom(source: any = {}) {
	        return new RDPFailure(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.message = source["message"];
	        this.changed = source["changed"];
	    }
	}
	export class RDPTicket {
	    proxyUrl: string;
	    token: string;
	    destination: string;
	
	    static createFrom(source: any = {}) {
	        return new RDPTicket(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.proxyUrl = source["proxyUrl"];
	        this.token = source["token"];
	        this.destination = source["destination"];
	    }
	}
	export class RemoteEdit {
	    id: string;
	    connId: string;
	    path: string;
	    name: string;
	    state: string;
	    error: string;
	    saved: number;
	
	    static createFrom(source: any = {}) {
	        return new RemoteEdit(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.connId = source["connId"];
	        this.path = source["path"];
	        this.name = source["name"];
	        this.state = source["state"];
	        this.error = source["error"];
	        this.saved = source["saved"];
	    }
	}
	export class RestoreResult {
	    sessions: number;
	    skipped: number;
	    snippets: number;
	    folders: number;
	    hosts: number;
	
	    static createFrom(source: any = {}) {
	        return new RestoreResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.sessions = source["sessions"];
	        this.skipped = source["skipped"];
	        this.snippets = source["snippets"];
	        this.folders = source["folders"];
	        this.hosts = source["hosts"];
	    }
	}
	export class ServerStats {
	    supported: boolean;
	    os: string;
	    host: string;
	    cores: number;
	    uptime: number;
	    load: number[];
	    cpu: number;
	    memTotal: number;
	    memUsed: number;
	    swapTotal: number;
	    swapUsed: number;
	    netRx: number;
	    netTx: number;
	    disks: DiskStat[];
	    procs: ProcStat[];
	    time: number;
	
	    static createFrom(source: any = {}) {
	        return new ServerStats(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.supported = source["supported"];
	        this.os = source["os"];
	        this.host = source["host"];
	        this.cores = source["cores"];
	        this.uptime = source["uptime"];
	        this.load = source["load"];
	        this.cpu = source["cpu"];
	        this.memTotal = source["memTotal"];
	        this.memUsed = source["memUsed"];
	        this.swapTotal = source["swapTotal"];
	        this.swapUsed = source["swapUsed"];
	        this.netRx = source["netRx"];
	        this.netTx = source["netTx"];
	        this.disks = this.convertValues(source["disks"], DiskStat);
	        this.procs = this.convertValues(source["procs"], ProcStat);
	        this.time = source["time"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	
	
	export class TunnelInfo {
	    id: string;
	    connection: string;
	    type: string;
	    listenPort: number;
	    host: string;
	    port: number;
	    running: boolean;
	    error: string;
	
	    static createFrom(source: any = {}) {
	        return new TunnelInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.connection = source["connection"];
	        this.type = source["type"];
	        this.listenPort = source["listenPort"];
	        this.host = source["host"];
	        this.port = source["port"];
	        this.running = source["running"];
	        this.error = source["error"];
	    }
	}
	export class UpdateInfo {
	    available: boolean;
	    latest: string;
	    url: string;
	    canInstall: boolean;
	
	    static createFrom(source: any = {}) {
	        return new UpdateInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.available = source["available"];
	        this.latest = source["latest"];
	        this.url = source["url"];
	        this.canInstall = source["canInstall"];
	    }
	}

}

