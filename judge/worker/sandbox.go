package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"strings"
	"syscall"
	"time"

	"github.com/satyamshh967/code-arena/judge/proto"
)

// The hard cap of a container. The runner enforces each problem's own limit, which is at most 512 MB + 256 MB.
const containerMemory = "1g"

var errOutOfMemory = errors.New("the container ran out of memory")

type sandbox struct {
	name string
	cmd  *exec.Cmd
	in   io.WriteCloser
	out  *json.Decoder
	log  bytes.Buffer
}

// startSandbox starts one locked-down container for one submission.
func (w *worker) startSandbox(ctx context.Context, name, image string) (*sandbox, error) {
	s := &sandbox{name: name}
	pids := "64"
	if w.runtime == "runsc" {
		pids = "1024" // gVisor needs threads of its own, and the runner sets the limit inside
	}
	s.cmd = exec.CommandContext(ctx, "docker", "run", "--interactive", "--name", name, "--label", "codearena.judge="+w.name, "--label", "codearena.run="+w.run,
		"--runtime", w.runtime, "--pull", "never", "--log-driver", "none",
		"--network", "none", "--ipc", "none", "--read-only",
		"--tmpfs", fmt.Sprintf("/work:exec,nosuid,nodev,size=64m,nr_inodes=1000,mode=755,uid=%d,gid=%d", proto.CompileUID, proto.CompileUID),
		"--tmpfs", "/tmp:ro,size=4k,mode=555", // gVisor adds a writable /tmp if there is none
		"--cap-drop", "ALL", "--cap-add", "SETUID", "--cap-add", "SETGID", "--cap-add", "KILL",
		"--security-opt", "no-new-privileges",
		"--cpus", "1", "--memory", containerMemory, "--memory-swap", containerMemory, "--pids-limit", pids,
		"--ulimit", "core=0", "--ulimit", "nofile=256", "--ulimit", "stack=268435456",
		image)
	s.cmd.Stderr = &s.log
	s.cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true} // Ctrl-C stops the worker, not the jobs it is finishing
	var err error
	if s.in, err = s.cmd.StdinPipe(); err != nil {
		return nil, err
	}
	out, err := s.cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	s.out = json.NewDecoder(bufio.NewReader(out))
	return s, s.cmd.Start()
}

func (s *sandbox) run(req proto.Request) (proto.Response, error) {
	// The runner has its own limits. This is for the case where it can no longer act.
	stuck := time.AfterFunc(time.Duration(req.WallMs)*time.Millisecond+30*time.Second, func() { docker("kill", s.name) })
	defer stuck.Stop()
	var res proto.Response
	err := json.NewEncoder(s.in).Encode(req)
	if err == nil {
		err = s.out.Decode(&res)
	}
	if err != nil {
		s.cmd.Wait()
		if oom, _ := docker("inspect", "--format", "{{.State.OOMKilled}}", s.name); oom == "true" {
			return res, errOutOfMemory
		}
		return res, fmt.Errorf("sandbox stopped: %w: %s", err, strings.TrimSpace(s.log.String()))
	}
	if res.Error != "" {
		return res, errors.New(res.Error)
	}
	return res, nil
}

func (s *sandbox) close() {
	s.in.Close()
	docker("rm", "--force", s.name)
	s.cmd.Wait()
}

// removeLeftovers deletes containers from earlier runs of this worker that crashed.
func (w *worker) removeLeftovers() error {
	list, err := docker("ps", "--all", "--filter", "label=codearena.judge="+w.name, "--format", `{{.ID}} {{.Label "codearena.run"}}`)
	if err != nil {
		return err
	}
	for line := range strings.Lines(list) {
		if id, run, _ := strings.Cut(strings.TrimSpace(line), " "); run != w.run {
			if _, err := docker("rm", "--force", id); err != nil {
				return err
			}
		}
	}
	return nil
}

func docker(args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "docker", args...).CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("docker %s: %w: %s", args[0], err, out)
	}
	return strings.TrimSpace(string(out)), nil
}
