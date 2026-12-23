package main

import (
	"os"
	"reflect"
	"testing"
)

func TestOpenTabsRoundTrip(t *testing.T) {
	a, _ := newTestApp(t)
	if got := a.LoadOpenTabs(); len(got) != 0 {
		t.Fatalf("tabs before any save = %+v", got)
	}
	in := []OpenTab{
		{SessionID: "s1", Label: "db (prod)"},
		{Local: true, SessionID: "ignored"},
		{SessionID: "", Local: false}, // a quick-connect tab: nothing to reconnect from
		{SessionID: "s2", Active: true},
	}
	if err := a.SaveOpenTabs(in); err != nil {
		t.Fatal(err)
	}
	want := []OpenTab{{SessionID: "s1", Label: "db (prod)"}, {Local: true}, {SessionID: "s2", Active: true}}
	if got := a.LoadOpenTabs(); !reflect.DeepEqual(got, want) {
		t.Errorf("tabs = %+v, want %+v", got, want)
	}

	// Saving none empties the list.
	if err := a.SaveOpenTabs(nil); err != nil {
		t.Fatal(err)
	}
	if got := a.LoadOpenTabs(); len(got) != 0 {
		t.Errorf("tabs after saving none = %+v", got)
	}
}

func TestOpenTabsLimitAndBadFile(t *testing.T) {
	a, _ := newTestApp(t)
	many := make([]OpenTab, 80)
	for i := range many {
		many[i] = OpenTab{SessionID: "s"}
	}
	if err := a.SaveOpenTabs(many); err != nil {
		t.Fatal(err)
	}
	if got := a.LoadOpenTabs(); len(got) != maxOpenTabs {
		t.Errorf("kept %d tabs, want %d", len(got), maxOpenTabs)
	}

	for _, bad := range []string{"not json", "null", `{"a":1}`} {
		if err := os.WriteFile(a.openTabsPath(), []byte(bad), 0o600); err != nil {
			t.Fatal(err)
		}
		if got := a.LoadOpenTabs(); got == nil || len(got) != 0 {
			t.Errorf("%q gave %+v", bad, got)
		}
	}
}
