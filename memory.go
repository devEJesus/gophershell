package main

import (
	"fmt"
	"net/http"
	_ "net/http/pprof" // served only with GOPHERSHELL_DEBUG=1, on 127.0.0.1
	"os"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"sync"
	"time"
)

// softMemoryLimit makes the Go runtime collect harder when the heap nears it. It is
// a target, not a cap: the program is never stopped for going over.
const softMemoryLimit = 192 << 20

// tuneMemory trades a little CPU for a smaller heap: a GC cycle starts when the heap
// has grown by half instead of doubled.
func tuneMemory() {
	debug.SetGCPercent(50)
	debug.SetMemoryLimit(softMemoryLimit)
}

var trimTimer struct {
	sync.Mutex
	t *time.Timer
}

// trimMemory hands free heap back to the OS a moment after a burst of work
// (a transfer, a diff, collected command output). Repeated calls restart the wait.
func trimMemory() {
	trimTimer.Lock()
	defer trimTimer.Unlock()
	if trimTimer.t != nil {
		trimTimer.t.Stop()
	}
	trimTimer.t = time.AfterFunc(3*time.Second, debug.FreeOSMemory)
}

// startMemoryDebug runs when GOPHERSELL_DEBUG=1: pprof on 127.0.0.1:6060 (heap at
// /debug/pprof/heap) and a memstats.csv in the config folder, one line every 10 s,
// to measure what the app uses over time.
func startMemoryDebug(dir string) {
	if os.Getenv("GOPHERSELL_DEBUG") != "1" {
		return
	}
	go func() { _ = http.ListenAndServe("127.0.0.1:6060", nil) }()
	f, err := os.OpenFile(filepath.Join(dir, "memstats.csv"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	go func() {
		defer f.Close()
		if st, err := f.Stat(); err == nil && st.Size() == 0 {
			fmt.Fprintln(f, "time,heap_alloc,heap_inuse,heap_sys,stack_inuse,num_gc,goroutines")
		}
		for range time.Tick(10 * time.Second) {
			var m runtime.MemStats
			runtime.ReadMemStats(&m)
			fmt.Fprintf(f, "%s,%d,%d,%d,%d,%d,%d\n", time.Now().Format(time.RFC3339), m.HeapAlloc, m.HeapInuse, m.HeapSys, m.StackInuse, m.NumGC, runtime.NumGoroutine())
		}
	}()
}
