package main

import (
	"path/filepath"
	"testing"
)

func TestSnippets(t *testing.T) {
	a := NewApp()
	a.snippets = &snippetStore{path: filepath.Join(t.TempDir(), "snippets.json")}

	if list, err := a.ListSnippets(); err != nil || len(list) != 0 {
		t.Fatalf("empty store: %v, %v", list, err)
	}
	if _, err := a.SaveSnippet(Snippet{Name: "blank", Command: " \n "}); err == nil {
		t.Error("saved a blank command")
	}

	disk, err := a.SaveSnippet(Snippet{Command: "df -h\r\n", Run: true})
	if err != nil {
		t.Fatal(err)
	}
	if disk.ID == "" || disk.Name != "df -h" || disk.Command != "df -h" {
		t.Errorf("new snippet = %+v", disk)
	}
	if _, err := a.SaveSnippet(Snippet{Name: "Apt upgrade", Command: "sudo apt update\nsudo apt upgrade"}); err != nil {
		t.Fatal(err)
	}

	disk.Name = "Disk usage"
	if _, err := a.SaveSnippet(disk); err != nil {
		t.Fatal(err)
	}
	list, _ := a.ListSnippets()
	if len(list) != 2 || list[0].Name != "Apt upgrade" || list[1].Name != "Disk usage" || !list[1].Run {
		t.Fatalf("after edit = %+v", list)
	}

	if err := a.DeleteSnippet(disk.ID); err != nil {
		t.Fatal(err)
	}
	if list, _ := a.ListSnippets(); len(list) != 1 || list[0].Name != "Apt upgrade" {
		t.Errorf("after delete = %+v", list)
	}
}
