package main

import (
	"testing"
	"time"
)

const monitorSample1 = `@@os
Linux
@@host
web-01
@@stat
cpu  1000 0 500 8000 500 0 0 0 0 0
@@cpus
4
@@load
0.52 0.40 0.31 2/300 1234
@@up
93784.12 300000.00
@@mem
MemTotal:        8000000 kB
MemFree:          500000 kB
MemAvailable:    6000000 kB
SwapTotal:       1000000 kB
SwapFree:         750000 kB
@@net
Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo: 99999 10 0 0 0 0 0 0 99999 10 0 0 0 0 0 0
  eth0: 1000 10 0 0 0 0 0 0 2000 10 0 0 0 0 0 0
 veth1: 5000 10 0 0 0 0 0 0 5000 10 0 0 0 0 0 0
@@df
Filesystem     1024-blocks    Used Available Capacity Mounted on
udev               4000000       0   4000000       0% /dev
/dev/sda1        100000000 40000000  60000000      40% /
/dev/sda1        100000000 40000000  60000000      40% /var/lib/bind
/dev/loop3            1000    1000         0     100% /snap/core
nas:/export       2000000   500000   1500000      25% /mnt/my nas
@@ps
  PID COMMAND         %CPU %MEM
 1234 postgres         12.5  3.1
 5678 Web Content       4.0  9.9
`

func TestParseMonitor(t *testing.T) {
	st, sample := parseMonitor(monitorSample1, time.Unix(100, 0))
	if !st.Supported || st.OS != "Linux" || st.Host != "web-01" || st.Cores != 4 {
		t.Fatalf("basics: %+v", st)
	}
	if st.Uptime != 93784 || st.Load[0] != 0.52 || st.Load[2] != 0.31 {
		t.Errorf("uptime/load: %d %v", st.Uptime, st.Load)
	}
	if st.MemTotal != 8000000*1024 || st.MemUsed != 2000000*1024 {
		t.Errorf("memory: %d used %d", st.MemTotal, st.MemUsed)
	}
	if st.SwapTotal != 1000000*1024 || st.SwapUsed != 250000*1024 {
		t.Errorf("swap: %d used %d", st.SwapTotal, st.SwapUsed)
	}
	if st.CPU != -1 || st.NetRx != -1 {
		t.Errorf("rates before a second reading: cpu %v rx %v", st.CPU, st.NetRx)
	}
	if sample.cpuTotal != 10000 || sample.cpuIdle != 8500 {
		t.Errorf("cpu counters: %d %d", sample.cpuTotal, sample.cpuIdle)
	}
	if sample.netRx != 1000 || sample.netTx != 2000 {
		t.Errorf("net counters skip lo and veth: %d %d", sample.netRx, sample.netTx)
	}
	if len(st.Disks) != 2 || st.Disks[0].Mount != "/" || st.Disks[0].Percent != 40 || st.Disks[1].Mount != "/mnt/my nas" {
		t.Errorf("disks: %+v", st.Disks)
	}
	if len(st.Procs) != 2 || st.Procs[1].Name != "Web Content" || st.Procs[1].Mem != 9.9 {
		t.Errorf("procs: %+v", st.Procs)
	}
}

func TestParseMonitorWithoutProc(t *testing.T) {
	st, _ := parseMonitor("@@os\nDarwin\n@@host\nmac\n@@stat\nhead: /proc/stat: No such file\n", time.Now())
	if st.Supported || st.OS != "Darwin" {
		t.Errorf("a server without /proc must be unsupported: %+v", st)
	}
}

func TestApplyRates(t *testing.T) {
	_, a := parseMonitor(monitorSample1, time.Unix(100, 0))
	b := a
	b.at = time.Unix(102, 0)
	b.cpuTotal, b.cpuIdle = a.cpuTotal+1000, a.cpuIdle+750 // 25 percent busy
	b.netRx, b.netTx = a.netRx+4000, a.netTx+2000

	st := ServerStats{CPU: -1, NetRx: -1, NetTx: -1}
	applyRates(&st, nil, b)
	if st.CPU != -1 {
		t.Errorf("no previous reading, no rate: %v", st.CPU)
	}
	applyRates(&st, &a, b)
	if st.CPU != 25 || st.NetRx != 2000 || st.NetTx != 1000 {
		t.Errorf("rates: cpu %v rx %v tx %v", st.CPU, st.NetRx, st.NetTx)
	}

	reset := b
	reset.netRx = 10 // counter went down
	st = ServerStats{CPU: -1, NetRx: -1, NetTx: -1}
	applyRates(&st, &a, reset)
	if st.NetRx != -1 {
		t.Errorf("a reset counter must give no rate: %v", st.NetRx)
	}
}
