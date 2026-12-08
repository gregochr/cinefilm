"""The measuring code (decode, vad_pass, build) against fake numpy, av and faster_whisper modules, so it runs on plain
python3: the arithmetic (window offsets, frame slices, scaling, merging) is what these pin."""
import json
import os
import sys
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "speechmap"))
import speech_map as sm  # noqa: E402


class Arr(list):
    """Just enough of a numpy array: slicing, astype, / scalar, mean, reshape, nbytes."""
    def __getitem__(self, i):
        r = list.__getitem__(self, i)
        return Arr(r) if isinstance(i, slice) else r

    def astype(self, t):
        return Arr(float(x) for x in self)

    def __truediv__(self, d):
        return Arr(x / d for x in self)

    def reshape(self, *a):
        return self

    def mean(self):
        return sum(self) / len(self)

    @property
    def nbytes(self):
        return 2 * len(self)


def fake_numpy():
    np = types.ModuleType("numpy")
    np.float32, np.int16, np.__version__ = "float32", "int16", "9.9"
    np.pad = lambda a, width: Arr(list(a) + [0.0] * width[1])
    np.asarray = lambda x, dtype=None: Arr(x)
    np.frombuffer = lambda buf, dtype: Arr(int.from_bytes(bytes(buf[i:i + 2]), "little", signed=True)
                                           for i in range(0, len(buf), 2))
    return np


SMALL = 8 * sm.FRAME  # a VAD window of 8 frames, so two windows fit in a short list


class VadPass(unittest.TestCase):
    def run_pass(self, windows, model_out, window=SMALL, n=6000):
        """windows: the speech timestamps each window's VAD call returns; model_out(call, padded): the per-frame
        probabilities of that window. Returns (stretches, notes, what the fakes saw)."""
        seen = {"opts": [], "calls": 0, "model_calls": 0, "lens": []}
        vad = types.ModuleType("faster_whisper.vad")

        class VadOptions:
            def __init__(self, **kw):
                seen["opts"].append(kw)

        def get_speech_timestamps(a, opts, sampling_rate):
            seen["sr"] = sampling_rate
            seen["lens"].append(len(a))
            seen["calls"] += 1
            return [dict(t) for t in windows[seen["calls"] - 1]]

        def get_vad_model():
            def model(padded):
                seen["model_calls"] += 1
                return model_out(seen["model_calls"] - 1, padded)
            return model
        vad.VadOptions, vad.get_speech_timestamps, vad.get_vad_model = VadOptions, get_speech_timestamps, get_vad_model
        notes = []
        with mock.patch.dict(sys.modules, {"faster_whisper": types.ModuleType("faster_whisper"),
                                           "faster_whisper.vad": vad}), mock.patch.object(sm, "WINDOW", window):
            out = sm.vad_pass(Arr(range(n)), fake_numpy(), notes)
        return out, notes, seen

    def test_stretch_across_the_window_seam_is_offset_weighted_and_merged(self):
        def probs(call, padded):
            return Arr((i + 1) / 10 if call == 0 else 0.5 + i / 10 for i in range(len(padded) // sm.FRAME))
        out, notes, seen = self.run_pass([[{"start": 1000, "end": 4096}], [{"start": 0, "end": 800}]], probs)
        self.assertEqual(notes, [])
        self.assertEqual(seen["lens"], [4096, 1904])           # two windows, the second the short remainder
        self.assertEqual(seen["sr"], 16000)
        self.assertEqual(seen["opts"], [{"min_silence_duration_ms": 250, "speech_pad_ms": 30}])
        self.assertEqual(len(out), 1)
        self.assertEqual((out[0]["start_ms"], out[0]["end_ms"]), (62, 306))   # samples 1000 and 4896, in ms
        # frames 1..7 of window 0 (0.2..0.8) and frames 0..1 of window 1 (0.5, 0.6): nine frames, weighted by frames
        self.assertAlmostEqual(out[0]["vad_p"], (3.5 + 1.1) / 9)
        self.assertNotIn("frames", out[0])

    def test_stretches_apart_stay_apart_and_each_has_its_own_mean(self):
        def probs(call, padded):
            return Arr([0.25 if call == 0 else 0.75] * (len(padded) // sm.FRAME))
        out, _, _ = self.run_pass([[{"start": 0, "end": 1024}], [{"start": 1024, "end": 1536}]], probs)
        self.assertEqual([(s["start_ms"], s["end_ms"]) for s in out], [(0, 64), (320, 352)])
        self.assertEqual([s["vad_p"] for s in out], [0.25, 0.75])

    def test_window_remainder_is_padded_to_whole_frames_for_the_model(self):
        padded_lens = []

        def probs(call, padded):
            padded_lens.append(len(padded))
            return Arr([0.0] * (len(padded) // sm.FRAME))
        self.run_pass([[], []], probs)
        self.assertEqual(padded_lens, [4096, 2048])

    def test_model_failure_gives_null_vad_p_and_a_note(self):
        def probs(call, padded):
            raise RuntimeError("api")
        out, notes, _ = self.run_pass([[{"start": 0, "end": 1024}], []], probs)
        self.assertIsNone(out[0]["vad_p"])
        self.assertEqual((out[0]["start_ms"], out[0]["end_ms"]), (0, 64))
        self.assertEqual(len(notes), 2)
        self.assertIn("silero per-frame probabilities failed", notes[0])

    def test_wrong_frame_count_gives_null_vad_p_and_a_note(self):
        out, notes, _ = self.run_pass([[{"start": 0, "end": 1024}], []], lambda call, padded: Arr([0.5]))
        self.assertIsNone(out[0]["vad_p"])
        self.assertIn("silero frame count 1 != 8", notes[0])


class View:
    """What a slice of the fake pcm becomes: its bounds and what was done to it."""
    def __init__(self, lo, hi):
        self.lo, self.hi, self.dtype, self.scale = lo, hi, None, None

    def astype(self, t):
        self.dtype = t
        return self

    def __truediv__(self, d):
        self.scale = d
        return self


class Pcm:
    nbytes = 12345

    def __getitem__(self, sl):
        return View(sl.start, sl.stop)


class Build(unittest.TestCase):
    def test_each_stretch_is_sliced_to_its_first_30_s_and_scaled_and_short_ones_stay_null(self):
        heard = []

        class FakeLang:
            def __init__(self, model_dir, np):
                self.model_dir, self.notes = model_dir, ["a note"]

            def analyse(self, a):
                heard.append(a)
                return 0.9, 0.2
        stretches = [{"start_ms": 1000, "end_ms": 3000, "vad_p": 0.5},
                     {"start_ms": 5000, "end_ms": 5999, "vad_p": 0.5},
                     {"start_ms": 10000, "end_ms": 60000, "vad_p": 0.5}]
        stream = {"index": 1, "language": "eng"}
        fw, ct2, av = (types.ModuleType(n) for n in ("faster_whisper", "ctranslate2", "av"))
        fw.__version__, ct2.__version__, av.__version__ = "1.2.1", "4.9.0", "19.0.2"
        with mock.patch.dict(sys.modules, {"numpy": fake_numpy(), "faster_whisper": fw, "ctranslate2": ct2,
                                           "av": av}), \
                mock.patch.object(sm, "decode", return_value=(Pcm(), stream, [stream])) as dec, \
                mock.patch.object(sm, "vad_pass", return_value=stretches), \
                mock.patch.object(sm, "Language", FakeLang):
            m = sm.build("/m/f.mkv", "/models/tiny")
        self.assertEqual(dec.call_args.args[0], "/m/f.mkv")
        self.assertEqual([(v.lo, v.hi) for v in heard], [(16000, 48000), (160000, 640000)])  # the 2nd stops at 30 s
        self.assertTrue(all(v.dtype == "float32" and v.scale == 32768.0 for v in heard))
        self.assertEqual([(s["p_en"], s["no_speech_p"]) for s in m["stretches"]],
                         [(0.9, 0.2), (None, None), (0.9, 0.2)])
        self.assertEqual(m["model"], "tiny")
        self.assertEqual(m["notes"], ["a note"])
        self.assertEqual(m["bytes_decoded"], 12345)
        self.assertEqual({k: v for k, v in m["versions"].items() if k != "python"},
                         {"faster_whisper": "1.2.1", "ctranslate2": "4.9.0", "av": "19.0.2", "numpy": "9.9"})
        json.dumps(m)


class FakeFrame:
    def __init__(self, data):
        self.data = data

    def to_ndarray(self):
        return self

    def tobytes(self):
        return self.data


class FakeStream:
    def __init__(self, index, language, title, disposition):
        self.index, self.metadata, self.disposition = index, {"language": language, "title": title}, disposition


def fake_av(streams, decoded, flushed):
    """A fake av module whose container has these audio streams and yields decoded[stream index] frames."""
    av = types.ModuleType("av")
    state = {"resamplers": [], "closed": False, "decoded_from": []}

    class Streams:
        audio = streams

        def __getitem__(self, i):
            return next(s for s in streams if s.index == i)

    class Container:
        def __init__(self, path):
            state["path"] = path
            self.streams = Streams()

        def decode(self, stream):
            state["decoded_from"].append(stream.index)
            return iter(decoded[stream.index])

        def close(self):
            state["closed"] = True

    class Resampler:
        def __init__(self, format, layout, rate):
            state["resamplers"].append((format, layout, rate))

        def resample(self, frame):
            return list(flushed) if frame is None else [FakeFrame(frame.data)]
    av.open, av.AudioResampler = Container, Resampler
    return av, state


class Decode(unittest.TestCase):
    def test_decodes_the_chosen_stream_to_mono_16k_s16_and_flushes_the_resampler(self):
        streams = [FakeStream(0, "fra", "Commentary", 8), FakeStream(1, "eng", None, 1)]
        av, state = fake_av(streams, {1: [FakeFrame(b"\x01\x00\x02\x00"), FakeFrame(b"\xff\xff")]},
                            [FakeFrame(b"\x07\x00")])
        with mock.patch.dict(sys.modules, {"av": av}):
            pcm, ch, infos = sm.decode("/m/f.mkv", fake_numpy())
        self.assertEqual(state["path"], "/m/f.mkv")
        self.assertEqual(state["resamplers"], [("s16", "mono", 16000)])
        self.assertEqual(state["decoded_from"], [1])
        self.assertEqual(list(pcm), [1, 2, -1, 7])
        self.assertEqual(ch["index"], 1)
        self.assertEqual([(i["index"], i["language"], i["title"], i["disposition"]) for i in infos],
                         [(0, "fra", "Commentary", 8), (1, "eng", None, 1)])
        self.assertTrue(state["closed"])

    def test_a_stream_with_no_disposition_is_taken(self):
        av, state = fake_av([FakeStream(0, "eng", None, None)], {0: [FakeFrame(b"\x05\x00")]}, [])
        with mock.patch.dict(sys.modules, {"av": av}):
            pcm, ch, infos = sm.decode("/m/f.mkv", fake_numpy())
        self.assertEqual(list(pcm), [5])
        self.assertIsNone(infos[0]["disposition"])

    def test_no_audio_stream_fails(self):
        av, _ = fake_av([], {}, [])
        with mock.patch.dict(sys.modules, {"av": av}), self.assertRaises(RuntimeError):
            sm.decode("/m/f.mkv", fake_numpy())


if __name__ == "__main__":
    unittest.main()
