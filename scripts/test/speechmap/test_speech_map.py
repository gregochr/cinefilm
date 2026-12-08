import contextlib
import io
import json
import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "speechmap"))
import speech_map as sm  # noqa: E402


class Stream(unittest.TestCase):
    def test_default_disposition_wins(self):
        s = [{"index": 1, "disposition": 0}, {"index": 2, "disposition": 1}]
        self.assertEqual(sm.choose_stream(s)["index"], 2)

    def test_commentary_and_descriptive_skipped(self):
        s = [{"index": 1, "disposition": 1 | 8}, {"index": 2, "disposition": 256}, {"index": 3, "disposition": 0},
             {"index": 4, "disposition": None, "title": "Director's Commentary"}]
        self.assertEqual(sm.choose_stream(s)["index"], 3)

    def test_first_when_no_info_and_all_bad(self):
        self.assertEqual(sm.choose_stream([{"index": 5, "disposition": None}, {"index": 6}])["index"], 5)
        self.assertEqual(sm.choose_stream([{"index": 7, "title": "commentary"}])["index"], 7)

    def test_title_words_skip_a_track(self):
        s = [{"index": 1, "title": "English Audio Description"}, {"index": 2, "title": "English"}]
        self.assertEqual(sm.choose_stream(s)["index"], 2)


class Merge(unittest.TestCase):
    def test_seam_merge_weighted(self):
        a = {"start_ms": 0, "end_ms": 1000, "vad_p": 1.0, "frames": 1}
        b = {"start_ms": 1100, "end_ms": 2000, "vad_p": 0.0, "frames": 3}
        c = {"start_ms": 5000, "end_ms": 6000, "vad_p": 0.5, "frames": 2}
        out = sm.merge_stretches([c, b, a])
        self.assertEqual([(s["start_ms"], s["end_ms"]) for s in out], [(0, 2000), (5000, 6000)])
        self.assertAlmostEqual(out[0]["vad_p"], 0.25)
        self.assertEqual(out[0]["frames"], 4)

    def test_gap_of_exactly_250_ms_merges_and_251_does_not(self):
        a = {"start_ms": 0, "end_ms": 1000, "vad_p": 0.5, "frames": 1}
        near = {"start_ms": 1250, "end_ms": 2000, "vad_p": 0.5, "frames": 1}
        far = {"start_ms": 1251, "end_ms": 2000, "vad_p": 0.5, "frames": 1}
        self.assertEqual(len(sm.merge_stretches([a, near])), 1)
        self.assertEqual(len(sm.merge_stretches([a, far])), 2)

    def test_null_probability_stays_null_and_inputs_are_not_changed(self):
        a = {"start_ms": 0, "end_ms": 1000, "vad_p": None, "frames": 0}
        b = {"start_ms": 1000, "end_ms": 3000, "vad_p": 0.8, "frames": 2}
        out = sm.merge_stretches([a, b])
        self.assertIsNone(out[0]["vad_p"])
        self.assertEqual(out[0]["end_ms"], 3000)
        self.assertEqual(a["end_ms"], 1000)

    def test_contained_stretch_keeps_the_later_end(self):
        a = {"start_ms": 0, "end_ms": 5000, "vad_p": 0.5, "frames": 1}
        b = {"start_ms": 1000, "end_ms": 2000, "vad_p": 0.5, "frames": 1}
        self.assertEqual(sm.merge_stretches([a, b])[0]["end_ms"], 5000)

    def test_empty(self):
        self.assertEqual(sm.merge_stretches([]), [])


class Windows(unittest.TestCase):
    def test_window_is_ten_minutes_and_a_whole_number_of_frames(self):
        self.assertEqual(sm.WINDOW, 9600000)
        self.assertEqual(sm.WINDOW // sm.SR, 600)
        self.assertEqual(sm.WINDOW % sm.FRAME, 0)

    def test_window_starts(self):
        self.assertEqual(sm.window_starts(0), [])
        self.assertEqual(sm.window_starts(1), [0])
        self.assertEqual(sm.window_starts(sm.WINDOW), [0])
        self.assertEqual(sm.window_starts(sm.WINDOW + 1), [0, sm.WINDOW])
        self.assertEqual(len(sm.window_starts(sm.WINDOW * 12 + 5)), 13)

    def test_language_audio_is_the_first_30_s_of_a_stretch(self):
        self.assertEqual(sm.stretch_audio_bounds(10000, 20000), (160000, 320000))
        self.assertEqual(sm.stretch_audio_bounds(10000, 100000), (160000, 640000))

    def test_short_stretches_get_no_language(self):
        self.assertFalse(sm.needs_language(0, 999))
        self.assertTrue(sm.needs_language(0, 1000))


class Analyse(unittest.TestCase):
    def lang(self, model):
        lang = sm.Language.__new__(sm.Language)
        lang.model, lang.pad, lang.nsp_ok, lang.notes = model, (lambda x, n: x), True, []
        return lang

    def test_encoder_runs_once_per_stretch_and_outputs_keep_format(self):
        class Feats:
            def __getitem__(self, k):
                return "feats"

        class Inner:
            def __init__(self, calls):
                self.calls = calls

            def detect_language(self, enc):
                self.calls.append(("detect", enc))
                return [[("<|fr|>", 0.25), ("<|en|>", 0.75)]]

            def generate(self, enc, prompts, **kw):
                self.calls.append(("generate", enc))
                self.kw = kw

                class R:
                    no_speech_prob = 0.125
                return [R()]

        class Tok:
            def token_to_id(self, t):
                return 7

        class Model:
            def __init__(self):
                self.calls = []
                self.model = Inner(self.calls)
                self.hf_tokenizer = Tok()

            def feature_extractor(self, a):
                self.calls.append(("features", a))
                return Feats()

            def encode(self, f):
                self.calls.append(("encode", f))
                return "ENC"

        lang = self.lang(Model())
        self.assertEqual(lang.analyse("audio"), (0.75, 0.125))
        self.assertEqual([c[0] for c in lang.model.calls], ["features", "encode", "detect", "generate"])
        self.assertTrue(all(c[1] == "ENC" for c in lang.model.calls[2:]))
        self.assertEqual(lang.model.model.kw, {"beam_size": 1, "max_length": 2, "return_no_speech_prob": True})
        self.assertEqual(lang.analyse("audio")[0], 0.75)
        self.assertEqual([c[0] for c in lang.model.calls].count("encode"), 2)  # once per stretch

    def test_generate_failure_keeps_language_and_notes(self):
        class Inner:
            def detect_language(self, enc):
                return [[("<|en|>", 0.5)]]

            def generate(self, *a, **k):
                raise RuntimeError("no")

        class F(dict):
            def __getitem__(self, k):
                return 1

        class M:
            model = Inner()
            hf_tokenizer = type("T", (), {"token_to_id": lambda s, t: 1})()
            feature_extractor = staticmethod(lambda a: F())
            encode = staticmethod(lambda f: "E")

        lang = self.lang(M())
        self.assertEqual(lang.analyse("a"), (0.5, None))
        self.assertFalse(lang.nsp_ok)
        self.assertEqual(len(lang.notes), 1)
        self.assertEqual(lang.analyse("a"), (0.5, None))  # not tried again
        self.assertEqual(len(lang.notes), 1)


def sample_map():
    stream = {"index": 1, "language": "eng", "title": None, "disposition": 1}
    return sm.assemble_map([{"start_ms": 0, "end_ms": 2000, "vad_p": 0.9, "p_en": 0.5, "no_speech_p": 0.1}],
                           stream, [stream], ["n"], {"faster_whisper": "1.2.1"}, 3.0, 2.0, 1.0, 1024, 99)


class OutputShape(unittest.TestCase):
    def test_fields_and_settings_are_the_kits(self):
        m = sample_map()
        self.assertEqual(m["model"], "tiny")
        self.assertEqual(m["stream_index"], 1)
        self.assertEqual(m["stream_language"], "eng")
        self.assertEqual(m["audio_stream"], m["stream"])
        self.assertEqual(m["settings"], {"vad": {"min_silence_duration_ms": 250, "speech_pad_ms": 30},
                                         "compute_type": "int8", "cpu_threads": 1, "num_workers": 1,
                                         "language_audio": "first 30 s of the stretch"})
        self.assertEqual(sorted(m), sorted(["model", "stream", "audio_streams", "stream_index", "stream_language",
                                            "audio_stream", "stretches", "notes", "versions", "settings",
                                            "wall_seconds", "cpu_seconds", "decode_wall_seconds", "peak_rss_kb",
                                            "bytes_decoded"]))
        json.dumps(m)


class Main(unittest.TestCase):
    def run_main(self, argv):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            rc = sm.main(argv)
        return rc, out.getvalue(), err.getvalue()

    def test_success_writes_the_map_to_stdout_and_diagnostics_to_stderr(self):
        m = sample_map()
        with mock.patch.object(sm, "build", return_value=m) as b:
            rc, out, err = self.run_main(["--media", "/m/f.mkv", "--model-dir", "/models/tiny"])
        self.assertEqual(rc, 0)
        b.assert_called_once_with("/m/f.mkv", "/models/tiny")
        self.assertEqual(json.loads(out), m)
        self.assertIn("1 stretches", err)

    def test_failure_is_nonzero_with_nothing_on_stdout(self):
        with mock.patch.object(sm, "build", side_effect=RuntimeError("no audio stream")):
            rc, out, err = self.run_main(["--media", "/m/f.mkv", "--model-dir", "/models/tiny"])
        self.assertEqual(rc, 1)
        self.assertEqual(out, "")
        self.assertIn("no audio stream", err)

    def test_both_arguments_are_required(self):
        for argv in ([], ["--media", "x"], ["--model-dir", "x"]):
            with self.assertRaises(SystemExit) as cm, contextlib.redirect_stderr(io.StringIO()):
                sm.main(argv)
            self.assertEqual(cm.exception.code, 2)

    def test_help_exits_zero(self):
        with self.assertRaises(SystemExit) as cm, contextlib.redirect_stdout(io.StringIO()):
            sm.main(["--help"])
        self.assertEqual(cm.exception.code, 0)


if __name__ == "__main__":
    unittest.main()
