"""The lines step (K1b-1) of forced_lines.py, with both models stubbed. No faster-whisper, torch or SpeechBrain, no audio."""
import json
import os
import shutil
import sys
import tempfile
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, "..", "..", "forcedcheck"))
import contextlib  # noqa: E402
import io  # noqa: E402

import forced_check as fc  # noqa: E402
import forced_lines as fl  # noqa: E402
from test_forced_check import meter  # noqa: E402

PRIVATE = "Zebraville"


def srt(*cues):
    stamp = lambda ms: "%02d:%02d:%02d,%03d" % (ms // 3600000, ms // 60000 % 60, ms // 1000 % 60, ms % 1000)  # noqa: E731
    return "\n".join("%d\n%s --> %s\n%s\n" % (i + 1, stamp(s), stamp(e), t) for i, (s, e, t) in enumerate(cues))


def line(start, end, joined=None, text="red blue green " + PRIVATE):
    return {"start_ms": start, "end_ms": end, "text": text, "words": fl.lc.normalise(text), "eligible": joined is not None, "speech_ms": 0,
            "joined_ms": joined, "b": None, "a": None, "matched": [], "match": None, "error": None, "clip": None}


class Audio:
    def __init__(self, tag):
        self.tag = tag

    def tofile(self, path):
        with open(path, "w") as f:
            f.write(self.tag)


class Kit:
    """audio is its span as text; join adds them with '+'; the language follows the first span's start."""

    def __init__(self, langs=None, fail_audio=None, fail_text=None, said="red blue"):
        self.heard, self.encoded, self.transcribed = [], [], []
        self.langs, self.fail_audio, self.fail_text, self.said = langs or {}, fail_audio, fail_text, said

    def audio(self, start, end):
        self.heard.append((start, end))
        if start == self.fail_audio:
            raise RuntimeError("decode failed in " + PRIVATE)
        return Audio("%d-%d" % (start, end))

    def join(self, parts):
        return Audio("+".join(p.tag for p in parts))

    def encode(self, audio):
        self.encoded.append(audio.tag)
        return audio.tag

    def languages(self, enc):
        lang = self.langs.get(enc, "fr")
        return [("<|%s|>" % lang, 0.7), ("<|en|>", 0.2)]

    def transcribe(self, enc, lang):
        if enc == self.fail_text:
            raise RuntimeError("no words")
        self.transcribed.append((enc, lang))
        return "%s %s" % (self.said, enc)


class Tmp(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(lambda: shutil.rmtree(self.tmp))

    def b(self, kit, candidates, m=None):
        return fl.run_lines_b(kit, candidates, os.path.join(self.tmp, "clips"), m or meter())


class Speech(unittest.TestCase):
    def test_overlapping_intervals_count_once_and_are_cut_to_the_cue(self):
        speech = [[1500, 2500], [0, 1200], [2000, 2200], [2400, 3000], [5000, 9000]]
        self.assertEqual(fl.speech_ms(1000, 4000, speech), 200 + 1500)  # 1000-1200 and 1500-3000
        self.assertEqual(fl.speech_ms(3000, 5000, speech), 0)  # touching is not under
        self.assertEqual(fl.speech_ms(4000, 6000, speech), 1000)


class Candidates(Tmp):
    CUES = [{"start_ms": 1000, "end_ms": 2000, "text": "one two three"}, {"start_ms": 2500, "end_ms": 3500, "text": "Oh."},
            {"start_ms": 10000, "end_ms": 11000, "text": "four five six"}]

    def test_every_cue_is_kept_and_only_eligible_ones_get_k0s_joined_spans(self):
        out = fl.candidate_lines(self.CUES, [[1500, 3000]])
        self.assertEqual([x["eligible"] for x in out], [True, False, True])
        self.assertEqual([x["joined_ms"] for x in out], [[[1000, 2000], [2500, 3500]], None, [[10000, 11000]]])
        self.assertEqual([x["speech_ms"] for x in out], [500, 500, 0])
        self.assertEqual(out[1]["words"], ["oh"])

    def test_a_cue_over_30_seconds_is_heard_for_its_first_30(self):
        out = fl.candidate_lines([{"start_ms": 1000, "end_ms": 45000, "text": "one two three"}], [])
        self.assertEqual(out[0]["joined_ms"], [[1000, 31000]])

    def test_the_films_rows_only_with_their_metadata_and_the_offset_as_served(self):
        os.makedirs(os.path.join(self.tmp, "cues"))
        rows = [{"sidecar_id": 9, "media_file_id": 2, "offset_ms": -500, "cue_count": 2, "origin": "OPENSUBTITLES", "kind": "FORCED",
                 "presence": "PRESENT", "whole_edition": False, "owner_chosen": True},
                {"sidecar_id": 5, "media_file_id": 2, "offset_ms": 250},
                {"sidecar_id": 7, "media_file_id": 3, "offset_ms": 0}]
        with open(os.path.join(self.tmp, "sidecars.jsonl"), "w") as f:
            f.write("".join(json.dumps(r) + "\n" for r in rows))
        for sid in (5, 9):
            with open(os.path.join(self.tmp, "cues", "%d.srt" % sid), "w", encoding="utf-8-sig") as f:
                f.write(srt((200, 400, "gone"), (1000, 3000, "one two three")))
        got = fl.load_candidates(self.tmp, 2, [])
        self.assertEqual([c["sidecar_id"] for c in got], [5, 9])
        self.assertEqual([(x["start_ms"], x["end_ms"]) for x in got[0]["lines"]], [(450, 650), (1250, 3250)])
        self.assertEqual([(x["start_ms"], x["end_ms"]) for x in got[1]["lines"]], [(500, 2500)])  # the first is over before 0
        self.assertEqual({k: got[1][k] for k in fl.META}, {k: rows[0][k] for k in fl.META})
        self.assertIsNone(got[0]["owner_chosen"])  # an export from before the field
        with self.assertRaisesRegex(fc.KitError, "film 4 has no candidate"):
            fl.load_candidates(self.tmp, 4, [])
        os.remove(os.path.join(self.tmp, "cues", "9.srt"))
        with self.assertRaisesRegex(fc.KitError, "sidecar 9: cannot read its cues"):
            fl.load_candidates(self.tmp, 2, [])


class LinesB(Tmp):
    def test_language_on_the_joined_clip_transcript_on_the_own_clip_in_its_language(self):
        x = line(1000, 2000, [[1000, 2000], [2500, 3500]])
        kit = Kit(langs={"1000-2000+2500-3500": "hi"})
        passes, saved, texts = self.b(kit, [{"lines": [x]}])
        self.assertEqual(kit.encoded, ["1000-2000+2500-3500", "1000-2000"])
        self.assertEqual(kit.transcribed, [("1000-2000", "hi")])
        self.assertEqual((passes, saved, texts), (2, 0, 1))
        self.assertEqual(x["b"], {"lang": "hi", "p": 0.7, "p_en": 0.2, "top": [["hi", 0.7], ["en", 0.2]], "pass": "language+transcript",
                                  "transcript": "red blue 1000-2000"})
        self.assertEqual((x["matched"], x["match"], x["error"]), (["red", "blue"], True, None))
        with open(os.path.join(self.tmp, "clips", "0000.f32")) as f:
            self.assertEqual(f.read(), "1000-2000+2500-3500")  # A gets B's exact samples

    def test_one_encoder_pass_when_the_joined_clip_is_the_own_clip(self):
        x = line(1000, 2000, [[1000, 2000]])
        kit = Kit(said="nothing")
        self.assertEqual(self.b(kit, [{"lines": [x]}]), (1, 0, 1))
        self.assertEqual((kit.heard, kit.encoded, kit.transcribed), ([(1000, 2000)], ["1000-2000"], [("1000-2000", "fr")]))
        self.assertEqual((x["matched"], x["match"]), ([], False))

    def test_candidates_share_passes_but_keep_their_own_text_and_match(self):
        one = line(1000, 2000, [[1000, 2000]])
        two = line(1000, 2000, [[1000, 2000]], text="cat dog cow")
        kit = Kit()
        self.assertEqual(self.b(kit, [{"lines": [one]}, {"lines": [two]}]), (1, 1, 1))
        self.assertEqual((len(kit.encoded), len(kit.transcribed)), (1, 1))
        self.assertEqual((one["match"], two["match"], two["matched"]), (True, False, []))
        self.assertEqual((one["clip"], two["clip"]), (0, 0))
        self.assertEqual(one["b"]["transcript"], two["b"]["transcript"])

    def test_shared_joined_spans_with_different_own_spans_transcribe_each(self):
        joined = [[1000, 2000], [2500, 3500]]
        one, two = line(1000, 2000, joined), line(2500, 3500, joined)
        kit = Kit()
        self.assertEqual(self.b(kit, [{"lines": [one, two]}]), (3, 1, 2))
        self.assertEqual(kit.transcribed, [("1000-2000", "fr"), ("2500-3500", "fr")])
        self.assertEqual(two["b"]["transcript"], "red blue 2500-3500")

    def test_a_transcript_is_shared_by_own_span_and_language_across_joined_spans(self):
        alone = line(1000, 2000, [[1000, 2000]])
        widened = line(1000, 2000, [[1000, 2000], [2500, 3500]])
        kit = Kit()
        self.assertEqual(self.b(kit, [{"lines": [alone]}, {"lines": [widened]}]), (2, 1, 1))  # no second own pass
        self.assertEqual(kit.transcribed, [("1000-2000", "fr")])
        kit = Kit(langs={"1000-2000+2500-3500": "hi"})  # another language: its own transcript and pass
        alone["b"] = widened["b"] = None
        self.assertEqual(self.b(kit, [{"lines": [alone]}, {"lines": [widened]}]), (3, 0, 2))
        self.assertEqual(kit.transcribed, [("1000-2000", "fr"), ("1000-2000", "hi")])

    def test_ineligible_cues_get_no_pass(self):
        x = line(1000, 2000, None)
        kit = Kit()
        self.assertEqual(self.b(kit, [{"lines": [x]}]), (0, 0, 0))
        self.assertEqual((kit.heard, x["b"], x["clip"]), ([], None, None))

    def test_a_failed_clip_is_recorded_on_every_line_of_it_and_the_rest_run(self):
        bad = [line(1000, 2000, [[1000, 2000]]), line(1000, 2000, [[1000, 2000]])]
        good = line(5000, 6000, [[5000, 6000]])
        self.b(Kit(fail_audio=1000), [{"lines": bad + [good]}])
        self.assertEqual([x["error"] for x in bad], ["decode failed in " + PRIVATE] * 2)
        self.assertEqual([x["clip"] for x in bad], [None, None])
        self.assertEqual((good["error"], good["b"]["lang"], good["clip"]), (None, "fr", 1))

    def test_a_failed_transcript_keeps_the_language_and_the_clip(self):
        x, y = line(1000, 2000, [[1000, 2000]]), line(5000, 6000, [[5000, 6000]])
        self.b(Kit(fail_text="1000-2000"), [{"lines": [x, y]}])
        self.assertEqual((x["error"], x["b"]["pass"], x["b"]["lang"], x["match"], x["clip"]), ("no words", "language", "fr", None, 0))
        self.assertIsNone(y["error"])

    def test_the_pause_is_waited_before_each_clip_and_each_transcript(self):
        m, waits = meter(), []
        m.pauser.wait = lambda: waits.append(1)
        self.b(Kit(), [{"lines": [line(1000, 2000, [[1000, 2000]]), line(5000, 6000, [[5000, 6000]])]}], m)
        self.assertEqual(len(waits), 4)


class Classifier:
    labels = ["en: English", "fr: French"]

    def __init__(self, *args, fail=None):
        self.heard, self.fail = [], fail

    def classify(self, samples):
        self.heard.append(samples)
        if samples == self.fail:
            raise RuntimeError("classify failed")
        return [0.1, 0.9]


class LinesA(Tmp):
    def test_a_runs_once_on_each_joined_clip_and_hears_what_b_heard(self):
        joined = [[1000, 2000], [2500, 3500]]
        cands = [{"lines": [line(1000, 2000, joined), line(2500, 3500, joined)]}, {"lines": [line(5000, 6000, [[5000, 6000]]), line(1, 2)]}]
        self.b(Kit(), cands)
        c = Classifier()

        def load(path):
            with open(path) as f:
                return f.read()
        out = fl.run_lines_a(c, cands, os.path.join(self.tmp, "clips"), load, meter())
        self.assertEqual(c.heard, ["1000-2000+2500-3500", "5000-6000"])
        self.assertEqual(out, {k: {"lang": "fr", "p": 0.9, "p_en": 0.1, "pass": "language"} for k in ("0", "1")})


SCAN = {"film": {"media_file_id": 2}, "incomplete": False, "segments": [], "speech": [[1500, 3000], [2900, 3100]]}


def run_main(argv):
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        rc = fl.main(argv)
    return rc, out.getvalue(), err.getvalue()


class Cli(Tmp):
    def setUp(self):
        super().setUp()
        self.export, self.out, self.media = (os.path.join(self.tmp, n) for n in ("export", "out", "media"))
        for d in (os.path.join(self.export, "cues"), self.out, self.media):
            os.makedirs(d)
        with open(os.path.join(self.media, PRIVATE + ".mkv"), "w") as f:
            f.write("film")
        self.write(os.path.join(self.export, "films.jsonl"), {"media_file_id": 2, "server_path": "/media/%s.mkv" % PRIVATE, "size_bytes": 4})
        self.write(os.path.join(self.export, "sidecars.jsonl"), {"sidecar_id": 199, "media_file_id": 2, "offset_ms": 1000})
        with open(os.path.join(self.export, "cues", "199.srt"), "w") as f:
            f.write(srt((0, 1000, "red blue " + PRIVATE), (4000, 5000, "no")))
        self.work = os.path.join(self.out, "lines-2")

    def write(self, path, obj):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w") as f:
            json.dump(obj, f)

    def lines(self, part, *extra, film=("--sidecar", "199")):
        return run_main(["lines", "--part", part, "--export", self.export, "--out-dir", self.out, *film, *extra])

    def parts(self, kit, classifier=None):
        """--part b then --part a with stubs; returns their (rc, out)."""
        self.write(os.path.join(self.out, "film-2.json"), SCAN)
        with mock.patch.object(fc, "ClipKit", lambda media, model, cpu_threads: kit):
            b = self.lines("b", "--media-root", self.media, "--model-dir", "m")

        def load(path):
            with open(path) as f:
                return f.read()
        with mock.patch.object(fc, "Classifier", lambda d: classifier or Classifier()), mock.patch.object(fc, "load_clip", load):
            a = self.lines("a", "--lid-dir", "x", film=("--film-id", "2"))
        return b, a

    def test_b_a_and_merge_write_the_result_print_nothing_private_and_delete_the_clips(self):
        (rb, ob, eb), (ra, oa, ea) = self.parts(Kit())
        self.assertEqual((rb, ra), (0, 0))
        self.assertTrue(ob.startswith("film 2 lines B done: 1 passes"))
        self.assertTrue(oa.startswith("film 2 lines A done: 1 clips, 0 failed"))
        self.assertTrue(os.path.exists(os.path.join(self.work, "clips", "0000.f32")))
        rc, out, err = self.lines("merge")
        self.assertEqual(rc, 0)
        self.assertFalse(os.path.exists(self.work))
        self.assertNotIn(PRIVATE, ob + eb + oa + ea + out + err)
        with open(os.path.join(self.out, "film-2.lines.json")) as f:
            r = json.load(f)
        self.assertEqual((r["schema"], r["film"], r["models"]["A"], r["models"]["B"]), (1, {"media_file_id": 2}, fc.A_MODEL, fc.MODEL))
        self.assertEqual(set(r["versions"]), {"a", "b"})
        first, second = r["candidates"][0]["lines"]
        self.assertEqual((first["start_ms"], first["end_ms"], first["speech_ms"], first["joined_ms"]), (1000, 2000, 500, [[1000, 2000]]))
        self.assertEqual((first["a"]["p_en"], first["b"]["lang"], first["match"]), (0.1, "fr", True))
        self.assertEqual((second["eligible"], second["a"], second["b"], second["start_ms"]), (False, None, None, 5000))
        self.assertNotIn("clip", first)
        self.assertEqual((r["costs"]["A"]["passes"], r["costs"]["A"]["passes_saved"], r["costs"]["B"]["passes"]), (1, 0, 1))
        self.assertGreater(r["costs"]["B"]["peak_rss_kb"], 0)
        self.assertRegex(out.splitlines()[0], r"^film 2 lines A \(VoxLingua107 ECAPA, PyTorch\): \d+ s wall \(\d+ s cpu\), 1 passes, [\d.]+ s per pass, 0 passes saved; peak RSS \d+ MB$")
        self.assertRegex(out.splitlines()[1], r"^film 2 lines B \(large-v3\): .*1 passes, [\d.]+ s per pass, 0 passes saved; 1 transcripts; decode \d+ s; peak RSS \d+ MB$")
        self.assertEqual(out.splitlines()[2:], ["film 2 lines candidate 199: 2 cues, 1 eligible, 0 failed"])
        summary = run_main(["summary", "--out-dir", self.out])
        self.assertEqual((summary[0], summary[1]), (0, out))
        os.remove(os.path.join(self.out, "film-2.json"))  # its stand-in has no scan costs for report to print
        with contextlib.redirect_stdout(io.StringIO()) as report:
            self.assertEqual(fc.main(["report", "--export", self.export, "--out-dir", self.out]), 0)  # not taken for a scan
        self.assertNotIn("lines", report.getvalue())

    def test_a_failure_in_either_model_is_counted_and_the_merge_exits_1_keeping_the_result(self):
        for kit, classifier, errors in ((Kit(fail_audio=1000), None, {"a": 0, "b": 1}), (Kit(), Classifier(fail="1000-2000"), {"a": 1, "b": 0})):
            self.parts(kit, classifier)
            rc, out, _ = self.lines("merge")
            self.assertEqual(rc, 1)
            self.assertIn("candidate 199: 2 cues, 1 eligible, 1 failed", out)
            self.assertNotIn(PRIVATE, out)
            with open(os.path.join(self.out, "film-2.lines.json")) as f:
                self.assertEqual(json.load(f)["errors"], errors)

    def test_a_missing_or_incomplete_scan_stops_every_part(self):
        for part in ("b", "a", "merge"):
            rc, out, err = self.lines(part, "--media-root", self.media, "--model-dir", "m", "--lid-dir", "x")
            self.assertEqual((rc, out), (2, ""))
            self.assertIn("no scan result for film 2 (run kcheck or scan first)", err)
        self.write(os.path.join(self.out, "film-2.json"), dict(SCAN, incomplete=True))
        rc, _, err = self.lines("b", "--media-root", self.media, "--model-dir", "m")
        self.assertEqual(rc, 2)
        self.assertIn("the scan of film 2 is incomplete", err)
        self.assertFalse(os.path.exists(self.work))

    def test_each_part_names_what_it_needs_and_exactly_one_film_is_given(self):
        self.write(os.path.join(self.out, "film-2.json"), SCAN)
        self.assertIn("--part b needs --media-root and --model-dir", self.lines("b")[2])
        self.assertIn("no B part for film 2 (run --part b first)", self.lines("a")[2])
        self.write(os.path.join(self.work, "b.json"), {"candidates": []})
        self.assertIn("--part a needs --lid-dir", self.lines("a")[2])
        self.assertIn("no A part for film 2 (run --part a first)", self.lines("merge")[2])
        for film in ((), ("--film-id", "2", "--sidecar", "199")):
            self.assertEqual(self.lines("b", film=film)[::2], (2, "give exactly one of --film-id and --sidecar\n"))


if __name__ == "__main__":
    unittest.main()
