package main

import "time"

type senderReport struct {
	at       time.Time
	rtp      uint32
	received time.Time
}

func fromNTP(value uint64) time.Time {
	const ntpUnixOffset = 2_208_988_800
	return time.Unix(int64(value>>32)-ntpUnixOffset, int64((value&0xffffffff)*1_000_000_000>>32))
}

func sampleTime(samples int64) time.Duration {
	return time.Duration(samples) * time.Second / opusClock
}

// Select a recent SR on the same RTP clock. The receiver clock is the explicit
// fallback when no usable report arrived (for example for a very short track).
func segmentOffset(started, arrival time.Time, rtpTime uint32, reports []senderReport) (int64, string) {
	bestAge := 3 * time.Second
	best := arrival
	source := "packet_arrival"
	for _, report := range reports {
		age := report.received.Sub(arrival).Abs()
		if age >= bestAge {
			continue
		}
		delta := int64(int32(rtpTime - report.rtp))
		estimated := report.at.Add(sampleTime(delta))
		if skew := arrival.Sub(estimated); skew < -100*time.Millisecond || skew > 2*time.Second {
			continue
		}
		best, bestAge, source = estimated, age, "rtcp_sender_report"
	}
	return max(0, best.Sub(started).Microseconds()), source
}
