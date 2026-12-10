package main

import (
	"bytes"
	"encoding/base64"
	goruntime "runtime"
	"testing"
)

func TestLocalShellRoundTrip(t *testing.T) {
	if goruntime.GOOS != "windows" {
		t.Setenv("SHELL", "/bin/sh")
	}
	a, events := newTestApp(t)
	id := "local-test"
	if err := a.StartLocalShell(id, 80, 24); err != nil {
		t.Fatal(err)
	}
	if err := a.StartLocalShell(id, 80, 24); err == nil {
		t.Error("duplicate ID accepted")
	}
	if err := a.Resize(id, 100, 30); err != nil {
		t.Fatal(err)
	}
	if err := a.Write(id, "echo gopher-$((6*7))\r"); err != nil {
		t.Fatal(err)
	}

	want := []byte("gopher-42")
	if goruntime.GOOS == "windows" {
		// PowerShell has no $((...)); it prints the literal text, which is enough here.
		want = []byte("gopher-")
	}
	var output []byte
	waitEvent(t, events, func(e event) bool {
		if e.name != "term:data:"+id {
			return false
		}
		chunk, _ := base64.StdEncoding.DecodeString(e.data[0].(string))
		output = append(output, chunk...)
		return bytes.Contains(output, want)
	})

	if err := a.Write(id, "exit\r"); err != nil {
		t.Fatal(err)
	}
	waitEvent(t, events, func(e event) bool { return e.name == "term:closed:"+id })
	if a.getLocal(id) != nil {
		t.Error("local shell still registered after exit")
	}
}
