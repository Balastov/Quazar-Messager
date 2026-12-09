package main

import (
	"bytes"
	"encoding/binary"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/pion/rtp"
)

var testOpus = []byte{0xf8, 0xff, 0xfe}

func TestOpusTOCDuration(t *testing.T) {
	for _, test := range []struct {
		packet []byte
		want   int64
	}{
		{testOpus, 960}, {[]byte{0x80}, 120}, {[]byte{0x18}, 2880},
		{[]byte{0x19}, 5760}, {[]byte{0x83, 48}, 5760},
		{nil, 0}, {[]byte{0x83}, 0}, {[]byte{0x83, 0}, 0}, {[]byte{0x83, 49}, 0},
	} {
		got, err := opusSamples(test.packet)
		if got != test.want || (err != nil) != (test.want == 0) {
			t.Fatalf("opusSamples(%x) = %d, %v; want %d", test.packet, got, err, test.want)
		}
	}
}

func TestSegmentsKeepRTPGapAcrossWrap(t *testing.T) {
	started := time.Unix(1_800_000_000, 0)
	w := trackWriter{dir: t.TempDir(), started: started, ordinal: 1, info: track{Channels: 1}}
	first := ^uint32(0) - 500
	w.addReport(senderReport{at: started.Add(time.Second), rtp: first, received: started.Add(1100 * time.Millisecond)})
	for _, delta := range []uint32{0, 960, 960, 4800, 5760} {
		pkt := &rtp.Packet{Header: rtp.Header{Timestamp: first + delta}, Payload: testOpus}
		if err := w.write(pkt, packetArrival{at: started.Add(1100*time.Millisecond + sampleTime(int64(delta)))}); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.seal(); err != nil {
		t.Fatal(err)
	}
	segments := w.finish().Segments
	if len(segments) != 2 || segments[0].OffsetUS != 1_000_000 || segments[1].OffsetUS != 1_100_000 {
		t.Fatalf("bad offsets: %+v", segments)
	}
	for i, item := range segments {
		if item.DurationUS != 40_000 || item.Clock != "rtcp_sender_report" {
			t.Fatalf("unexpected segment: %+v", item)
		}
		verifyOgg(t, filepath.Join(w.dir, item.File), item.DurationSamples, false)
		if i == 1 && item.Boundary != "rtp_gap" {
			t.Fatalf("missing gap: %+v", item)
		}
	}
}

func TestArrivalFallbackRejectsUnrelatedSenderClock(t *testing.T) {
	start := time.Unix(1_800_000_000, 0)
	arrival := start.Add(3 * time.Second)
	offset, method := segmentOffset(start, arrival, 10, []senderReport{{at: start, rtp: 10, received: arrival}})
	if offset != 3_000_000 || method != "packet_arrival" {
		t.Fatalf("unexpected offset %d (%s)", offset, method)
	}
}

func TestUnmutePreservesSilenceWhenSFUSplicesRTP(t *testing.T) {
	started := time.Unix(1_800_000_000, 0)
	w := trackWriter{dir: t.TempDir(), started: started, ordinal: 1, info: track{Channels: 1}}
	for i, arrived := range []packetArrival{
		{at: started.Add(time.Second)},
		{at: started.Add(1020 * time.Millisecond), muted: true},
		{at: started.Add(1500 * time.Millisecond), epoch: 1},
	} {
		pkt := &rtp.Packet{Header: rtp.Header{Timestamp: uint32(i * 960)}, Payload: testOpus}
		if err := w.write(pkt, arrived); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.seal(); err != nil {
		t.Fatal(err)
	}
	parts := w.finish().Segments
	if len(parts) != 2 || parts[0].DurationSamples != 960 || parts[1].OffsetUS != 1_500_000 ||
		parts[1].Boundary != "microphone_resumed" {
		t.Fatalf("mute interval was compressed: %+v", parts)
	}
}

func TestPauseDropsAudioAndResumesInANewSegment(t *testing.T) {
	started := time.Unix(1_800_000_000, 0)
	w := trackWriter{dir: t.TempDir(), started: started, ordinal: 1, info: track{Channels: 1}}
	write := func(i int, at time.Duration) {
		t.Helper()
		arrival := w.received(uint16(i))
		arrival.at = started.Add(at)
		pkt := &rtp.Packet{Header: rtp.Header{Timestamp: uint32(i * 960)}, Payload: testOpus}
		if err := w.write(pkt, arrival); err != nil {
			t.Fatal(err)
		}
	}
	write(0, time.Second)
	w.setPaused(true)
	write(1, 1020*time.Millisecond) // на паузе — не сохраняется
	write(2, 1040*time.Millisecond)
	// Микрофон выключили и включили на паузе — запись всё ещё на паузе.
	w.setMuted(true)
	w.setMuted(false)
	write(3, 1060*time.Millisecond)
	w.setPaused(false)
	write(4, 5*time.Second)
	if err := w.seal(); err != nil {
		t.Fatal(err)
	}
	parts := w.finish().Segments
	if len(parts) != 2 || parts[0].DurationSamples != 960 || parts[1].DurationSamples != 960 ||
		parts[1].OffsetUS != 5_000_000 || parts[1].Boundary != "recording_resumed" {
		t.Fatalf("pause was not cut out: %+v", parts)
	}
}

func TestPausedCaptureStartsNewTracksPaused(t *testing.T) {
	c := newCapture(t.TempDir(), time.Now())
	writer := &trackWriter{}
	c.active["TR_1"] = writer
	c.setPaused(true)
	c.setPaused(true)
	if !writer.received(1).muted || len(c.events) != 1 || c.events[0].Type != "recording_paused" {
		t.Fatalf("pause not applied: %+v", c.events)
	}
	c.setPaused(false)
	if arrival := writer.received(2); arrival.muted || arrival.resumed != "recording_resumed" {
		t.Fatalf("resume not applied: %+v", arrival)
	}
	if len(c.events) != 2 || c.events[1].Type != "recording_resumed" {
		t.Fatalf("missing events: %+v", c.events)
	}
}

func TestControlLines(t *testing.T) {
	pauses := make(chan bool, 4)
	readControl(strings.NewReader("pause\nnoise\nresume\n"), pauses)
	close(pauses)
	var got []bool
	for paused := range pauses {
		got = append(got, paused)
	}
	if len(got) != 2 || !got[0] || got[1] {
		t.Fatalf("control lines: %v", got)
	}
}

func verifyOgg(t *testing.T, path string, samples int64, allowSFUSilence bool) {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	stream := bytes.NewReader(raw)
	var final uint64
	var count int
	for stream.Len() > 0 {
		header := make([]byte, 27)
		if _, err := io.ReadFull(stream, header); err != nil || string(header[:4]) != "OggS" {
			t.Fatalf("invalid Ogg header: %v", err)
		}
		lacing := make([]byte, header[26])
		if _, err := io.ReadFull(stream, lacing); err != nil {
			t.Fatal(err)
		}
		var length int
		for _, lace := range lacing {
			length += int(lace)
		}
		payload := make([]byte, length)
		if _, err := io.ReadFull(stream, payload); err != nil {
			t.Fatal(err)
		}
		crc := binary.LittleEndian.Uint32(header[22:])
		clear(header[22:26])
		if oggCRC(oggCRC(oggCRC(0, header), lacing), payload) != crc {
			t.Fatal("invalid Ogg checksum")
		}
		switch {
		case count == 0:
			if string(payload[:8]) != "OpusHead" || binary.LittleEndian.Uint16(payload[10:]) != 0 {
				t.Fatal("expected Opus without skipped samples")
			}
		case count == 1:
			if string(payload[:8]) != "OpusTags" {
				t.Fatal("missing OpusTags")
			}
		case header[5] == 4:
			final = binary.LittleEndian.Uint64(header[6:])
		default:
			// LiveKit may insert its own zero-filled Opus silence while forwarding.
			sfuSilence := allowSFUSilence && bytes.HasPrefix(payload, testOpus) &&
				len(bytes.Trim(payload[len(testOpus):], "\x00")) == 0
			if !bytes.Equal(payload, testOpus) && !sfuSilence {
				t.Fatalf("payload changed: %x", payload)
			}
		}
		count++
	}
	if count != int(samples/960)+3 || final != uint64(samples) {
		t.Fatalf("got %d pages and %d samples, want %d samples", count, final, samples)
	}
}

func verifyDecoder(t *testing.T, ffmpeg, filename string, samples int64) {
	t.Helper()
	decoded, err := exec.Command(ffmpeg, "-nostdin", "-v", "error", "-i", filename, "-f", "s16le", "-ac", "1", "-ar", "48000", "pipe:1").Output()
	if err != nil {
		t.Fatalf("FFmpeg could not decode %s: %v", filename, err)
	}
	if int64(len(decoded)) != samples*2 {
		t.Fatalf("decoded %d samples from %s; expected %d", len(decoded)/2, filename, samples)
	}
}
