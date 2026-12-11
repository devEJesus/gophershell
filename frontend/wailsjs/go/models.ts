export namespace main {
	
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
	export class Session {
	    id: string;
	    name: string;
	    host: string;
	    port: number;
	    user: string;
	    authType: string;
	    keyPath: string;
	    folder: string;
	    savePassword: boolean;
	
	    static createFrom(source: any = {}) {
	        return new Session(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.host = source["host"];
	        this.port = source["port"];
	        this.user = source["user"];
	        this.authType = source["authType"];
	        this.keyPath = source["keyPath"];
	        this.folder = source["folder"];
	        this.savePassword = source["savePassword"];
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
	
	
	export class Settings {
	    theme: string;
	    cursorStyle: string;
	    cursorBlink: boolean;
	    renderer: string;
	    fontFamily: string;
	    fontSize: number;
	    scrollback: number;
	    filesOnConnect: boolean;
	    copyOnSelect: boolean;
	    followTerminal: boolean;
	    fileOpen: string;
	    editorCommand: string;
	    ctrlVPaste: boolean;
	    confirmMultilinePaste: boolean;
	    checkUpdates: boolean;
	
	    static createFrom(source: any = {}) {
	        return new Settings(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.theme = source["theme"];
	        this.cursorStyle = source["cursorStyle"];
	        this.cursorBlink = source["cursorBlink"];
	        this.renderer = source["renderer"];
	        this.fontFamily = source["fontFamily"];
	        this.fontSize = source["fontSize"];
	        this.scrollback = source["scrollback"];
	        this.filesOnConnect = source["filesOnConnect"];
	        this.copyOnSelect = source["copyOnSelect"];
	        this.followTerminal = source["followTerminal"];
	        this.fileOpen = source["fileOpen"];
	        this.editorCommand = source["editorCommand"];
	        this.ctrlVPaste = source["ctrlVPaste"];
	        this.confirmMultilinePaste = source["confirmMultilinePaste"];
	        this.checkUpdates = source["checkUpdates"];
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

