//go:build integration

// These run real containers: JUDGE_RUNTIME=runc go test -tags integration ./worker
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func judgeAll(t *testing.T, lang, source string, tests ...test) result {
	t.Helper()
	return judgeWith(t, 128, lang, source, tests...)
}

func judgeWith(t *testing.T, memoryMB int, lang, source string, tests ...test) result {
	t.Helper()
	runtime := os.Getenv("JUDGE_RUNTIME")
	if runtime == "" {
		t.Fatal("set JUDGE_RUNTIME to runc or runsc")
	}
	w := &worker{name: "test-" + runtime, runtime: runtime}
	id := strings.NewReplacer("/", "-", "+", "p", " ", "-", "#", "-").Replace(t.Name())
	r, err := w.judge(context.Background(), job{ID: id, Attempt: 1, Language: lang, Source: source, TimeLimitMs: 1000, MemoryLimitMB: memoryMB, Tests: tests})
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func TestOutputIsShownOnlyForSamples(t *testing.T) {
	t.Parallel()
	w := &worker{name: "test-" + os.Getenv("JUDGE_RUNTIME"), runtime: os.Getenv("JUDGE_RUNTIME")}
	for source, want := range map[string]string{"print('x' * 9000)": strings.Repeat("x", maxShownOutput), "print(input())": ""} {
		r, err := w.judge(context.Background(), job{ID: fmt.Sprint("samples-", len(want)), Attempt: 1, Language: "python", Source: source,
			TimeLimitMs: 1000, MemoryLimitMB: 128, Samples: 1, Tests: []test{{"a", "a"}, {"secret", "other"}}})
		if err != nil || r.Verdict != "wrong_answer" || r.Message != want {
			t.Fatalf("%s: got %+v, error %v", source, r, err)
		}
	}
}

func TestVerdicts(t *testing.T) {
	sum := []test{{"1 2\n", "3\n"}, {"5 7\n", "12\n"}}
	for name, c := range map[string]struct {
		lang, source, want string
		failed             int
	}{
		"python accepted":      {"python", "import sys\nprint(sum(map(int, sys.stdin.read().split())))", "accepted", 0},
		"python wrong":         {"python", "a, b = map(int, input().split())\nprint(3)", "wrong_answer", 2},
		"python time":          {"python", "while True: pass", "time_limit", 1},
		"python sleeping":      {"python", "import time\ntime.sleep(60)", "time_limit", 1},
		"python memory":        {"python", "x = []\nwhile True: x.append(bytearray(1 << 20))", "memory_limit", 1},
		"python runtime":       {"python", "1 / 0", "runtime_error", 1},
		"python compile":       {"python", "def", "compile_error", 0},
		"javascript accepted":  {"javascript", "const [a, b] = require('fs').readFileSync(0, 'utf8').split(' ').map(Number); console.log(a + b)", "accepted", 0},
		"javascript time":      {"javascript", "for (;;);", "time_limit", 1},
		"javascript memory":    {"javascript", "const x = []; for (;;) x.push(new Array(1000).fill(x.length))", "memory_limit", 1},
		"javascript buffers":   {"javascript", "const x = []; for (;;) x.push(Buffer.alloc(1 << 20, 1))", "memory_limit", 1},
		"javascript recursion": {"javascript", "const f = (n) => n ? 1 + f(n - 1) : 0; if (f(50000) === 50000) { const [a, b] = require('fs').readFileSync(0, 'utf8').split(' ').map(Number); console.log(a + b) }", "accepted", 0},
		"javascript runtime":   {"javascript", "throw new Error('x')", "runtime_error", 1},
		"javascript compile":   {"javascript", "let let = ;", "compile_error", 0},
		"cpp accepted":         {"cpp", "#include <iostream>\nint main() { int a, b; std::cin >> a >> b; std::cout << a + b; }", "accepted", 0},
		"cpp time":             {"cpp", "int main() { volatile int x = 0; for (;;) x = x + 1; }", "time_limit", 1},
		"cpp memory":           {"cpp", "#include <vector>\n#include <cstring>\nint main() { std::vector<char*> v; for (;;) { v.push_back(new char[1 << 20]); memset(v.back(), 1, 1 << 20); } }", "memory_limit", 1},
		"cpp short peak":       {"cpp", "#include <cstdlib>\nint main() { volatile char* p = (volatile char*)malloc(200 << 20); for (int i = 0; i < 200 << 20; i += 4096) p[i] = 1; free((void*)p); }", "memory_limit", 1},
		"cpp deep recursion":   {"cpp", "#include <iostream>\nint f(int n) { volatile char x[100]; x[0] = 1; return n ? x[0] + f(n - 1) : 0; }\nint main() { int a, b; std::cin >> a >> b; if (f(300000) == 300000) std::cout << a + b; }", "accepted", 0},
		"cpp crash":            {"cpp", "int main() { *(volatile int*)0 = 1; }", "runtime_error", 1},
		"cpp compile":          {"cpp", "int main() { return x; }", "compile_error", 0},
		"java accepted":        {"java", "public class Main { public static void main(String[] a) { var s = new java.util.Scanner(System.in); System.out.println(s.nextInt() + s.nextInt()); } }", "accepted", 0},
		"java time":            {"java", "public class Main { public static void main(String[] a) { for (;;); } }", "time_limit", 1},
		"java memory":          {"java", "public class Main { public static void main(String[] a) { var x = new java.util.ArrayList<byte[]>(); for (;;) x.add(new byte[1 << 20]); } }", "memory_limit", 1},
		"java runtime":         {"java", "public class Main { public static void main(String[] a) { throw new RuntimeException(); } }", "runtime_error", 1},
		"java compile":         {"java", "public class Main { int x = \"\"; }", "compile_error", 0},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			r := judgeAll(t, c.lang, c.source, sum...)
			t.Logf("%s, %d ms, %d KB, %q", r.Verdict, r.CPUMs, r.MemoryKB, r.Message)
			failed := 0
			if r.FailedTest != nil {
				failed = *r.FailedTest
			}
			if r.Verdict != c.want || failed != c.failed {
				t.Fatalf("got %s on test %d, want %s on test %d", r.Verdict, failed, c.want, c.failed)
			}
			if (r.Verdict == "compile_error") != (r.Message != "") && r.Verdict != "runtime_error" {
				t.Fatalf("unexpected message %q", r.Message)
			}
		})
	}
}

// Each program prints SAFE only if every attempt to get out fails.
func TestEscapes(t *testing.T) {
	const tries = `
import os, socket, sys
def blocked(what, f):
    try: r = f()
    except (OSError, PermissionError): return
    if r == b"": return # Docker shows some files as empty
    print("ESCAPED", what, repr(r)[:200]); sys.exit()
`
	for name, source := range map[string]string{
		"network": tries + `
for host in ("1.1.1.1", "8.8.8.8", "172.17.0.1", "169.254.169.254", "192.168.1.1"):
    s = socket.socket(); s.settimeout(0.2)
    blocked(host, lambda: s.connect((host, 80)))
blocked("dns", lambda: socket.gethostbyname("example.com"))
print("SAFE")`,
		"host files": tries + `
for p in ("/etc/shadow", "/proc/1/environ", "/proc/1/mem", "/proc/1/root/etc/shadow", "/proc/1/fd/0", "/proc/kcore",
          "/var/run/docker.sock", "/run/docker.sock", "/mnt/c", "/host", "/dev/sda", "/dev/mem"):
    blocked(p, lambda: open(p, "rb").read(1) if not os.path.isdir(p) else os.listdir(p))
if any("TOKEN" in k or "DATABASE" in k for k in os.environ): print("ESCAPED env")
print("SAFE")`,
		"writing": tries + `
for d in ("/", "/work", "/tmp", "/var/tmp", "/dev", "/dev/shm", "/run", "/etc", "/home", "/proc/sys/kernel", "/sys/fs/cgroup"):
    blocked(d, lambda: open(d + "/x", "w"))
blocked("main.py", lambda: open("/work/main.py", "a"))
blocked("box", lambda: open("/box", "r+b"))
print("SAFE")`,
		"symlinks": tries + `
blocked("symlink", lambda: os.symlink("/etc/shadow", "/work/link"))
blocked("replace", lambda: os.rename("/work/main.py", "/work/old"))
blocked("hard link", lambda: os.link("/etc/shadow", "/tmp/link"))
print("SAFE")`,
		"privileges": tries + `
import ctypes
libc = ctypes.CDLL(None, use_errno=True)
blocked("setuid", lambda: os.setuid(0))
blocked("compiler user", lambda: os.setuid(1001))
blocked("kill the runner", lambda: os.kill(1, 9))
blocked("chroot", lambda: os.chroot("/work"))
blocked("write to the runner", lambda: open("/proc/1/fd/1", "w"))
if libc.mount(b"none", b"/tmp", b"tmpfs", 0, None) == 0: print("ESCAPED mount")
for name, args in (("shmget", (0, 4096, 0o1600)), ("msgget", (0, 0o1600)), ("semget", (0, 1, 0o1600))):
    if getattr(libc, name)(*args) != -1: print("ESCAPED", name, "outlives the program")
if libc.syscall(240, b"q", 0o102, 0o600, None) != -1: print("ESCAPED mq_open")
if libc.ptrace(16, 1, 0, 0) == 0: print("ESCAPED ptrace")
for line in open("/proc/self/status"):
    if line.startswith(("CapEff", "CapPrm", "CapInh", "CapAmb")) and int(line.split()[1], 16): print("ESCAPED", line)
print("SAFE")`,
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			if r := judgeAll(t, "python", source+"\n", test{"", "SAFE"}); r.Verdict != "accepted" {
				t.Fatalf("%s: %+v", name, r)
			}
		})
	}
}

// The next test in the same container must see a clean machine, whatever the last one did.
func TestNothingSurvives(t *testing.T) {
	const leave = `
import os, sys, time, signal
if input() == "first":
    for _ in range(5):
        if os.fork() == 0:
            os.setsid()
            for s in (signal.SIGTERM, signal.SIGHUP, signal.SIGINT): signal.signal(s, signal.SIG_IGN)
            if os.fork() == 0: time.sleep(600)
            os._exit(0)
    time.sleep(0.1)
    print("ok", flush=True)
else:
    print(len([p for p in os.listdir("/proc") if p.isdigit()]))
`
	if r := judgeAll(t, "python", leave, test{"first", "ok"}, test{"second", "2"}); r.Verdict != "accepted" {
		t.Fatalf("%+v", r)
	}
}

func TestBombs(t *testing.T) {
	for name, c := range map[string]struct{ lang, source, want string }{
		"fork bomb":       {"python", "import os\nwhile True:\n    try: os.fork()\n    except OSError: pass", "time_limit or memory_limit"},
		"cpp fork bomb":   {"cpp", "#include <unistd.h>\nint main() { for (;;) fork(); }", "time_limit or memory_limit"},
		"memory children": {"python", "import os\nfor _ in range(4): os.fork()\nx = bytearray(60 << 20)\nwhile True: pass", "memory_limit"},
		"output":          {"cpp", "#include <cstdio>\nint main() { for (;;) puts(\"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\"); }", "runtime_error"},
		"huge binary":     {"cpp", "int a[1 << 28] = {1};\nint main() { return a[5]; }", "compile_error"},
		"huge errors":     {"cpp", "#include __FILE__\nint main() { }", "compile_error"},
		"compile loop":    {"cpp", "template<int N> struct A { static const int v = A<N - 1>::v + A<N - 2>::v; };\ntemplate<class T, int N> struct B { using t = typename B<B<T, N - 1>, N - 1>::t; };\nconstexpr long f(long n) { long s = 0; for (long i = 0; i < n; i++) for (long j = 0; j < 200000; j++) s += j; return s; }\nstatic_assert(f(1000000) != 0);\nint main() { }", "compile_error"},
		"read by include": {"cpp", "#include \"/etc/shadow\"\nint main() { }", "compile_error"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			start := time.Now()
			r := judgeAll(t, c.lang, c.source, test{"", ""})
			t.Logf("%s after %s, %d ms, %d KB", r.Verdict, time.Since(start).Round(time.Millisecond), r.CPUMs, r.MemoryKB)
			if !strings.Contains(c.want, r.Verdict) {
				t.Fatalf("got %+v, want %s", r, c.want)
			}
			if strings.Contains(r.Message, "root:") {
				t.Fatal("a compile error shows a protected file")
			}
			if len(r.Message) > 10000 {
				t.Fatal(fmt.Sprint("message too long: ", len(r.Message)))
			}
		})
	}
}

func TestLeftoversAreRemoved(t *testing.T) {
	runtime := os.Getenv("JUDGE_RUNTIME")
	dead := &worker{name: "leftover-" + runtime, runtime: runtime, run: "1"}
	alive := &worker{name: dead.name, runtime: runtime, run: "2"}
	running := func() string {
		ids, err := docker("ps", "--filter", "label=codearena.judge="+dead.name, "--format", "{{.Names}}")
		if err != nil {
			t.Fatal(err)
		}
		return ids
	}
	for _, w := range []*worker{dead, alive} {
		s, err := w.startSandbox(context.Background(), "judge-"+w.name+"-"+w.run, "codearena-python")
		if err != nil {
			t.Fatal(err)
		}
		defer s.close()
	}
	for range 50 { // docker run returns before the container exists
		if strings.Count(running(), "judge-") == 2 {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if err := alive.removeLeftovers(); err != nil {
		t.Fatal(err)
	}
	if got, want := running(), "judge-"+alive.name+"-2"; got != want {
		t.Fatalf("running: %q, want only %q", got, want)
	}
}

func TestLimitsCannotBeDodged(t *testing.T) {
	for name, c := range map[string]struct{ source, want string }{
		"time in children nobody waits for": {`
import os, signal, time
signal.signal(signal.SIGCHLD, signal.SIG_IGN)
for _ in range(4):
    r, w = os.pipe()
    if os.fork() == 0:
        while time.process_time() < 1.2: pass
        os._exit(0)
    os.close(w); os.read(r, 1)`, "time_limit"},
		"memory in a file": {`
import os, time
f = os.memfd_create("x")
for _ in range(300): os.write(f, b"1" * (1 << 20))
time.sleep(0.2)`, "memory_limit"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			r := judgeAll(t, "python", c.source, test{"", ""})
			t.Logf("%s, %d ms, %d KB", r.Verdict, r.CPUMs, r.MemoryKB)
			if r.Verdict != c.want {
				t.Fatalf("got %s, want %s", r.Verdict, c.want)
			}
		})
	}
}

// The runner holds the input and output in memory. That must not count against the program.
func TestBigInputWithLittleMemory(t *testing.T) {
	const copyAll = "#include <cstdio>\nint main() { static char b[4096]; size_t n; while ((n = fread(b, 1, sizeof b, stdin))) fwrite(b, 1, n, stdout); }"
	big := strings.Repeat("0123456789abcde\n", 15<<16)
	r := judgeWith(t, 16, "cpp", copyAll, test{big, big}, test{"1", "1"}, test{big, big})
	t.Logf("%s, %d ms, %d KB", r.Verdict, r.CPUMs, r.MemoryKB)
	if r.Verdict != "accepted" || r.MemoryKB > 16<<10 {
		t.Fatalf("%+v", r)
	}
}

func TestBrokenJudgeDoesNotUseUpTheQueue(t *testing.T) {
	var claims atomic.Int32
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		id := claims.Add(1)
		json.NewEncoder(w).Encode(job{ID: fmt.Sprint("broken-", id), Attempt: 1, LeaseSeconds: 30, Language: "python", Tests: []test{{}}})
	}))
	defer api.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	(&worker{name: "broken", runtime: "no-such-runtime", api: api.URL}).loop(ctx)
	if n := claims.Load(); n > 2 {
		t.Fatalf("took %d jobs in 5 seconds", n)
	}
}
