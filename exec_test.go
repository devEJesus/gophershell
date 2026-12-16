package main

import "testing"

func TestRunCommand(t *testing.T) {
	a, _, id := connectTestSftp(t)
	res, err := a.RunCommand(id, "uptime")
	if err != nil || res.Stdout != "ran: uptime" || res.Exit != 0 || res.Error != "" {
		t.Fatalf("RunCommand = %+v, %v", res, err)
	}
	res, err = a.RunCommand(id, "fail")
	if err != nil || res.Exit != 3 || res.Stderr != "boom" {
		t.Fatalf("failing command = %+v, %v", res, err)
	}
	if _, err := a.RunCommand("nope", "x"); err == nil {
		t.Error("unknown connection accepted")
	}
}

func TestLimitedBuffer(t *testing.T) {
	var b limitedBuffer
	chunk := make([]byte, execOutputMax-10)
	b.Write(chunk)
	if n, _ := b.Write(make([]byte, 100)); n != 100 || b.Len() != execOutputMax || !b.dropped {
		t.Fatalf("len %d dropped %v", b.Len(), b.dropped)
	}
}
