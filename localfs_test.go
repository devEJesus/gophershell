package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLocalList(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "b.txt"), []byte("hello"), 0o600)
	os.WriteFile(filepath.Join(dir, "A.txt"), nil, 0o600)
	os.Mkdir(filepath.Join(dir, "sub"), 0o755)
	a := NewApp()
	got, err := a.LocalList(dir)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, e := range got {
		names = append(names, e.Name)
	}
	if want := []string{"sub", "A.txt", "b.txt"}; len(names) != 3 || names[0] != want[0] || names[1] != want[1] || names[2] != want[2] {
		t.Fatalf("names = %v, want %v (folders first, then by name)", names, want)
	}
	if !got[0].IsDir || got[2].Size != 5 {
		t.Fatalf("entries = %+v", got)
	}
	if _, err := a.LocalList(""); err == nil {
		t.Error("empty folder name accepted")
	}
	if err := a.LocalMkdir(filepath.Join(dir, "new")); err != nil {
		t.Fatal(err)
	}
	if fi, err := os.Stat(filepath.Join(dir, "new")); err != nil || !fi.IsDir() {
		t.Errorf("LocalMkdir did not create the folder: %v", err)
	}
}

func TestDownloadInto(t *testing.T) {
	a, events, id := connectTestSftp(t)
	writeRemote(t, a, id, "/one.txt", "remote text")
	dir := t.TempDir()
	tid, err := a.DownloadInto(id, "/one.txt", false, dir)
	if err != nil {
		t.Fatal(err)
	}
	if tr := waitTransfer(t, events, tid); tr.State != "done" {
		t.Fatalf("transfer = %+v", tr)
	}
	if got, _ := os.ReadFile(filepath.Join(dir, "one.txt")); string(got) != "remote text" {
		t.Errorf("downloaded file = %q", got)
	}
	if _, err := a.DownloadInto(id, "/one.txt", false, filepath.Join(dir, "missing")); err == nil {
		t.Error("download into a missing folder accepted")
	}
}
