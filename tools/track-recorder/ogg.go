package main

import (
	"bufio"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"io"
)

// Opus RTP always uses a 48 kHz media clock, regardless of the encoder bandwidth.
const opusClock = 48_000

// opusSamples reads the Opus TOC and returns the packet duration on the RTP clock (RFC 6716 §3.1).
func opusSamples(payload []byte) (int64, error) {
	if len(payload) == 0 {
		return 0, errors.New("empty Opus packet")
	}
	config := payload[0] >> 3
	var samples int64
	switch {
	case config < 12:
		samples = [...]int64{480, 960, 1920, 2880}[config%4]
	case config < 16:
		samples = [...]int64{480, 960}[config%2]
	default:
		samples = [...]int64{120, 240, 480, 960}[config%4]
	}
	switch payload[0] & 3 {
	case 1, 2:
		samples *= 2
	case 3:
		if len(payload) < 2 {
			return 0, errors.New("missing Opus frame count")
		}
		samples *= int64(payload[1] & 0x3f)
	}
	if samples == 0 || samples > 5760 {
		return 0, errors.New("invalid Opus packet duration")
	}
	return samples, nil
}

// These streams can begin in the middle of an RTP subscription. Write zero pre-skip
// so a fresh decoder does not discard captured samples at each file boundary.
type oggStream struct {
	out      *bufio.Writer
	serial   uint32
	sequence uint32
	granule  uint64
}

func newOggStream(file io.Writer, channels uint16) (*oggStream, error) {
	if channels != 1 && channels != 2 {
		return nil, errors.New("Ogg Opus requires mono or stereo")
	}
	var serial [4]byte
	if _, err := rand.Read(serial[:]); err != nil {
		return nil, err
	}
	stream := &oggStream{out: bufio.NewWriterSize(file, 64*1024), serial: binary.LittleEndian.Uint32(serial[:])}
	head := make([]byte, 19)
	copy(head, "OpusHead")
	head[8], head[9] = 1, byte(channels)
	binary.LittleEndian.PutUint32(head[12:], opusClock)
	if err := stream.page(head, 2); err != nil {
		return nil, err
	}
	vendor := "Quazar"
	tags := append([]byte("OpusTags"), binary.LittleEndian.AppendUint32(nil, uint32(len(vendor)))...)
	tags = append(tags, vendor...)
	tags = binary.LittleEndian.AppendUint32(tags, 0)
	return stream, stream.page(tags, 0)
}

func (stream *oggStream) packet(payload []byte, samples int64) error {
	stream.granule += uint64(samples)
	return stream.page(payload, 0)
}

func (stream *oggStream) close() error {
	// A zero-segment end page seals the exact sample count.
	if err := stream.page(nil, 4); err != nil {
		return err
	}
	return stream.out.Flush()
}

func (stream *oggStream) page(payload []byte, flags byte) error {
	payloadLen := len(payload)
	var segments int
	if payload != nil {
		segments = payloadLen/255 + 1
	}
	if segments > 255 {
		return errors.New("Opus packet too large for a single Ogg page")
	}
	var header [27 + 255]byte
	page := header[:27+segments]
	copy(page, "OggS")
	page[5] = flags
	binary.LittleEndian.PutUint64(page[6:], stream.granule)
	binary.LittleEndian.PutUint32(page[14:], stream.serial)
	binary.LittleEndian.PutUint32(page[18:], stream.sequence)
	page[26] = byte(segments)
	for i := 0; i < segments; i++ {
		count := min(payloadLen, 255)
		page[27+i] = byte(count)
		payloadLen -= count
	}
	crc := oggCRC(oggCRC(0, page), payload)
	binary.LittleEndian.PutUint32(page[22:], crc)
	stream.sequence++
	if _, err := stream.out.Write(page); err != nil {
		return err
	}
	_, err := stream.out.Write(payload)
	return err
}

var oggCRCTable = func() [256]uint32 {
	var table [256]uint32
	for i := range table {
		crc := uint32(i) << 24
		for range 8 {
			if crc&0x80000000 != 0 {
				crc = crc<<1 ^ 0x04c11db7
			} else {
				crc <<= 1
			}
		}
		table[i] = crc
	}
	return table
}()

func oggCRC(crc uint32, data []byte) uint32 {
	for _, value := range data {
		crc = crc<<8 ^ oggCRCTable[byte(crc>>24)^value]
	}
	return crc
}
