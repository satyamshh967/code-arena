// Box is process 1 in the sandbox container. It runs one untrusted program at a time as another user,
// measures it, and kills everything the program started before it answers.
package main

import (
	"bufio"
	"encoding/json"
	"io"
	"log"
	"os"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/satyamshh967/code-arena/judge/proto"
)

const (
	pollEvery  = 10 * time.Millisecond
	ticksPerMs = 10 // /proc reports CPU time in 10 ms ticks
)

var pageKB = os.Getpagesize() / 1024

func main() {
	if os.Getpid() != 1 {
		log.Fatal("box must be process 1 of a container: it kills every other process")
	}
	reserveThreads()
	limitProcesses()
	in, out := json.NewDecoder(bufio.NewReader(os.Stdin)), json.NewEncoder(os.Stdout)
	for {
		var req proto.Request
		if err := in.Decode(&req); err == io.EOF {
			return
		} else if err != nil {
			log.Fatal(err)
		}
		if err := out.Encode(run(req)); err != nil {
			log.Fatal(err)
		}
	}
}

// reserveThreads makes Go create all the threads this program needs. A fork bomb uses up the container's limit,
// and Go stops the whole program if it cannot get a thread. Go keeps idle threads, so once is enough.
func reserveThreads() {
	const threads = 12
	runtime.GOMAXPROCS(2)
	var ready, done sync.WaitGroup
	release := make(chan struct{})
	ready.Add(threads)
	for range threads {
		done.Go(func() {
			runtime.LockOSThread() // while locked, no two of these can share a thread
			defer runtime.UnlockOSThread()
			ready.Done()
			<-release
		})
	}
	ready.Wait()
	close(release)
	done.Wait()
}

// limitProcesses uses gVisor's own process limit. Without it, a fork bomb reaches the limit that Docker puts on gVisor
// itself, which stops the whole container. Plain Docker has no such file, and its limit is enough.
func limitProcesses() {
	const file = "/sys/fs/cgroup/pids/pids.max"
	if _, err := os.Stat(file); os.IsNotExist(err) {
		return
	}
	if err := os.WriteFile(file, []byte("64"), 0); err != nil {
		log.Fatal(err)
	}
}

func run(req proto.Request) proto.Response {
	oomBefore := oomKills()
	stdinR, stdinW, err1 := os.Pipe()
	stdoutR, stdoutW, err2 := os.Pipe()
	null, err3 := os.OpenFile("/dev/null", os.O_WRONLY, 0)
	for _, err := range []error{err1, err2, err3} {
		if err != nil {
			log.Fatal(err)
		}
	}
	stderr := null
	if req.UID == proto.CompileUID {
		stderr = stdoutW
	}
	start := time.Now()
	pid, err := syscall.ForkExec(req.Args[0], req.Args, &syscall.ProcAttr{
		Dir:   "/work",
		Env:   os.Environ(),
		Files: []uintptr{stdinR.Fd(), stdoutW.Fd(), stderr.Fd()},
		Sys:   &syscall.SysProcAttr{Setsid: true, Credential: &syscall.Credential{Uid: req.UID, Gid: req.UID}},
	})
	stdinR.Close()
	stdoutW.Close()
	null.Close()
	if err != nil {
		stdinW.Close()
		stdoutR.Close()
		return proto.Response{Error: err.Error()}
	}

	var killed atomic.Value // the first reason wins
	kill := func(why proto.Killed) {
		killed.CompareAndSwap(nil, why)
		syscall.Kill(-1, syscall.SIGKILL) // from process 1 this means everything else in the container
	}

	go func() {
		stdinW.Write(req.Stdin) // fails if the program does not read its input, which is allowed
		stdinW.Close()
	}()
	output := make(chan []byte)
	go func() {
		b, _ := io.ReadAll(io.LimitReader(stdoutR, int64(req.OutputBytes)+1))
		if len(b) > req.OutputBytes {
			b = b[:req.OutputBytes]
			kill(proto.KilledOutput)
		}
		stdoutR.Close()
		output <- b
	}()

	stop, watched := make(chan struct{}), make(chan struct{})
	var peakCPU, peakKB int
	go func() {
		defer close(watched)
		tick := time.NewTicker(pollEvery)
		defer tick.Stop()
		for {
			cpu, kb := usage()
			peakCPU, peakKB = max(peakCPU, cpu), max(peakKB, kb)
			switch {
			case kb > req.MemoryKB:
				kill(proto.KilledMemory)
			case cpu > req.CPUMs || time.Since(start) > time.Duration(req.WallMs)*time.Millisecond:
				kill(proto.KilledTime)
			}
			select {
			case <-stop:
				return
			case <-tick.C:
			}
		}
	}()

	res := proto.Response{}
	ended := false
	for {
		var status syscall.WaitStatus
		var ru syscall.Rusage
		got, err := syscall.Wait4(-1, &status, 0, &ru)
		if err == syscall.EINTR {
			continue
		}
		if err == syscall.ECHILD {
			break // nothing is left alive
		}
		if err != nil {
			log.Fatal(err)
		}
		if got == pid {
			res.ExitCode, res.CPUMs, res.MemoryKB = status.ExitStatus(), int(ru.Utime.Nano()+ru.Stime.Nano())/1e6, int(ru.Maxrss)
			if status.Signaled() {
				res.Signal = int(status.Signal())
			}
			close(stop)
			<-watched
			ended = true
		}
		// The program ended, so its children must too. Repeated in case one was being created.
		if ended {
			syscall.Kill(-1, syscall.SIGKILL)
		}
	}

	res.Output = <-output
	res.CPUMs, res.MemoryKB = max(res.CPUMs, peakCPU), max(res.MemoryKB, peakKB)
	why, _ := killed.Load().(proto.Killed)
	switch {
	case why != "":
		res.Killed = why
	case res.MemoryKB > req.MemoryKB || oomKills() > oomBefore:
		res.Killed = proto.KilledMemory
	case res.CPUMs > req.CPUMs:
		res.Killed = proto.KilledTime
	}
	return res
}

// usage adds up CPU time and memory of every process except this one.
func usage() (cpuMs, memoryKB int) {
	dir, err := os.Open("/proc")
	if err != nil {
		return 0, 0
	}
	defer dir.Close()
	names, _ := dir.Readdirnames(-1)
	for _, name := range names {
		if name == "1" || name[0] < '0' || name[0] > '9' {
			continue
		}
		b, err := os.ReadFile("/proc/" + name + "/stat")
		if err != nil {
			continue // it just ended
		}
		cpu, kb := parseStat(string(b))
		cpuMs, memoryKB = cpuMs+cpu, memoryKB+kb
	}
	return cpuMs, memoryKB
}

// parseStat reads /proc/<pid>/stat. The program picks its own name, so skip past the last bracket first.
func parseStat(stat string) (cpuMs, memoryKB int) {
	f := strings.Fields(stat[strings.LastIndexByte(stat, ')')+1:])
	if len(f) < 22 {
		return 0, 0
	}
	n := func(i int) int { v, _ := strconv.Atoi(f[i]); return v }
	return (n(11) + n(12)) * ticksPerMs, n(21) * pageKB
}

// oomKills counts kernel out-of-memory kills. gVisor has no such file: there the whole container dies instead.
func oomKills() int {
	b, _ := os.ReadFile("/sys/fs/cgroup/memory.events")
	for line := range strings.Lines(string(b)) {
		if v, ok := strings.CutPrefix(line, "oom_kill "); ok {
			n, _ := strconv.Atoi(strings.TrimSpace(v))
			return n
		}
	}
	return 0
}
