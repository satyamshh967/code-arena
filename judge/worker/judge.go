package main

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"syscall"

	"github.com/satyamshh967/code-arena/judge/proto"
)

const (
	maxOutput        = 16 << 20
	maxCompileOutput = 8 << 10
	compileMemoryKB  = 640 << 10
	compileMs        = 15000
)

type test struct {
	Input    string `json:"input"`
	Expected string `json:"expected"`
}

type job struct {
	ID            string `json:"id"`
	Attempt       int    `json:"attempt"`
	LeaseSeconds  int    `json:"leaseSeconds"`
	Language      string `json:"language"`
	Source        string `json:"source"`
	TimeLimitMs   int    `json:"timeLimitMs"`
	MemoryLimitMB int    `json:"memoryLimitMb"`
	Tests         []test `json:"tests"`
}

type result struct {
	Attempt    int    `json:"attempt"`
	Verdict    string `json:"verdict"`
	FailedTest *int   `json:"failedTest"`
	CPUMs      int    `json:"cpuMs"`
	MemoryKB   int    `json:"memoryKb"`
	Message    string `json:"message"`
}

// judge compiles once and runs every test in one container, stopping at the first failure.
// An error means the judge failed, not the submission, so the job should be tried again.
func (w *worker) judge(ctx context.Context, j job) (result, error) {
	r := result{Attempt: j.Attempt, Verdict: "accepted"}
	lang, ok := languages[j.Language]
	if !ok || len(j.Tests) == 0 {
		return r, fmt.Errorf("cannot judge language %q with %d tests", j.Language, len(j.Tests))
	}
	box, err := startSandbox(ctx, w.runtime, w.name, fmt.Sprintf("judge-%s-%s-%d", w.name, j.ID, j.Attempt), lang.image)
	if err != nil {
		return r, err
	}
	defer box.close()

	res, err := box.run(proto.Request{
		UID: proto.CompileUID, Args: []string{"/bin/sh", "-c", lang.compile}, Stdin: []byte(j.Source),
		CPUMs: compileMs, WallMs: 2 * compileMs, MemoryKB: compileMemoryKB, OutputBytes: maxCompileOutput,
	})
	if err != nil && !errors.Is(err, errOutOfMemory) {
		return r, err
	}
	if err != nil || res.Killed != "" || res.ExitCode != 0 {
		r.Verdict, r.Message = "compile_error", strings.ToValidUTF8(string(res.Output), "?")
		if err != nil || (res.Killed != "" && res.Killed != proto.KilledOutput) {
			r.Message = "Compiling took too much time or memory.\n" + r.Message
		}
		return r, nil
	}

	limitMs := j.TimeLimitMs * lang.timeFactor
	for i, t := range j.Tests {
		res, err := box.run(proto.Request{
			UID: proto.RunUID, Args: lang.run(j.MemoryLimitMB), Stdin: []byte(t.Input),
			CPUMs: limitMs, WallMs: 2*limitMs + 1000, MemoryKB: (j.MemoryLimitMB + lang.extraMB) << 10, OutputBytes: maxOutput,
		})
		if errors.Is(err, errOutOfMemory) {
			res.Killed = proto.KilledMemory
		} else if err != nil {
			return r, err
		}
		r.CPUMs, r.MemoryKB = max(r.CPUMs, res.CPUMs), max(r.MemoryKB, res.MemoryKB)
		if r.Verdict, r.Message = verdict(lang, res, t.Expected); r.Verdict != "accepted" {
			failed := i + 1
			r.FailedTest = &failed
			return r, nil
		}
	}
	return r, nil
}

// verdict never puts the program's output in the message: it could contain a hidden test.
func verdict(lang language, res proto.Response, expected string) (string, string) {
	switch {
	case res.Killed == proto.KilledTime:
		return "time_limit", ""
	case res.Killed == proto.KilledMemory,
		lang.oomExit != 0 && res.ExitCode == lang.oomExit,
		lang.oomSignal != 0 && res.Signal == lang.oomSignal:
		return "memory_limit", ""
	case res.Killed == proto.KilledOutput:
		return "runtime_error", "Printed too much output"
	case res.Signal != 0:
		return "runtime_error", "Stopped by a signal: " + syscall.Signal(res.Signal).String()
	case res.ExitCode != 0:
		return "runtime_error", fmt.Sprintf("Exit code %d", res.ExitCode)
	case !sameOutput(string(res.Output), expected):
		return "wrong_answer", ""
	}
	return "accepted", ""
}

// sameOutput ignores spaces at the end of a line and empty lines at the end, as contest judges usually do.
func sameOutput(got, want string) bool {
	return trimLines(got) == trimLines(want)
}

func trimLines(s string) string {
	lines := strings.Split(s, "\n")
	for i := range lines {
		lines[i] = strings.TrimRight(lines[i], " \t\r")
	}
	return strings.TrimRight(strings.Join(lines, "\n"), "\n")
}
