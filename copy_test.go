package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"strings"
	"testing"
)

func TestCopyToServer(t *testing.T) {
	a, events, src := connectTestSftp(t)
	other := startTestServer(t, false)
	a.knownHostsPath += "-other"
	trustHost(t, a, other, other.signer.PublicKey())
	dst, err := a.Connect(other.session(), testPassword)
	if err != nil {
		t.Fatal(err)
	}

	put := func(id, p string, data []byte) {
		t.Helper()
		if err := a.UploadChunk(id, p, 0, base64.StdEncoding.EncodeToString(data)); err != nil {
			t.Fatal(err)
		}
	}
	big := bytes.Repeat([]byte("0123456789"), 30_000)
	for _, d := range []string{"/app", "/app/sub"} {
		if err := a.SftpMkdir(src, d); err != nil {
			t.Fatal(err)
		}
	}
	put(src, "/app/a.txt", []byte("new"))
	put(src, "/app/sub/big.bin", big)
	for _, d := range []string{"/in", "/in/app"} {
		if err := a.SftpMkdir(dst, d); err != nil {
			t.Fatal(err)
		}
	}
	put(dst, "/in/app/a.txt", []byte("old content"))

	id, err := a.CopyToServer(src, "/app", true, dst, "/in")
	if err != nil {
		t.Fatal(err)
	}
	tr := waitTransfer(t, events, id)
	if tr.State != "done" || tr.Files != 2 || tr.Done != int64(len(big)+3) {
		t.Fatalf("transfer = %+v", tr)
	}
	if got := readRemote(t, a, dst, "/in/app/a.txt"); got != "new" {
		t.Errorf("a.txt = %q", got)
	}
	if readRemote(t, a, dst, "/in/app/sub/big.bin") != string(big) {
		t.Error("big.bin differs")
	}
	list, err := a.SftpList(dst, "/in/app")
	if err != nil || len(list) != 2 {
		t.Errorf("left over files: %+v %v", list, err)
	}

	// Onto itself: the file keeps its content.
	id, err = a.CopyToServer(src, "/app/a.txt", false, src, "/app")
	if err != nil {
		t.Fatal(err)
	}
	if tr := waitTransfer(t, events, id); tr.State != "done" {
		t.Fatalf("transfer = %+v", tr)
	}
	if got := readRemote(t, a, src, "/app/a.txt"); got != "new" {
		t.Errorf("after copying onto itself: %q", got)
	}

	if _, err := a.CopyToServer(src, "/app/a.txt", false, dst, "/missing"); err == nil {
		t.Error("copy into a missing folder succeeded")
	}
}

func TestCancelledCopyKeepsExistingFile(t *testing.T) {
	a, _, id := connectTestSftp(t)
	client, err := a.sftpClient(id)
	if err != nil {
		t.Fatal(err)
	}
	for p, text := range map[string]string{"/from": "new", "/to": "old"} {
		if err := a.UploadChunk(id, p, 0, base64.StdEncoding.EncodeToString([]byte(text))); err != nil {
			t.Fatal(err)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := copyOne(ctx, client, client, "/from", "/to", 0o600, func(int64) {}); err == nil {
		t.Fatal("cancelled copy succeeded")
	}
	if got := readRemote(t, a, id, "/to"); got != "old" {
		t.Errorf("existing file = %q", got)
	}
	list, err := a.SftpList(id, "/")
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range list {
		if strings.HasSuffix(e.Name, copyPartSuffix) {
			t.Error("left over " + e.Name)
		}
	}
}
