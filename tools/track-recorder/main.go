package main

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"
)

func main() {
	url := flag.String("url", "ws://127.0.0.1:7880", "LiveKit signaling URL")
	dir := flag.String("dir", "", "new private output directory")
	duration := flag.Duration("duration", 30*time.Minute, "maximum capture duration")
	managed := flag.Bool("managed", false, "signal readiness, pause/resume on \"pause\"/\"resume\" lines, stop when the supervisor closes stdin")
	startedAt := flag.String("started-at", "", "recording timeline start (RFC3339)")
	flag.Parse()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	var pauses chan bool
	if *managed {
		pauses = make(chan bool, 16)
		go func() {
			readControl(os.Stdin, pauses)
			stop()
		}()
	}
	started := time.Now()
	if *startedAt != "" {
		wall, err := time.Parse(time.RFC3339Nano, *startedAt)
		if err != nil {
			fmt.Fprintln(os.Stderr, "invalid -started-at")
			os.Exit(1)
		}
		started = started.Add(wall.Sub(started))
	}
	if err := run(ctx, *url, os.Getenv("QUAZAR_TRACK_TOKEN"), *dir, *duration, *managed, started, pauses); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

// readControl читает команды супервизора: «pause» и «resume» по строке; конец ввода — остановка.
func readControl(input io.Reader, pauses chan<- bool) {
	scanner := bufio.NewScanner(input)
	for scanner.Scan() {
		switch scanner.Text() {
		case "pause":
			pauses <- true
		case "resume":
			pauses <- false
		}
	}
}

func run(ctx context.Context, url, token, dir string, duration time.Duration, managed bool, started time.Time, pauses <-chan bool) error {
	if url == "" || token == "" || dir == "" {
		return errors.New("provide a LiveKit URL, QUAZAR_TRACK_TOKEN and -dir")
	}
	if duration <= 0 || duration > 4*time.Hour {
		return errors.New("duration must be positive and at most four hours")
	}
	if err := os.Mkdir(dir, 0o700); err != nil {
		return fmt.Errorf("create recording directory: %w", err)
	}
	ctx, cancel := context.WithTimeout(ctx, duration)
	defer cancel()
	var ready func()
	if managed {
		ready = func() {
			if err := os.WriteFile(filepath.Join(dir, "ready"), nil, 0o600); err != nil {
				cancel()
			}
		}
	}
	c := newCapture(dir, started)
	if pauses != nil {
		go func() {
			for {
				select {
				case paused := <-pauses:
					c.setPaused(paused)
				case <-ctx.Done():
					return
				}
			}
		}()
	}
	result, err := captureRoom(ctx, url, token, c, ready)
	if err != nil {
		return err
	}
	if err := writeManifest(dir, result); err != nil {
		return err
	}
	if len(result.Errors) > 0 {
		return errors.New("recording incomplete; see manifest.json")
	}
	return nil
}
