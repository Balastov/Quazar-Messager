import json
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch

from prepare import MAX_CHUNK, MAX_JOIN_GAP, joined, SAMPLE_BYTES, SAMPLE_RATE, WINDOW, chunks, prepare, speech_intervals


class Detector:
    def probabilities(self, _pcm):
        return iter([0.0] * 25 + [0.9] * 30 + [0.0] * 45)


class PreparationTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)

    def test_silence_is_ignored_and_long_speech_is_split_without_losing_samples(self):
        self.assertEqual(list(speech_intervals([0.0] * 100, 100 * WINDOW, 0.5)), [])
        total = 2 * MAX_CHUNK + WINDOW
        intervals = speech_intervals([0.9] * ((total + WINDOW - 1) // WINDOW), total, 0.5)
        self.assertEqual(list(chunks(intervals)), [(0, MAX_CHUNK), (MAX_CHUNK, 2 * MAX_CHUNK), (2 * MAX_CHUNK, total)])

    def test_close_phrases_are_joined_up_to_chunk_limit(self):
        second = SAMPLE_RATE
        phrases = [(0, second), (2 * second, 3 * second), (3 * second + MAX_JOIN_GAP + 1, 5 * second + MAX_JOIN_GAP)]
        self.assertEqual(list(joined(phrases)), [(0, 3 * second), phrases[2]])
        near = [(start, start + 10 * second) for start in (0, 11 * second, 22 * second)]
        self.assertEqual(list(joined(near)), [(0, 21 * second), (22 * second, 32 * second)])

    def test_timeline_preserves_overlap_and_reconnect_offsets(self):
        manifest = self.recording()

        def fake_decode(_fragment, pcm, _ffmpeg):
            pcm.write(bytes(100 * WINDOW * SAMPLE_BYTES))
            pcm.seek(0)
            return 100 * WINDOW

        with patch("prepare.decode", side_effect=fake_decode):
            index = prepare(manifest, self.root / "speech", Detector(), "ffmpeg", 0.5)
        alice, bob, rejoined = index["chunks"]
        self.assertEqual([item["user_id"] for item in index["chunks"]], ["alice", "bob", "alice"])
        self.assertEqual(rejoined["participant_id"], "alice-after")
        self.assertLess(bob["start_us"], alice["end_us"])
        self.assertEqual(rejoined["start_us"] - alice["start_us"], 8_000_000)
        for item in index["chunks"]:
            with wave.open(str(self.root / "speech" / item["file"]), "rb") as audio:
                self.assertEqual((audio.getframerate(), audio.getnchannels(), audio.getsampwidth()), (SAMPLE_RATE, 1, 2))
                self.assertEqual(audio.getnframes(), item["source_end_sample"] - item["source_start_sample"])
        self.assertEqual(index, json.loads((self.root / "speech" / "speech.json").read_text()))

    def test_refuses_paths_outside_the_recording_and_keeps_existing_output(self):
        manifest = self.recording()
        output = self.root / "speech"
        output.mkdir()
        (output / "sentinel").touch()
        with self.assertRaises(FileExistsError):
            prepare(manifest, output, Detector(), "ffmpeg", 0.5)
        self.assertTrue((output / "sentinel").exists())
        data = json.loads(manifest.read_text())
        data["tracks"][0]["segments"][0]["file"] = "../alice.ogg"
        manifest.write_text(json.dumps(data))
        with self.assertRaisesRegex(ValueError, "в папке записи"):
            prepare(manifest, self.root / "new", Detector(), "ffmpeg", 0.5)
        self.assertFalse((self.root / "new").exists())

    def test_failed_decode_leaves_no_apparently_complete_output(self):
        manifest = self.recording()
        with patch("prepare.decode", side_effect=ValueError("broken OGG")):
            with self.assertRaisesRegex(ValueError, "broken OGG"):
                prepare(manifest, self.root / "speech", Detector(), "ffmpeg", 0.5)
        self.assertFalse((self.root / "speech").exists())

    def recording(self):
        def track(user, client, offset):
            name = client + ".ogg"
            (self.root / name).touch()
            return {
                "user_id": user, "display_name": user, "participant_id": client, "track_id": client,
                "segments": [{"file": name, "offset_us": offset, "duration_samples": 153_600, "clock": "packet_arrival"}],
            }

        manifest = self.root / "manifest.json"
        manifest.write_text(json.dumps({
            "version": 1,
            "tracks": [track("alice", "alice-after", 8_000_000), track("bob", "bob", 400_000), track("alice", "alice", 0)],
        }))
        return manifest


if __name__ == "__main__":
    unittest.main()
