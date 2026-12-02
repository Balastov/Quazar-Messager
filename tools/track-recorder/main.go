package main

import (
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
	managed := flag.Bool("managed", false, "signal readiness and stop when the supervisor closes stdin")
	startedAt := flag.String("started-at", "", "recording timeline start (RFC3339)")
	flag.Parse()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if *managed {
		go func() {
			_, _ = io.Copy(io.Discard, os.Stdin)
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
	if err := run(ctx, *url, os.Getenv("QUAZAR_TRACK_TOKEN"), *dir, *duration, *managed, started); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(ctx context.Context, url, token, dir string, duration time.Duration, managed bool, started time.Time) error {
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
	result, err := captureRoom(ctx, url, token, newCapture(dir, started), ready)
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
