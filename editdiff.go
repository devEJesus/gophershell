package main

import (
	"bytes"
	"errors"
	"io"
	"os"
	"strconv"
	"strings"
	"unicode/utf8"
)

// DiffLine is one line of a diff. Op is " " (same), "-" (only on the server),
// "+" (only in the local copy) or "…" (unchanged lines left out, Text says how many).
type DiffLine struct {
	Op   string `json:"op"`
	Text string `json:"text"`
}

const (
	maxDiffSize  = 1 << 20   // bytes read from each side
	maxDiffCells = 1_000_000 // 4 MB of table
	diffContext  = 3
)

var errNotText = errors.New("the file is not text")

// EditDiff compares the server's current copy of an edited file with the local
// copy, for the conflict dialog. "-" lines are the server's, "+" lines are yours.
func (a *App) EditDiff(id string) ([]DiffLine, error) {
	e := a.edit(id)
	if e == nil {
		return nil, errors.New("this file is no longer being edited")
	}
	client, err := a.sftpClient(e.info.ConnID)
	if err != nil {
		return nil, err
	}
	rf, err := client.Open(e.info.Path)
	if err != nil {
		return nil, err
	}
	defer rf.Close()
	remote, err := io.ReadAll(io.LimitReader(rf, maxDiffSize+1))
	if err != nil {
		return nil, err
	}
	lf, err := os.Open(e.local)
	if err != nil {
		return nil, err
	}
	defer lf.Close()
	local, err := io.ReadAll(io.LimitReader(lf, maxDiffSize+1))
	if err != nil {
		return nil, err
	}
	if len(remote) > maxDiffSize || len(local) > maxDiffSize {
		return nil, errors.New("the file is too big to compare")
	}
	if !utf8.Valid(remote) || !utf8.Valid(local) || bytes.IndexByte(remote, 0) >= 0 || bytes.IndexByte(local, 0) >= 0 {
		return nil, errNotText
	}
	defer trimMemory()
	return diffText(string(remote), string(local))
}

// diffText returns the changed lines of two texts with a few lines of context.
func diffText(oldText, newText string) ([]DiffLine, error) {
	a, b := splitLines(oldText), splitLines(newText)
	all, err := diffLines(a, b)
	if err != nil {
		return nil, err
	}
	return foldContext(all, diffContext), nil
}

func splitLines(s string) []string {
	if s == "" {
		return nil
	}
	return strings.Split(strings.TrimSuffix(strings.ReplaceAll(s, "\r\n", "\n"), "\n"), "\n")
}

// diffLines is a line diff: common start and end are cut off, and the middle is
// compared with a longest-common-subsequence table.
func diffLines(a, b []string) ([]DiffLine, error) {
	start := 0
	for start < len(a) && start < len(b) && a[start] == b[start] {
		start++
	}
	endA, endB := len(a), len(b)
	for endA > start && endB > start && a[endA-1] == b[endB-1] {
		endA--
		endB--
	}
	ma, mb := a[start:endA], b[start:endB]
	if (len(ma)+1)*(len(mb)+1) > maxDiffCells {
		return nil, errors.New("the files differ too much to show")
	}
	// lcs[i][j] = length of the common subsequence of ma[i:] and mb[j:].
	w := len(mb) + 1
	lcs := make([]int32, (len(ma)+1)*w)
	for i := len(ma) - 1; i >= 0; i-- {
		for j := len(mb) - 1; j >= 0; j-- {
			if ma[i] == mb[j] {
				lcs[i*w+j] = lcs[(i+1)*w+j+1] + 1
			} else {
				lcs[i*w+j] = max(lcs[(i+1)*w+j], lcs[i*w+j+1])
			}
		}
	}
	out := make([]DiffLine, 0, len(a)+len(b)-start)
	for _, l := range a[:start] {
		out = append(out, DiffLine{" ", l})
	}
	i, j := 0, 0
	for i < len(ma) || j < len(mb) {
		switch {
		case i < len(ma) && j < len(mb) && ma[i] == mb[j]:
			out = append(out, DiffLine{" ", ma[i]})
			i++
			j++
		case i < len(ma) && (j == len(mb) || lcs[(i+1)*w+j] >= lcs[i*w+j+1]):
			out = append(out, DiffLine{"-", ma[i]})
			i++
		default:
			out = append(out, DiffLine{"+", mb[j]})
			j++
		}
	}
	for _, l := range a[endA:] {
		out = append(out, DiffLine{" ", l})
	}
	return out, nil
}

// foldContext keeps unchanged lines only within n lines of a change and
// replaces each longer run with one "…" line.
func foldContext(lines []DiffLine, n int) []DiffLine {
	keep := make([]bool, len(lines))
	for i, l := range lines {
		if l.Op == " " {
			continue
		}
		for k := max(0, i-n); k <= min(len(lines)-1, i+n); k++ {
			keep[k] = true
		}
	}
	var out []DiffLine
	skipped := 0
	flush := func() {
		if skipped > 0 {
			out = append(out, DiffLine{"…", plural(skipped, "unchanged line")})
			skipped = 0
		}
	}
	for i, l := range lines {
		if keep[i] {
			flush()
			out = append(out, l)
		} else {
			skipped++
		}
	}
	flush()
	return out
}

func plural(n int, word string) string {
	if n == 1 {
		return "1 " + word
	}
	return strconv.Itoa(n) + " " + word + "s"
}
