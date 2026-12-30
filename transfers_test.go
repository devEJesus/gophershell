package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// waitTransfer waits for the final "transfer:update" of a transfer and returns it.
func waitTransfer(t *testing.T, events <-chan event, id string) Transfer {
	t.Helper()
	e := waitEvent(t, events, func(e event) bool {
		if e.name != "transfer:update" {
			return false
		}
		tr := e.data[0].(Transfer)
		return tr.ID == id && tr.State != "running"
	})
	return e.data[0].(Transfer)
}

func connectTestSftp(t *testing.T) (*App, chan event, string) {
	t.Helper()
	srv := startTestServer(t, false)
	a, events := newTestApp(t)
	trustHost(t, a, srv, srv.signer.PublicKey())
	id, err := a.Connect(srv.session(), testPassword)
	if err != nil {
		t.Fatal(err)
	}
	return a, events, id
}

func writeFile(t *testing.T, p string, data []byte) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, data, 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestUploadDownloadFolder(t *testing.T) {
	a, events, id := connectTestSftp(t)

	// Local tree: project/{a.txt, sub/b.bin (200 KB)} plus a loose file.
	local := t.TempDir()
	big := bytes.Repeat([]byte("0123456789"), 20_000)
	writeFile(t, filepath.Join(local, "project", "a.txt"), []byte("hello"))
	writeFile(t, filepath.Join(local, "project", "sub", "b.bin"), big)
	writeFile(t, filepath.Join(local, "loose.txt"), []byte("loose"))

	if err := a.SftpMkdir(id, "/up"); err != nil {
		t.Fatal(err)
	}
	tid, err := a.UploadPaths(id, "/up", []string{filepath.Join(local, "project"), filepath.Join(local, "loose.txt")})
	if err != nil {
		t.Fatal(err)
	}
	tr := waitTransfer(t, events, tid)
	wantTotal := int64(len("hello") + len(big) + len("loose"))
	if tr.State != "done" || tr.Total != wantTotal || tr.Done != wantTotal || tr.Files != 3 {
		t.Fatalf("upload = %+v, want done with %d bytes in 3 files", tr, wantTotal)
	}
	entries, err := a.SftpList(id, "/up/project/sub")
	if err != nil || len(entries) != 1 || entries[0].Size != int64(len(big)) {
		t.Fatalf("remote sub = %+v err=%v", entries, err)
	}

	// Download the folder back into a fresh local folder.
	client, err := a.sftpClient(id)
	if err != nil {
		t.Fatal(err)
	}
	dest := t.TempDir()
	tr2 := &transfer{emit: func(Transfer) {}}
	if err := downloadTree(context.Background(), client, "/up/project", dest, true, tr2); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(filepath.Join(dest, "project", "sub", "b.bin"))
	if err != nil || !bytes.Equal(got, big) {
		t.Fatalf("downloaded b.bin: %d bytes, err=%v", len(got), err)
	}
	if tr2.info.Done != int64(len("hello")+len(big)) {
		t.Errorf("download progress = %d", tr2.info.Done)
	}

	// Single file download.
	single := filepath.Join(dest, "copy.txt")
	if err := downloadTree(context.Background(), client, "/up/loose.txt", single, false, &transfer{emit: func(Transfer) {}}); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(single); string(b) != "loose" {
		t.Errorf("single download = %q", b)
	}

	// Recursive delete.
	if err := a.SftpRemove(id, "/up/project", true); err != nil {
		t.Fatal(err)
	}
	entries, err = a.SftpList(id, "/up")
	if err != nil || len(entries) != 1 || entries[0].Name != "loose.txt" {
		t.Fatalf("after delete /up = %+v err=%v", entries, err)
	}
}

func TestCancelledUploadLeavesNoPartialFile(t *testing.T) {
	a, _, id := connectTestSftp(t)
	client, err := a.sftpClient(id)
	if err != nil {
		t.Fatal(err)
	}
	local := filepath.Join(t.TempDir(), "big.bin")
	writeFile(t, local, bytes.Repeat([]byte("x"), 1<<20))

	ctx, cancel := context.WithCancel(context.Background())
	tr := &transfer{emit: func(Transfer) {}}
	added := int64(0)
	err = uploadOne(ctx, client, local, "/big.bin", func(n int64) {
		added += n
		if added > 64<<10 {
			cancel() // cancel part-way through
		}
		tr.add(n)
	})
	if err == nil || !strings.Contains(err.Error(), "context canceled") {
		t.Fatalf("err = %v, want context canceled", err)
	}
	if _, err := client.Stat("/big.bin"); err == nil {
		t.Error("partial upload was left on the server")
	}
}

func TestSafeJoin(t *testing.T) {
	root := filepath.Join(t.TempDir(), "dl")
	for _, rel := range []string{"", "a", "a/b.txt"} {
		if _, err := safeJoin(root, rel); err != nil {
			t.Errorf("safeJoin(%q) = %v", rel, err)
		}
	}
	for _, rel := range []string{"../escape", "a/../../escape"} {
		if _, err := safeJoin(root, rel); err == nil {
			t.Errorf("safeJoin(%q) allowed a path outside root", rel)
		}
	}
}

func TestUploadChunk(t *testing.T) {
	a, _, id := connectTestSftp(t)
	enc := base64.StdEncoding.EncodeToString
	if err := a.SftpMkdirAll(id, "/drop/sub"); err != nil {
		t.Fatal(err)
	}
	p := "/drop/sub/f.txt"
	if err := a.UploadChunk(id, p, 0, enc([]byte("hello "))); err != nil {
		t.Fatal(err)
	}
	if err := a.UploadChunk(id, p, 6, enc([]byte("world"))); err != nil {
		t.Fatal(err)
	}
	// Offset 0 again truncates: a re-upload must not keep old bytes.
	client, _ := a.sftpClient(id)
	f, err := client.Open(p)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(f)
	f.Close()
	if string(b) != "hello world" {
		t.Fatalf("content = %q", b)
	}
	if err := a.UploadChunk(id, p, 0, enc([]byte("hi"))); err != nil {
		t.Fatal(err)
	}
	f, _ = client.Open(p)
	b, _ = io.ReadAll(f)
	f.Close()
	if string(b) != "hi" {
		t.Fatalf("after truncate = %q", b)
	}
}

func TestSftpRename(t *testing.T) {
	a, _, id := connectTestSftp(t)
	if err := a.SftpMkdirAll(id, "/r"); err != nil {
		t.Fatal(err)
	}
	if err := a.UploadChunk(id, "/r/old.txt", 0, base64.StdEncoding.EncodeToString([]byte("x"))); err != nil {
		t.Fatal(err)
	}
	if err := a.SftpRename(id, "/r/old.txt", "/r/new.txt"); err != nil {
		t.Fatal(err)
	}
	entries, err := a.SftpList(id, "/r")
	if err != nil || len(entries) != 1 || entries[0].Name != "new.txt" {
		t.Fatalf("after rename: %+v, %v", entries, err)
	}
}

func TestCancelledUploadKeepsTheOldFile(t *testing.T) {
	a, _, id := connectTestSftp(t)
	client, err := a.sftpClient(id)
	if err != nil {
		t.Fatal(err)
	}
	local := filepath.Join(t.TempDir(), "new.bin")
	writeFile(t, local, []byte("old content"))
	if err := uploadOne(context.Background(), client, local, "/keep.bin", func(int64) {}); err != nil {
		t.Fatal(err)
	}
	writeFile(t, local, bytes.Repeat([]byte("x"), 1<<20))
	ctx, cancel := context.WithCancel(context.Background())
	added := int64(0)
	err = uploadOne(ctx, client, local, "/keep.bin", func(n int64) {
		if added += n; added > 64<<10 {
			cancel()
		}
	})
	if err == nil {
		t.Fatal("the upload was not cancelled")
	}
	f, err := client.Open("/keep.bin")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if b, _ := io.ReadAll(f); string(b) != "old content" {
		t.Fatalf("the old file became %d bytes", len(b))
	}
	if entries, _ := a.SftpList(id, "/"); len(entries) != 1 {
		t.Fatalf("temporary files left: %+v", entries)
	}
}
