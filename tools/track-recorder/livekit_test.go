package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/livekit/protocol/auth"
	"github.com/livekit/protocol/livekit"
	lksdk "github.com/livekit/server-sdk-go/v2"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
)

func TestLiveKitMeeting(t *testing.T) {
	url := os.Getenv("QUAZAR_TRACK_TEST_URL")
	if url == "" {
		t.Skip("set QUAZAR_TRACK_TEST_URL to a local LiveKit instance")
	}
	roomName := fmt.Sprintf("quazar-track-test-%d", time.Now().UnixNano())
	token := func(id string, publish bool) string {
		t.Helper()
		subscribe := !publish
		grant := &auth.VideoGrant{
			RoomJoin: true, Room: roomName, CanPublish: &publish, CanSubscribe: &subscribe,
		}
		signed, err := auth.NewAccessToken("devkey", "secret").SetIdentity(id).SetName("Тест " + id).
			SetVideoGrant(grant).SetValidFor(5 * time.Minute).ToJWT()
		if err != nil {
			t.Fatal(err)
		}
		return signed
	}
	dir := t.TempDir()
	c := newCapture(dir, time.Now())
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	t.Cleanup(cancel)
	ready := make(chan struct{})
	type result struct {
		value manifest
		err   error
	}
	done := make(chan result, 1)
	recorderToken := token("recorder", false)
	go func() {
		value, err := captureRoom(ctx, url, recorderToken, c, func() { close(ready) })
		done <- result{value, err}
	}()
	select {
	case <-ready:
	case failed := <-done:
		t.Fatalf("recorder failed: %v", failed.err)
	case <-ctx.Done():
		t.Fatal("recorder did not join")
	}

	start := func(id string) *publisher {
		room, err := lksdk.ConnectToRoomWithToken(url, token(id, true), lksdk.NewRoomCallback(), lksdk.WithAutoSubscribe(false))
		if err != nil {
			t.Fatal(err)
		}
		p := &publisher{room: room}
		t.Cleanup(p.close)
		p.start(t, livekit.TrackSource_MICROPHONE)
		return p
	}
	a := start("alice")
	time.Sleep(400 * time.Millisecond)
	b := start("bob")
	b.start(t, livekit.TrackSource_SCREEN_SHARE_AUDIO)
	time.Sleep(350 * time.Millisecond)
	c1 := start("carol")
	time.Sleep(450 * time.Millisecond)
	a.muted.Store(true)
	a.mic.SetMuted(true)
	time.Sleep(500 * time.Millisecond)
	a.mic.SetMuted(false)
	a.muted.Store(false)
	c1.close()
	time.Sleep(350 * time.Millisecond)
	c2 := start("carol")
	time.Sleep(1800 * time.Millisecond)
	cancel()

	var value manifest
	select {
	case recorded := <-done:
		if recorded.err != nil {
			t.Fatal(recorded.err)
		}
		value = recorded.value
	case <-time.After(5 * time.Second):
		t.Fatal("recorder did not finish")
	}
	if len(value.Errors) != 0 || len(value.Tracks) != 4 {
		t.Fatalf("expected four microphone subscriptions and no errors; errors=%v tracks=%+v", value.Errors, value.Tracks)
	}
	if err := writeManifest(dir, value); err != nil {
		t.Fatal(err)
	}
	byUser := make(map[string][]track)
	for _, item := range value.Tracks {
		if item.DisplayName != "Тест "+item.UserID || len(item.Segments) == 0 {
			t.Fatalf("wrong track identity or missing audio: %+v", item)
		}
		byUser[item.UserID] = append(byUser[item.UserID], item)
		for _, part := range item.Segments {
			verifyOgg(t, filepath.Join(dir, part.File), part.DurationSamples, true)
			if probe := os.Getenv("QUAZAR_TRACK_TEST_FFMPEG"); probe != "" {
				verifyDecoder(t, probe, filepath.Join(dir, part.File), part.DurationSamples)
			}
		}
	}
	alice, bob, carol := byUser["alice"], byUser["bob"], byUser["carol"]
	if len(alice) != 1 || len(bob) != 1 || len(carol) != 2 || carol[0].ParticipantID == carol[1].ParticipantID {
		t.Fatalf("unexpected track mapping %+v", byUser)
	}
	if carol[0].Segments[0].OffsetUS > carol[1].Segments[0].OffsetUS {
		carol[0], carol[1] = carol[1], carol[0]
	}
	for i, entry := range []struct {
		tr track
		p  *publisher
	}{{alice[0], a}, {bob[0], b}, {carol[0], c1}, {carol[1], c2}} {
		first := entry.tr.Segments[0]
		expected := time.Unix(0, entry.p.started.Load()).Sub(value.StartedAt)
		delta := time.Duration(first.OffsetUS)*time.Microsecond - expected
		t.Logf("%s connection %d start error %s (%s)", entry.tr.UserID, i+1, delta.Round(time.Millisecond), first.Clock)
		if delta.Abs() > 250*time.Millisecond {
			t.Fatalf("start of %s is %s off on loopback", entry.tr.UserID, delta)
		}
	}
	for _, eventType := range []string{"track_muted", "track_unmuted", "participant_left"} {
		found := false
		for _, event := range value.Events {
			found = found || event.Type == eventType
		}
		if !found {
			t.Errorf("missing event %q", eventType)
		}
	}
	gap := false
	for i, part := range alice[0].Segments {
		if i > 0 {
			previous := alice[0].Segments[i-1]
			gap = gap || part.OffsetUS-previous.OffsetUS-previous.DurationUS > 300_000
		}
	}
	if !gap {
		t.Fatalf("mute interval was lost: %+v", alice[0].Segments)
	}
	bobFirst := bob[0].Segments[0]
	aliceFirst := alice[0].Segments[0]
	if bobFirst.OffsetUS <= aliceFirst.OffsetUS || bobFirst.OffsetUS >= aliceFirst.OffsetUS+aliceFirst.DurationUS {
		t.Fatal("late entry and overlap were not preserved")
	}
	t.Logf("captured %d microphone subscriptions, %d events, reconnect and gap included", len(value.Tracks), len(value.Events))
}

type publisher struct {
	room    *lksdk.Room
	mic     *lksdk.LocalTrackPublication
	started atomic.Int64
	muted   atomic.Bool
	stop    []chan struct{}
	wg      sync.WaitGroup
	once    sync.Once
}

func (p *publisher) start(t *testing.T, source livekit.TrackSource) {
	t.Helper()
	local, err := webrtc.NewTrackLocalStaticRTP(
		webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus, ClockRate: opusClock, Channels: 2},
		source.String(), "synthetic",
	)
	if err != nil {
		t.Fatal(err)
	}
	publication, err := p.room.LocalParticipant.PublishTrack(local, &lksdk.TrackPublicationOptions{Source: source})
	if err != nil {
		t.Fatal(err)
	}
	mic := source == livekit.TrackSource_MICROPHONE
	if mic {
		p.mic = publication
	}
	done := make(chan struct{})
	p.stop = append(p.stop, done)
	p.wg.Add(1)
	go func() {
		defer p.wg.Done()
		ticker := time.NewTicker(20 * time.Millisecond)
		defer ticker.Stop()
		// Prime the subscription and send frames on a stable RTP clock.
		var first time.Time
		var seq uint16
		for {
			select {
			case <-done:
				return
			case now := <-ticker.C:
				if first.IsZero() {
					first = now
					if mic {
						p.started.Store(now.UnixNano())
					}
				}
				if !mic || !p.muted.Load() {
					elapsed := uint32((now.Sub(first) + 10*time.Millisecond) / (20 * time.Millisecond))
					_ = local.WriteRTP(&rtp.Packet{
						Header:  rtp.Header{Version: 2, SequenceNumber: seq, Timestamp: elapsed * 960},
						Payload: testOpus,
					})
					seq++
				}
			}
		}
	}()
}

func (p *publisher) close() {
	p.once.Do(func() {
		for _, done := range p.stop {
			close(done)
		}
		p.wg.Wait()
		p.room.Disconnect()
	})
}
