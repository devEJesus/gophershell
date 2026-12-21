package main

import (
	"bufio"
	"context"
	"errors"
	"strconv"
	"strings"
	"sync"
	"time"
)

const monitorTimeout = 10 * time.Second

// monitorScript prints the numbers the performance page shows, one section per
// "@@name" line. It reads /proc, so nothing has to be installed on the server,
// and it uses only double quotes so it survives being wrapped in sh -c '...'.
const monitorScript = `sh -c 'echo "@@os"; uname -s; echo "@@host"; hostname; ` +
	`echo "@@stat"; head -1 /proc/stat; echo "@@cpus"; grep -c ^processor /proc/cpuinfo; ` +
	`echo "@@load"; cat /proc/loadavg; echo "@@up"; cat /proc/uptime; ` +
	`echo "@@mem"; cat /proc/meminfo; echo "@@net"; cat /proc/net/dev; ` +
	`echo "@@df"; df -kP 2>/dev/null; ` +
	`echo "@@ps"; ps -eo pid,comm,%cpu,%mem --sort=-%cpu 2>/dev/null | head -9'`

// DiskStat is one mounted disk. Sizes are in bytes.
type DiskStat struct {
	Mount   string  `json:"mount"`
	Device  string  `json:"device"`
	Total   int64   `json:"total"`
	Used    int64   `json:"used"`
	Percent float64 `json:"percent"`
}

// ProcStat is one busy process. CPU is the share since the process started.
type ProcStat struct {
	PID  int     `json:"pid"`
	Name string  `json:"name"`
	CPU  float64 `json:"cpu"`
	Mem  float64 `json:"mem"`
}

// ServerStats is one reading of a server. CPU, NetRx and NetTx are -1 until a
// second reading makes a rate possible.
type ServerStats struct {
	Supported bool       `json:"supported"` // false when the server has no /proc
	OS        string     `json:"os"`
	Host      string     `json:"host"`
	Cores     int        `json:"cores"`
	Uptime    int64      `json:"uptime"` // seconds
	Load      [3]float64 `json:"load"`
	CPU       float64    `json:"cpu"` // percent of all cores
	MemTotal  int64      `json:"memTotal"`
	MemUsed   int64      `json:"memUsed"`
	SwapTotal int64      `json:"swapTotal"`
	SwapUsed  int64      `json:"swapUsed"`
	NetRx     float64    `json:"netRx"` // bytes per second, all real interfaces
	NetTx     float64    `json:"netTx"`
	Disks     []DiskStat `json:"disks"`
	Procs     []ProcStat `json:"procs"`
	Time      int64      `json:"time"` // unix milliseconds
}

// monitorSample holds the counters a rate is computed from.
type monitorSample struct {
	at                time.Time
	cpuTotal, cpuIdle uint64
	netRx, netTx      uint64
	haveCPU, haveNet  bool
}

// monitorState is the previous reading of one connection.
type monitorState struct {
	mu   sync.Mutex
	prev *monitorSample
}

// parseMonitor reads the output of monitorScript.
func parseMonitor(out string, at time.Time) (ServerStats, monitorSample) {
	st := ServerStats{CPU: -1, NetRx: -1, NetTx: -1, Time: at.UnixMilli()}
	sample := monitorSample{at: at}
	sections := map[string][]string{}
	var name string
	sc := bufio.NewScanner(strings.NewReader(out))
	sc.Buffer(make([]byte, 64<<10), 1<<20)
	for sc.Scan() {
		line := strings.TrimRight(sc.Text(), "\r")
		if strings.HasPrefix(line, "@@") {
			name = line[2:]
			continue
		}
		if name != "" {
			sections[name] = append(sections[name], line)
		}
	}
	first := func(s string) string {
		if l := sections[s]; len(l) > 0 {
			return strings.TrimSpace(l[0])
		}
		return ""
	}
	st.OS, st.Host = first("os"), first("host")
	st.Cores, _ = strconv.Atoi(first("cpus"))

	if f := strings.Fields(first("stat")); len(f) >= 5 && f[0] == "cpu" {
		var total uint64
		for i, v := range f[1:] {
			n, _ := strconv.ParseUint(v, 10, 64)
			if i < 8 { // guest time is already inside user
				total += n
			}
			if i == 3 || i == 4 { // idle and iowait
				sample.cpuIdle += n
			}
		}
		sample.cpuTotal, sample.haveCPU = total, true
		st.Supported = true
	}
	if f := strings.Fields(first("load")); len(f) >= 3 {
		for i := 0; i < 3; i++ {
			st.Load[i], _ = strconv.ParseFloat(f[i], 64)
		}
	}
	if f := strings.Fields(first("up")); len(f) >= 1 {
		up, _ := strconv.ParseFloat(f[0], 64)
		st.Uptime = int64(up)
	}

	mem := map[string]int64{}
	for _, l := range sections["mem"] {
		k, v, ok := strings.Cut(l, ":")
		if !ok {
			continue
		}
		if f := strings.Fields(v); len(f) > 0 {
			n, _ := strconv.ParseInt(f[0], 10, 64)
			mem[k] = n * 1024
		}
	}
	st.MemTotal = mem["MemTotal"]
	avail, ok := mem["MemAvailable"]
	if !ok {
		avail = mem["MemFree"] + mem["Buffers"] + mem["Cached"]
	}
	st.MemUsed = max(st.MemTotal-avail, 0)
	st.SwapTotal = mem["SwapTotal"]
	st.SwapUsed = max(st.SwapTotal-mem["SwapFree"], 0)

	for _, l := range sections["net"] {
		iface, rest, ok := strings.Cut(l, ":")
		iface = strings.TrimSpace(iface)
		if !ok || iface == "lo" || strings.HasPrefix(iface, "veth") ||
			strings.HasPrefix(iface, "docker") || strings.HasPrefix(iface, "br-") {
			continue
		}
		f := strings.Fields(rest)
		if len(f) < 9 {
			continue
		}
		rx, _ := strconv.ParseUint(f[0], 10, 64)
		tx, _ := strconv.ParseUint(f[8], 10, 64)
		sample.netRx += rx
		sample.netTx += tx
		sample.haveNet = true
	}

	st.Disks = parseDisks(sections["df"])
	st.Procs = parseProcs(sections["ps"])
	return st, sample
}

// parseDisks reads df -kP. Only real devices and network shares are kept, and a
// device mounted twice (a bind mount) shows once.
func parseDisks(lines []string) []DiskStat {
	disks := []DiskStat{}
	seen := map[string]bool{}
	for _, l := range lines {
		f := strings.Fields(l)
		if len(f) < 6 || f[0] == "Filesystem" {
			continue
		}
		dev := f[0]
		real := strings.HasPrefix(dev, "/dev/") || strings.HasPrefix(dev, "//") || strings.Contains(dev, ":")
		if !real || strings.HasPrefix(dev, "/dev/loop") || seen[dev] {
			continue
		}
		total, err1 := strconv.ParseInt(f[1], 10, 64)
		used, err2 := strconv.ParseInt(f[2], 10, 64)
		if err1 != nil || err2 != nil || total <= 0 {
			continue
		}
		seen[dev] = true
		disks = append(disks, DiskStat{
			Mount:   strings.Join(f[5:], " "),
			Device:  dev,
			Total:   total * 1024,
			Used:    used * 1024,
			Percent: float64(used) * 100 / float64(total),
		})
	}
	return disks
}

// parseProcs reads ps -eo pid,comm,%cpu,%mem. The name can hold spaces, so the
// numbers are taken from both ends of the line.
func parseProcs(lines []string) []ProcStat {
	procs := []ProcStat{}
	for _, l := range lines {
		f := strings.Fields(l)
		if len(f) < 4 {
			continue
		}
		pid, err := strconv.Atoi(f[0])
		if err != nil {
			continue // the header line
		}
		cpu, err1 := strconv.ParseFloat(f[len(f)-2], 64)
		mem, err2 := strconv.ParseFloat(f[len(f)-1], 64)
		if err1 != nil || err2 != nil {
			continue
		}
		procs = append(procs, ProcStat{PID: pid, Name: strings.Join(f[1:len(f)-2], " "), CPU: cpu, Mem: mem})
	}
	return procs
}

// applyRates fills CPU and network rates from the previous reading.
func applyRates(st *ServerStats, prev *monitorSample, cur monitorSample) {
	if prev == nil {
		return
	}
	if prev.haveCPU && cur.haveCPU && cur.cpuTotal > prev.cpuTotal {
		total := float64(cur.cpuTotal - prev.cpuTotal)
		idle := float64(cur.cpuIdle - prev.cpuIdle)
		st.CPU = min(max((total-idle)*100/total, 0), 100)
	}
	secs := cur.at.Sub(prev.at).Seconds()
	// A counter that went down means an interface was reset: show no rate.
	if prev.haveNet && cur.haveNet && secs > 0 && cur.netRx >= prev.netRx && cur.netTx >= prev.netTx {
		st.NetRx = float64(cur.netRx-prev.netRx) / secs
		st.NetTx = float64(cur.netTx-prev.netTx) / secs
	}
}

// ServerStats reads the load, memory, disks, network and busiest processes of a
// connection's server over a separate SSH session (nothing is typed into the
// tab). Call it again for each refresh: CPU and network rates come from the
// difference to the previous call, so the first answer has none (-1).
func (a *App) ServerStats(connID string) (ServerStats, error) {
	c, err := a.getConn(connID)
	if err != nil {
		return ServerStats{}, err
	}
	session, err := c.client.NewSession()
	if err != nil {
		return ServerStats{}, err
	}
	defer session.Close()
	var stdout limitedBuffer
	session.Stdout = &stdout

	done := make(chan error, 1)
	go func() { done <- session.Run(monitorScript) }()
	ctx, cancel := context.WithTimeout(context.Background(), monitorTimeout)
	defer cancel()
	select {
	case <-done: // a failing last command is fine: partial output still counts
	case <-ctx.Done():
		session.Close()
		return ServerStats{}, errors.New("the server did not answer in time")
	}

	st, sample := parseMonitor(stdout.String(), time.Now())
	c.mon.mu.Lock()
	defer c.mon.mu.Unlock()
	applyRates(&st, c.mon.prev, sample)
	c.mon.prev = &sample
	return st, nil
}
