package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/livekit/protocol/livekit"
	lksdk "github.com/livekit/server-sdk-go/v2"
	"github.com/livekit/server-sdk-go/v2/pkg/samplebuilder"
	"github.com/pion/rtcp"
	"github.com/pion/rtp"
	"github.com/pion/rtp/codecs"
	"github.com/pion/webrtc/v4"
)

type manifest struct {
	Version   int         `json:"version"`
	Room      string      `json:"room"`
	StartedAt time.Time   `json:"started_at"`
	EndedAt   time.Time   `json:"ended_at"`
	Tracks    []track     `json:"tracks"`
	Events    []roomEvent `json:"events"`
	Errors    []string    `json:"errors,omitempty"`
}

type track struct {
	UserID        string    `json:"user_id"`
	DisplayName   string    `json:"display_name"`
	ParticipantID string    `json:"participant_id"`
	TrackID       string    `json:"track_id"`
	Channels      uint16    `json:"channels"`
	Segments      []segment `json:"segments"`
}

type segment struct {
	File            string `json:"file"`
	OffsetUS        int64  `json:"offset_us"`
	DurationUS      int64  `json:"duration_us"`
	Clock           string `json:"clock"`
	Boundary        string `json:"boundary"`
	DurationSamples int64  `json:"duration_samples"`
}

type roomEvent struct {
	OffsetUS      int64  `json:"offset_us"`
	Type          string `json:"type"`
	UserID        string `json:"user_id,omitempty"`
	DisplayName   string `json:"display_name,omitempty"`
	ParticipantID string `json:"participant_id,omitempty"`
	TrackID       string `json:"track_id,omitempty"`
}

type capture struct {
	dir       string
	started   time.Time
	mu        sync.Mutex
	closed    bool
	nextTrack int
	writers   sync.WaitGroup

	tracks []track
	events []roomEvent
	errors []string
	seen   map[string]bool
	active map[string]*trackWriter
	// Запись на паузе: звук никого не сохраняется, пока её не продолжат.
	paused bool
}

func newCapture(dir string, started time.Time) *capture {
	return &capture{
		dir: dir, started: started, tracks: []track{}, events: []roomEvent{},
		seen: make(map[string]bool), active: make(map[string]*trackWriter),
	}
}

func (c *capture) event(kind string, participant *lksdk.RemoteParticipant, publication lksdk.TrackPublication) {
	event := roomEvent{OffsetUS: time.Since(c.started).Microseconds(), Type: kind}
	if participant != nil {
		event.UserID, event.DisplayName, event.ParticipantID = participant.Identity(), participant.Name(), participant.SID()
	}
	if publication != nil {
		if publication.Source() != livekit.TrackSource_MICROPHONE {
			return
		}
		event.TrackID = publication.SID()
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return
	}
	if kind == "participant_entered" {
		if c.seen[event.ParticipantID] {
			return
		}
		c.seen[event.ParticipantID] = true
	}
	c.events = append(c.events, event)
}

// setPaused ставит запись на паузу или продолжает её: на паузе пакеты всех дорожек отбрасываются,
// после продолжения начинается новый фрагмент, привязанный ко времени прихода пакета.
func (c *capture) setPaused(paused bool) {
	c.mu.Lock()
	if c.closed || c.paused == paused {
		c.mu.Unlock()
		return
	}
	c.paused = paused
	writers := make([]*trackWriter, 0, len(c.active))
	for _, writer := range c.active {
		writers = append(writers, writer)
	}
	c.mu.Unlock()
	for _, writer := range writers {
		writer.setPaused(paused)
	}
	if paused {
		c.event("recording_paused", nil, nil)
	} else {
		c.event("recording_resumed", nil, nil)
	}
}

func (c *capture) failure(err error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.errors = append(c.errors, err.Error())
}

func (c *capture) subscribe(publication *lksdk.RemoteTrackPublication, _ *lksdk.RemoteParticipant) {
	if publication.Source() != livekit.TrackSource_MICROPHONE || publication.IsSubscribed() {
		return
	}
	if err := publication.SetSubscribed(true); err != nil {
		c.failure(fmt.Errorf("subscribe to %s: %w", publication.SID(), err))
	}
}

func (c *capture) startTrack(remote *webrtc.TrackRemote, pub *lksdk.RemoteTrackPublication, participant *lksdk.RemoteParticipant) {
	if pub.Source() != livekit.TrackSource_MICROPHONE {
		return
	}
	codec := remote.Codec()
	if !strings.EqualFold(codec.MimeType, webrtc.MimeTypeOpus) || codec.ClockRate != opusClock || (codec.Channels != 1 && codec.Channels != 2) {
		c.failure(fmt.Errorf("unsupported microphone format on track %s", pub.SID()))
		return
	}
	c.event("participant_entered", participant, nil)
	c.event("track_started", participant, pub)
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return
	}
	c.nextTrack++
	writer := &trackWriter{
		dir: c.dir, started: c.started, ordinal: c.nextTrack,
		muted: pub.IsMuted(), paused: c.paused,
		info: track{
			UserID: participant.Identity(), DisplayName: participant.Name(), ParticipantID: participant.SID(),
			TrackID: pub.SID(), Channels: codec.Channels, Segments: []segment{},
		},
	}
	c.active[pub.SID()] = writer
	c.writers.Add(1)
	c.mu.Unlock()

	pub.OnRTCP(func(packet rtcp.Packet) {
		report, ok := packet.(*rtcp.SenderReport)
		if ok && report.SSRC == uint32(remote.SSRC()) && report.NTPTime != 0 {
			writer.addReport(senderReport{at: fromNTP(report.NTPTime), rtp: report.RTPTime, received: time.Now()})
		}
	})
	go func() {
		defer c.writers.Done()
		if err := writer.read(remote); err != nil {
			c.failure(fmt.Errorf("record track %s: %w", pub.SID(), err))
		}
		info := writer.finish()
		c.mu.Lock()
		if c.active[pub.SID()] == writer {
			delete(c.active, pub.SID())
		}
		c.tracks = append(c.tracks, info)
		c.mu.Unlock()
	}()
}

func (c *capture) mute(publication lksdk.TrackPublication, participant lksdk.Participant, muted bool) {
	peer, ok := participant.(*lksdk.RemoteParticipant)
	if !ok || publication.Source() != livekit.TrackSource_MICROPHONE {
		return
	}
	c.mu.Lock()
	writer := c.active[publication.SID()]
	c.mu.Unlock()
	if writer != nil {
		writer.setMuted(muted)
	}
	if muted {
		c.event("track_muted", peer, publication)
	} else {
		c.event("track_unmuted", peer, publication)
	}
}

func captureRoom(ctx context.Context, url, token string, c *capture, ready func()) (manifest, error) {
	callback := lksdk.NewRoomCallback()
	stopped := make(chan struct{})
	var disconnectOnce sync.Once
	callback.OnDisconnected = func() { disconnectOnce.Do(func() { close(stopped) }) }
	callback.OnReconnecting = func() { c.event("recorder_reconnecting", nil, nil) }
	callback.OnReconnected = func() { c.event("recorder_reconnected", nil, nil) }
	callback.OnParticipantConnected = func(p *lksdk.RemoteParticipant) { c.event("participant_entered", p, nil) }
	callback.OnParticipantDisconnected = func(p *lksdk.RemoteParticipant) { c.event("participant_left", p, nil) }
	callback.OnTrackPublished = c.subscribe
	callback.OnTrackSubscribed = c.startTrack
	callback.OnTrackMuted = func(p lksdk.TrackPublication, participant lksdk.Participant) {
		c.mute(p, participant, true)
	}
	callback.OnTrackUnmuted = func(p lksdk.TrackPublication, participant lksdk.Participant) {
		c.mute(p, participant, false)
	}
	callback.OnTrackUnsubscribed = func(_ *webrtc.TrackRemote, p *lksdk.RemoteTrackPublication, peer *lksdk.RemoteParticipant) {
		c.event("track_ended", peer, p)
	}
	room, err := lksdk.ConnectToRoomWithToken(url, token, callback, lksdk.WithAutoSubscribe(false))
	if err != nil {
		return manifest{}, fmt.Errorf("join LiveKit room: %w", err)
	}
	for _, participant := range room.GetRemoteParticipants() {
		c.event("participant_entered", participant, nil)
		for _, publication := range participant.TrackPublications() {
			if remote, ok := publication.(*lksdk.RemoteTrackPublication); ok {
				c.subscribe(remote, participant)
			}
		}
	}
	if ready != nil {
		ready()
	}
	select {
	case <-ctx.Done():
	case <-stopped:
		c.failure(errors.New("LiveKit disconnected before recording stopped"))
	}
	c.mu.Lock()
	c.closed = true
	c.mu.Unlock()
	ended := time.Now()
	room.Disconnect()
	c.writers.Wait()
	c.mu.Lock()
	defer c.mu.Unlock()
	sort.Slice(c.events, func(i, j int) bool { return c.events[i].OffsetUS < c.events[j].OffsetUS })
	sort.Slice(c.tracks, func(i, j int) bool {
		a, b := c.tracks[i], c.tracks[j]
		if a.UserID != b.UserID {
			return a.UserID < b.UserID
		}
		if a.TrackID != b.TrackID {
			return a.TrackID < b.TrackID
		}
		return len(a.Segments) > 0 && (len(b.Segments) == 0 || a.Segments[0].OffsetUS < b.Segments[0].OffsetUS)
	})
	return manifest{
		Version: 1, Room: room.Name(), StartedAt: c.started.UTC(), EndedAt: ended.UTC(),
		Tracks: c.tracks, Events: c.events, Errors: c.errors,
	}, nil
}

func writeManifest(dir string, value manifest) error {
	data, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	stage := filepath.Join(dir, "manifest.json.part")
	if err := os.WriteFile(stage, append(data, '\n'), 0o600); err != nil {
		return err
	}
	return os.Rename(stage, filepath.Join(dir, "manifest.json"))
}

type recordedSegment struct {
	segment
	startRTP uint32
	arrival  time.Time
	epoch    uint32
}

type packetArrival struct {
	sequence uint16
	at       time.Time
	// muted — микрофон выключен или запись на паузе: пакет не сохраняется.
	muted bool
	epoch uint32
	// Почему началась эпоха: микрофон включили или запись продолжили.
	resumed string
}

type trackWriter struct {
	dir      string
	ordinal  int
	started  time.Time
	info     track
	segments []recordedSegment

	file        *os.File
	ogg         *oggStream
	nextRTP     uint32
	previousRTP uint32
	mediaEpoch  uint32

	mu      sync.Mutex
	reports []senderReport
	muted   bool
	paused  bool
	epoch   uint32
	resumed string
}

// silence меняет состояние «не сохранять»; когда звук снова сохраняется, начинается новая эпоха.
func (w *trackWriter) silence(change func(), reason string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	before := w.muted || w.paused
	change()
	if before && !(w.muted || w.paused) {
		w.epoch++
		w.resumed = reason
	}
}

func (w *trackWriter) setMuted(muted bool) {
	w.silence(func() { w.muted = muted }, "microphone_resumed")
}

func (w *trackWriter) setPaused(paused bool) {
	w.silence(func() { w.paused = paused }, "recording_resumed")
}

func (w *trackWriter) received(sequence uint16) packetArrival {
	w.mu.Lock()
	defer w.mu.Unlock()
	return packetArrival{sequence: sequence, at: time.Now(), muted: w.muted || w.paused, epoch: w.epoch, resumed: w.resumed}
}

func (w *trackWriter) addReport(report senderReport) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if len(w.reports) < 7200 {
		w.reports = append(w.reports, report)
	}
}

func (w *trackWriter) begin(packet *rtp.Packet, arrival packetArrival, boundary string) error {
	name := fmt.Sprintf("track-%03d-%04d.ogg", w.ordinal, len(w.segments)+1)
	file, err := os.OpenFile(filepath.Join(w.dir, name+".part"), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	writer, err := newOggStream(file, w.info.Channels)
	if err != nil {
		file.Close()
		return err
	}
	w.file, w.ogg = file, writer
	w.mediaEpoch = arrival.epoch
	w.segments = append(w.segments, recordedSegment{
		segment: segment{File: name, Boundary: boundary}, startRTP: packet.Timestamp, arrival: arrival.at, epoch: arrival.epoch,
	})
	return nil
}

func (w *trackWriter) seal() error {
	if w.file == nil {
		return nil
	}
	file := w.file
	err := errors.Join(w.ogg.close(), file.Close())
	w.file, w.ogg = nil, nil
	name := w.segments[len(w.segments)-1].File
	if err == nil {
		err = os.Rename(file.Name(), filepath.Join(w.dir, name))
	}
	if err != nil {
		w.segments = w.segments[:len(w.segments)-1]
	}
	return err
}

func (w *trackWriter) write(packet *rtp.Packet, arrival packetArrival) error {
	if arrival.muted {
		return nil
	}
	samples, err := opusSamples(packet.Payload)
	if err != nil {
		return nil // a bad packet creates a gap if a valid packet follows it
	}
	if w.file == nil {
		if err := w.begin(packet, arrival, "track_started"); err != nil {
			return err
		}
	} else {
		newEpoch := arrival.epoch != w.mediaEpoch
		if !newEpoch && int32(packet.Timestamp-w.previousRTP) <= 0 {
			return nil // late or repeated packet
		}
		// The SFU can nudge RTP timestamps by a few samples to correct its clock.
		// Treat larger discontinuities as gaps, retaining short corrections in one file.
		const tolerance = opusClock * 2 / 1000
		delta := int32(packet.Timestamp - w.nextRTP)
		if newEpoch || delta < -tolerance || delta > tolerance {
			boundary := "rtp_gap"
			if newEpoch {
				boundary = arrival.resumed
				if boundary == "" {
					boundary = "microphone_resumed"
				}
			}
			if err := w.seal(); err != nil {
				return err
			}
			if err := w.begin(packet, arrival, boundary); err != nil {
				return err
			}
		}
	}
	if err := w.ogg.packet(packet.Payload, samples); err != nil {
		w.file.Close()
		w.file, w.ogg = nil, nil
		w.segments = w.segments[:len(w.segments)-1]
		return err
	}
	w.previousRTP, w.nextRTP = packet.Timestamp, packet.Timestamp+uint32(samples)
	w.segments[len(w.segments)-1].DurationSamples += samples
	return nil
}

func (w *trackWriter) read(remote *webrtc.TrackRemote) (err error) {
	defer func() { err = errors.Join(err, w.seal()) }()
	reorder := samplebuilder.New(12, &codecs.OpusPacket{}, opusClock)
	var arrivals [64]packetArrival
	var lastArrival packetArrival
	write := func(packets []*rtp.Packet) error {
		for _, packet := range packets {
			at := arrivals[packet.SequenceNumber%uint16(len(arrivals))]
			if at.at.IsZero() || at.sequence != packet.SequenceNumber {
				at = lastArrival
			}
			if err := w.write(packet, at); err != nil {
				return err
			}
		}
		return nil
	}
	for {
		packet, _, err := remote.ReadRTP()
		if err != nil {
			if errors.Is(err, io.EOF) {
				err = nil
			}
			return errors.Join(err, write(reorder.ForcePopPackets()))
		}
		lastArrival = w.received(packet.SequenceNumber)
		arrivals[packet.SequenceNumber%uint16(len(arrivals))] = lastArrival
		reorder.Push(packet)
		if err := write(reorder.PopPackets()); err != nil {
			return err
		}
	}
}

func (w *trackWriter) finish() track {
	w.mu.Lock()
	defer w.mu.Unlock()
	if len(w.segments) == 0 {
		return w.info
	}
	first := w.segments[0]
	offset, clock := segmentOffset(w.started, first.arrival, first.startRTP, w.reports)
	var previousEnd int64
	for _, recorded := range w.segments {
		if recorded.epoch != first.epoch {
			// LiveKit can splice the RTP clock on unmute. The receiver clock
			// reanchors this epoch so that the mute interval is retained.
			first = recorded
			offset, clock = max(previousEnd, first.arrival.Sub(w.started).Microseconds()), "packet_arrival"
		}
		rtpOffset := offset + sampleTime(int64(int32(recorded.startRTP-first.startRTP))).Microseconds()
		recorded.OffsetUS = max(previousEnd, rtpOffset)
		recorded.Clock = clock
		recorded.DurationUS = sampleTime(recorded.DurationSamples).Microseconds()
		previousEnd = recorded.OffsetUS + recorded.DurationUS
		w.info.Segments = append(w.info.Segments, recorded.segment)
	}
	return w.info
}
