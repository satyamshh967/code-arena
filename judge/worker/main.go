// Worker takes jobs from the API and judges them. It needs no database password and no open port.
package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	idleWait = 250 * time.Millisecond
	maxWait  = time.Minute
)

var errLeaseLost = errors.New("another attempt owns this job")

type worker struct {
	name, runtime, api, token string
	run                       string // different every time the worker starts
	http                      http.Client
}

func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))
	slots, err := strconv.Atoi(os.Getenv("JUDGE_SLOTS"))
	w := &worker{
		name: os.Getenv("JUDGE_NAME"), runtime: os.Getenv("JUDGE_RUNTIME"),
		api: strings.TrimRight(os.Getenv("API_URL"), "/"), token: os.Getenv("JUDGE_TOKEN"),
		run:  rand.Text(),
		http: http.Client{Timeout: 15 * time.Second},
	}
	if err != nil || slots < 1 || w.name == "" || w.runtime == "" || w.api == "" || w.token == "" {
		slog.Error("set JUDGE_NAME, JUDGE_RUNTIME, JUDGE_SLOTS, API_URL and JUDGE_TOKEN")
		os.Exit(1)
	}
	if err := w.removeLeftovers(); err != nil {
		slog.Error("Docker is not usable", "error", err)
		os.Exit(1)
	}

	// On a stop signal, take no new jobs and finish the current ones.
	stopping, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	slog.Info("judge started", "name", w.name, "runtime", w.runtime, "slots", slots)
	// Not only at the start: Docker may still be creating a container for a worker that just died.
	go func() {
		for range time.Tick(10 * time.Second) {
			if err := w.removeLeftovers(); err != nil {
				slog.Error("could not remove old containers", "error", err)
			}
		}
	}()
	var wg sync.WaitGroup
	for range slots {
		wg.Go(func() { w.loop(stopping) })
	}
	wg.Wait()
}

func (w *worker) loop(stopping context.Context) {
	failures := 0
	for stopping.Err() == nil {
		var j job
		wait := idleWait
		found, err := w.post(stopping, "/api/judge/claims", struct{}{}, &j)
		switch {
		case err != nil:
			if stopping.Err() == nil {
				slog.Error("could not ask for a job", "error", err)
			}
			wait = 2 * time.Second
		case found && w.handle(j):
			failures = 0
			continue
		case found:
			// Taking job after job while Docker is broken would use up all their attempts.
			failures++
			wait = min(2*time.Second<<min(failures-1, 5), maxWait)
		}
		for {
			select {
			case <-stopping.Done():
				return
			case <-time.After(wait):
			}
			if failures == 0 {
				break
			}
			if _, err := docker("version"); err == nil {
				break
			}
			slog.Error("waiting for Docker")
		}
	}
}

// handle reports false if the judge failed, whatever the submission did.
func (w *worker) handle(j job) bool {
	log := slog.With("judging", j.ID, "attempt", j.Attempt, "language", j.Language)
	start := time.Now()
	ctx, cancel := context.WithCancelCause(context.Background())
	defer cancel(nil)
	go w.keepLease(ctx, cancel, j)

	r, err := w.judge(ctx, j)
	if err != nil {
		// Report nothing. The lease runs out and the job is tried again.
		log.Error("judging failed", "error", err, "cause", context.Cause(ctx))
		return errors.Is(context.Cause(ctx), errLeaseLost)
	}
	for {
		_, err = w.post(ctx, "/api/judge/jobs/"+j.ID+"/result", r, nil)
		if err == nil {
			log.Info("judged", "verdict", r.Verdict, "cpuMs", r.CPUMs, "memoryKb", r.MemoryKB, "tookMs", time.Since(start).Milliseconds())
			return true
		}
		log.Error("could not report the verdict", "error", err)
		if errors.Is(err, errLeaseLost) || ctx.Err() != nil || time.Since(start) > 10*time.Minute {
			return true
		}
		time.Sleep(time.Second)
	}
}

// keepLease renews until the job ends. If another attempt took the job, it stops this one.
func (w *worker) keepLease(ctx context.Context, cancel context.CancelCauseFunc, j job) {
	tick := time.NewTicker(time.Duration(j.LeaseSeconds) * time.Second / 3)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			_, err := w.post(ctx, "/api/judge/jobs/"+j.ID+"/lease", map[string]int{"attempt": j.Attempt}, nil)
			if errors.Is(err, errLeaseLost) {
				cancel(err)
				return
			}
		}
	}
}

// post reports false when the API has nothing to send back.
func (w *worker) post(ctx context.Context, path string, body, into any) (bool, error) {
	b, err := json.Marshal(body)
	if err != nil {
		return false, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, w.api+path, bytes.NewReader(b))
	if err != nil {
		return false, err
	}
	req.Header.Set("Authorization", "Bearer "+w.token)
	req.Header.Set("Content-Type", "application/json")
	res, err := w.http.Do(req)
	if err != nil {
		return false, err
	}
	defer res.Body.Close()
	switch {
	case res.StatusCode == http.StatusNoContent:
		return false, nil
	case res.StatusCode == http.StatusConflict:
		return false, errLeaseLost
	case res.StatusCode != http.StatusOK:
		return false, fmt.Errorf("%s answered %s", path, res.Status)
	}
	return true, json.NewDecoder(res.Body).Decode(into)
}
