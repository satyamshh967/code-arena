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

const pollEvery = 10 * time.Millisecond

func main() {
	if os.Getpid() != 1 {
		log.Fatal("box must be process 1 of a container: it kills every other process")
	}
	reserveThreads()
	limitProcesses()
	blockLeftovers()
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
	oomBefore, before := oomKills(), measure()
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
	var peakKB int
	go func() {
		defer close(watched)
		tick := time.NewTicker(pollEvery)
		defer tick.Stop()
		for {
			now := measure()
			kb := now.memoryKB - before.memoryKB
			peakKB = max(peakKB, kb)
			switch {
			case kb > req.MemoryKB:
				kill(proto.KilledMemory)
			case now.cpuMs-before.cpuMs > req.CPUMs || time.Since(start) > time.Duration(req.WallMs)*time.Millisecond:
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
		got, err := syscall.Wait4(-1, &status, 0, nil)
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
			res.ExitCode = status.ExitStatus()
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
	res.CPUMs, res.MemoryKB = max(0, measure().cpuMs-before.cpuMs), peakKB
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

type usage struct{ cpuMs, memoryKB int }

// measure reads the totals of the whole container and takes off what this program uses itself. Adding up processes
// would miss children that already ended, and memory that belongs to no process, such as files in memory.
func measure() usage {
	var self syscall.Rusage
	if err := syscall.Getrusage(syscall.RUSAGE_SELF, &self); err != nil {
		log.Fatal(err)
	}
	statm := strings.Fields(read("/proc/self/statm"))
	selfKB := number(statm[1]) * os.Getpagesize() / 1024

	var cpuUs, memory int
	if _, err := os.Stat("/sys/fs/cgroup/cpu.stat"); err == nil {
		cpuUs = field(read("/sys/fs/cgroup/cpu.stat"), "usage_usec")
		stat := read("/sys/fs/cgroup/memory.stat")
		memory = field(stat, "anon") + field(stat, "shmem")
	} else { // gVisor
		cpuUs = number(read("/sys/fs/cgroup/cpuacct/cpuacct.usage")) / 1000
		memory = number(read("/sys/fs/cgroup/memory/memory.usage_in_bytes"))
	}
	return usage{cpuUs/1000 - int(self.Utime.Nano()+self.Stime.Nano())/1e6, memory/1024 - selfKB}
}

// These stop the program if a number is missing: running without a limit is worse than not running.
func read(file string) string {
	b, err := os.ReadFile(file)
	if err != nil {
		log.Fatal(err)
	}
	return string(b)
}

func number(s string) int {
	n, err := strconv.Atoi(strings.TrimSpace(s))
	if err != nil {
		log.Fatal(err)
	}
	return n
}

func field(stat, name string) int {
	for line := range strings.Lines(stat) {
		if v, ok := strings.CutPrefix(line, name+" "); ok {
			return number(v)
		}
	}
	log.Fatal("no ", name, " in the container's statistics")
	return 0
}

// oomKills counts kernel out-of-memory kills. gVisor has no such file: there the whole container dies instead.
func oomKills() int {
	b, err := os.ReadFile("/sys/fs/cgroup/memory.events")
	if err != nil {
		return 0
	}
	return field(string(b), "oom_kill")
}
