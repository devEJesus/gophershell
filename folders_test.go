package main

import (
	"path/filepath"
	"reflect"
	"testing"
)

func newFolderApp(t *testing.T) *App {
	t.Helper()
	a := NewApp()
	a.store = &sessionStore{path: filepath.Join(t.TempDir(), "sessions.json")}
	return a
}

func folderOf(t *testing.T, a *App, name string) string {
	t.Helper()
	list, _ := a.ListSessions()
	for _, s := range list {
		if s.Name == name {
			return s.Folder
		}
	}
	t.Fatalf("session %s not found", name)
	return ""
}

func TestFolders(t *testing.T) {
	a := newFolderApp(t)
	for _, s := range []Session{
		{Name: "web", Host: "w", User: "u", Folder: "Acme / Prod"},
		{Name: "db", Host: "d", User: "u", Folder: "Acme / Prod / DB"},
		{Name: "home", Host: "h", User: "u"},
	} {
		if _, err := a.SaveSession(s); err != nil {
			t.Fatal(err)
		}
	}
	if name, err := a.CreateFolder("  Empty /  Sub "); err != nil || name != "Empty / Sub" {
		t.Fatalf("CreateFolder = %q, %v", name, err)
	}
	got, _ := a.ListFolders()
	want := []string{"Acme / Prod", "Acme / Prod / DB", "Empty / Sub"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("folders = %v, want %v", got, want)
	}

	// Renaming moves subfolders and their sessions along.
	if _, err := a.RenameFolder("Acme / Prod", "Acme / Production"); err != nil {
		t.Fatal(err)
	}
	if f := folderOf(t, a, "db"); f != "Acme / Production / DB" {
		t.Errorf("db folder after rename = %q", f)
	}
	if _, err := a.RenameFolder("Acme", "Acme / Inside"); err == nil {
		t.Error("moving a folder into itself was allowed")
	}

	// Deleting keeps the sessions, moving them to the parent folder.
	if err := a.DeleteFolder("Acme / Production"); err != nil {
		t.Fatal(err)
	}
	if f := folderOf(t, a, "web"); f != "Acme" {
		t.Errorf("web folder after delete = %q, want Acme", f)
	}
	if f := folderOf(t, a, "db"); f != "Acme" {
		t.Errorf("db folder after delete = %q, want Acme", f)
	}
	if err := a.DeleteFolder("Empty / Sub"); err != nil {
		t.Fatal(err)
	}
	got, _ = a.ListFolders()
	if !reflect.DeepEqual(got, []string{"Acme"}) {
		t.Errorf("folders after deletes = %v", got)
	}
}

func TestSaveSessionColor(t *testing.T) {
	a := newFolderApp(t)
	for color, want := range map[string]string{"red": "red", "purple": "purple", "": "", "pink": "", "RED": ""} {
		s, err := a.SaveSession(Session{Host: "h", User: "u", Color: color})
		if err != nil {
			t.Fatal(err)
		}
		if s.Color != want {
			t.Errorf("color %q saved as %q, want %q", color, s.Color, want)
		}
	}
}
