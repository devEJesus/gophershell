package main

import "testing"

func TestParseQuickTarget(t *testing.T) {
	cases := []struct {
		in         string
		user, host string
		port       int
	}{
		{"dev@example.com", "dev", "example.com", 22},
		{"dev@example.com:2222", "dev", "example.com", 2222},
		{"example.com", "me", "example.com", 22},
		{"10.0.0.5:22022", "me", "10.0.0.5", 22022},
		{"root@[fe80::1]:2200", "root", "fe80::1", 2200},
		{"root@fe80::1", "root", "fe80::1", 22},
		{"a@b@host", "a@b", "host", 22},
	}
	for _, c := range cases {
		s, err := parseQuickTarget(c.in, "me")
		if err != nil {
			t.Errorf("%s: %v", c.in, err)
			continue
		}
		if s.User != c.user || s.Host != c.host || s.Port != c.port || s.AuthType != "auto" {
			t.Errorf("%s = %+v", c.in, s)
		}
	}
	for _, bad := range []string{"dev@host:0", "dev@host:x", "@host", "dev@"} {
		if _, err := parseQuickTarget(bad, ""); err == nil {
			t.Errorf("%s: want error", bad)
		}
	}
}
