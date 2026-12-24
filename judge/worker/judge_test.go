package main

import (
	"strings"
	"testing"

	"github.com/satyamshh967/code-arena/judge/proto"
)

func TestSameOutput(t *testing.T) {
	for name, c := range map[string]struct {
		got, want string
		same      bool
	}{
		"equal":                  {"1 2\n3\n", "1 2\n3\n", true},
		"no newline at the end":  {"3", "3\n", true},
		"spaces at line end":     {"1 2 \r\n3", "1 2\n3", true},
		"different space inside": {"1  2", "1 2", false},
		"missing line":           {"1\n\n2", "1\n2", false},
		"leading space":          {" 1", "1", false},
		"both empty":             {"", "\n", true},
		"extra line":             {"1\n2", "1", false},
		"empty first line":       {"\n1", "1", false},
	} {
		t.Run(name, func(t *testing.T) {
			if sameOutput(c.got, c.want) != c.same {
				t.Fatalf("sameOutput(%q, %q) should be %v", c.got, c.want, c.same)
			}
		})
	}
}

func TestVerdict(t *testing.T) {
	java, js, cpp := languages["java"], languages["javascript"], languages["cpp"]
	for name, c := range map[string]struct {
		lang language
		res  proto.Response
		want string
	}{
		"right":                       {cpp, proto.Response{Output: []byte("ok")}, "accepted"},
		"wrong":                       {cpp, proto.Response{Output: []byte("no")}, "wrong_answer"},
		"right but exits with 1":      {cpp, proto.Response{Output: []byte("ok"), ExitCode: 1}, "runtime_error"},
		"right but crashed":           {cpp, proto.Response{Output: []byte("ok"), Signal: 11}, "runtime_error"},
		"too slow":                    {cpp, proto.Response{Killed: proto.KilledTime, Signal: 9}, "time_limit"},
		"too much memory":             {cpp, proto.Response{Killed: proto.KilledMemory, Signal: 9}, "memory_limit"},
		"Java heap full":              {java, proto.Response{ExitCode: 3}, "memory_limit"},
		"C++ exit 3 is not a heap":    {cpp, proto.Response{ExitCode: 3}, "runtime_error"},
		"JavaScript heap full":        {js, proto.Response{Signal: 6}, "memory_limit"},
		"C++ abort is a normal crash": {cpp, proto.Response{Signal: 6}, "runtime_error"},
	} {
		t.Run(name, func(t *testing.T) {
			if got, _ := verdict(c.lang, c.res, "ok"); got != c.want {
				t.Fatalf("got %s, want %s", got, c.want)
			}
		})
	}
}

func TestSameOutputNeedsNoMemory(t *testing.T) {
	lines := strings.Repeat("\n", 16<<20) + "x"
	if n := testing.AllocsPerRun(1, func() { sameOutput(lines, lines) }); n != 0 {
		t.Fatalf("%v allocations", n)
	}
}
