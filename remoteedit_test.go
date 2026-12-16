package main

import (
	"io"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"
)

// editSetup connects to a test server, writes a remote file and opens it for
// editing with a fake editor that records the file it was given.
func editSetup(t *testing.T, content string) (*App, chan event, string, RemoteEdit, string) {
	t.Helper()
	interval := editPollInterval
	editPollInterval = 20 * time.Millisecond
	t.Cleanup(func() { editPollInterval = interval })
	opened := make(chan string, 4)
	open := openEditor
	openEditor = func(file, command string) error { opened <- file; return nil }
	t.Cleanup(func() { openEditor = open })

	srv := startTestServer(t, false)
	a, events := newTestApp(t)
	a.settings = &settingsStore{path: filepath.Join(t.TempDir(), "settings.json")}
	trustHost(t, a, srv, srv.signer.PublicKey())
	id, err := a.Connect(srv.session(), testPassword)
	if err != nil {
		t.Fatal(err)
	}
	writeRemote(t, a, id, "/notes.txt", content)
	e, err := a.EditRemoteFile(id, "/notes.txt")
	if err != nil {
		t.Fatal(err)
	}
	local := <-opened
	return a, events, id, e, local
}

func writeRemote(t *testing.T, a *App, id, p, content string) {
	t.Helper()
	client, err := a.sftpClient(id)
	if err != nil {
		t.Fatal(err)
	}
	f, err := client.Create(p)
	if err != nil {
		t.Fatal(err)
	}
	f.Write([]byte(content))
	f.Close()
}

func readRemote(t *testing.T, a *App, id, p string) string {
	t.Helper()
	client, err := a.sftpClient(id)
	if err != nil {
		t.Fatal(err)
	}
	f, err := client.Open(p)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	data, _ := io.ReadAll(f)
	return string(data)
}

func waitEditState(t *testing.T, events <-chan event, state string) RemoteEdit {
	t.Helper()
	e := waitEvent(t, events, func(e event) bool {
		return e.name == "edit:update" && e.data[0].(RemoteEdit).State == state
	})
	return e.data[0].(RemoteEdit)
}

// saveLocal writes the local copy with a new modification time, as an editor would.
func saveLocal(t *testing.T, local, content string, at time.Time) {
	t.Helper()
	if err := os.WriteFile(local, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	os.Chtimes(local, at, at)
}

func TestEditRemoteFileUploadsSaves(t *testing.T) {
	a, events, id, e, local := editSetup(t, "first line\nsecond line\n")
	if e.Name != "notes.txt" || e.State != "open" {
		t.Errorf("edit = %+v", e)
	}
	if data, _ := os.ReadFile(local); string(data) != "first line\nsecond line\n" {
		t.Fatalf("local copy = %q", data)
	}

	saveLocal(t, local, "short\n", time.Now().Add(time.Minute))
	waitEditState(t, events, "saved")
	if got := readRemote(t, a, id, "/notes.txt"); got != "short\n" {
		t.Errorf("remote = %q, want the saved text", got)
	}

	// Opening it again reuses the same local copy.
	again, err := a.EditRemoteFile(id, "/notes.txt")
	if err != nil || again.ID != e.ID {
		t.Errorf("second open = %+v, %v; want edit %s", again, err, e.ID)
	}

	a.StopEdit(e.ID)
	waitEditState(t, events, "closed")
	if _, err := os.Stat(filepath.Dir(local)); !os.IsNotExist(err) {
		t.Errorf("temporary folder still there: %v", err)
	}
}

func TestEditRemoteFileConflict(t *testing.T) {
	a, events, id, e, local := editSetup(t, "original\n")

	time.Sleep(1100 * time.Millisecond) // remote times have one-second steps
	writeRemote(t, a, id, "/notes.txt", "changed on the server\n")
	saveLocal(t, local, "mine\n", time.Now().Add(time.Minute))
	waitEditState(t, events, "conflict")
	if got := readRemote(t, a, id, "/notes.txt"); got != "changed on the server\n" {
		t.Fatalf("remote overwritten before asking: %q", got)
	}

	diff, err := a.EditDiff(e.ID)
	if err != nil || !reflect.DeepEqual(diff, []DiffLine{{"-", "changed on the server"}, {"+", "mine"}}) {
		t.Errorf("EditDiff = %v, %v", diff, err)
	}

	a.ResolveEdit(e.ID, false)
	waitEditState(t, events, "open")
	time.Sleep(100 * time.Millisecond)
	if got := readRemote(t, a, id, "/notes.txt"); got != "changed on the server\n" {
		t.Fatalf("keeping the server's copy uploaded anyway: %q", got)
	}

	saveLocal(t, local, "mine again\n", time.Now().Add(2*time.Minute))
	waitEditState(t, events, "conflict")
	a.ResolveEdit(e.ID, true)
	waitEditState(t, events, "saved")
	if got := readRemote(t, a, id, "/notes.txt"); got != "mine again\n" {
		t.Errorf("remote = %q after overwrite", got)
	}
}

func TestEditStopsWhenConnectionCloses(t *testing.T) {
	a, events, id, _, local := editSetup(t, "x\n")
	a.Disconnect(id)
	closed := waitEditState(t, events, "closed")
	if closed.Error == "" {
		t.Error("closing gave no reason")
	}
	if _, err := os.Stat(local); !os.IsNotExist(err) {
		t.Errorf("local copy still there: %v", err)
	}
}

func TestOpenInEditorRefusesRunnableDefaults(t *testing.T) {
	for ext := range runsWhenOpened {
		if err := openInEditor("/tmp/x"+ext, ""); err == nil {
			t.Errorf("%s opened with the default app", ext)
		}
	}
}

func TestSplitCommand(t *testing.T) {
	for in, want := range map[string][]string{
		"code":                           {"code"},
		"code --wait  -n":                {"code", "--wait", "-n"},
		`"C:\Program Files\x\ed.exe" -a`: {`C:\Program Files\x\ed.exe`, "-a"},
	} {
		if got := splitCommand(in); !reflect.DeepEqual(got, want) {
			t.Errorf("splitCommand(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestLocalFileName(t *testing.T) {
	for in, want := range map[string]string{"app.conf": "app.conf", `a:b*c?.txt`: "a_b_c_.txt", "dots...": "dots", "": "file"} {
		if got := localFileName(in); got != want {
			t.Errorf("localFileName(%q) = %q, want %q", in, got, want)
		}
	}
}
