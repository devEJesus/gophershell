package main

import (
	"reflect"
	"testing"
)

func TestDiffText(t *testing.T) {
	old := "a\nb\nc\nd\ne\nf\ng\nh\ni\nj\n"
	cur := "a\nb\nc\nd\nE\nf\ng\nh\ni\nj\nk\n"
	got, err := diffText(old, cur)
	if err != nil {
		t.Fatal(err)
	}
	want := []DiffLine{
		{"…", "1 unchanged line"}, {" ", "b"}, {" ", "c"}, {" ", "d"},
		{"-", "e"}, {"+", "E"},
		{" ", "f"}, {" ", "g"}, {" ", "h"}, {" ", "i"}, {" ", "j"}, {"+", "k"},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("diff = %v\nwant %v", got, want)
	}
}

func TestDiffTextEmptySides(t *testing.T) {
	got, _ := diffText("", "x\ny\n")
	if !reflect.DeepEqual(got, []DiffLine{{"+", "x"}, {"+", "y"}}) {
		t.Fatalf("diff = %v", got)
	}
	got, _ = diffText("x\r\n", "")
	if !reflect.DeepEqual(got, []DiffLine{{"-", "x"}}) {
		t.Fatalf("diff = %v", got)
	}
}
