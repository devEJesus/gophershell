package main

import "testing"

func TestNewerVersion(t *testing.T) {
	cases := []struct {
		a, b string
		want bool
	}{
		{"v0.3.2", "v0.3.1", true},
		{"v0.4.0", "v0.3.9", true},
		{"v1.0.0", "v0.10.0", true},
		{"v0.10.0", "v0.9.0", true},
		{"v0.3.1", "v0.3.1", false},
		{"v0.3.0", "v0.3.1", false},
		{"v0.4.0-rc1", "v0.3.1", false},
		{"v0.4.0", "dev", false},
		{"", "v0.3.1", false},
	}
	for _, c := range cases {
		if got := newerVersion(c.a, c.b); got != c.want {
			t.Errorf("newerVersion(%q, %q) = %v, want %v", c.a, c.b, got, c.want)
		}
	}
}
