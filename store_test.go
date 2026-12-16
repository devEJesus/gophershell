package main

import (
	"reflect"
	"testing"
)

func TestCleanTags(t *testing.T) {
	got := cleanTags([]string{" #prod ", "Prod", "", "db server", "#"})
	if want := []string{"prod", "db-server"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("cleanTags = %q, want %q", got, want)
	}
}

func TestTouchSessionKeptOnEdit(t *testing.T) {
	a := newFolderApp(t)
	s, err := a.SaveSession(Session{Name: "web", Host: "w", User: "u", Tags: []string{"#a", "b"}, Favorite: true})
	if err != nil {
		t.Fatal(err)
	}
	if err := a.TouchSession(s.ID); err != nil {
		t.Fatal(err)
	}
	// An edit from the frontend carries no LastUsed; it must survive.
	s.LastUsed = 0
	s.Name = "web2"
	if _, err := a.SaveSession(s); err != nil {
		t.Fatal(err)
	}
	list, _ := a.ListSessions()
	if len(list) != 1 || list[0].LastUsed == 0 || !list[0].Favorite || !reflect.DeepEqual(list[0].Tags, []string{"a", "b"}) {
		t.Fatalf("session after edit = %+v", list)
	}
}
