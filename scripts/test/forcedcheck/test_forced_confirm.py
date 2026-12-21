"""The confirm step (K1a-2) of forced_check.py: A (VoxLingua107) and B (Whisper language detection) on the flagged clips, with
both models stubbed. No faster-whisper, torch or SpeechBrain, no audio."""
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
import forced_check as fc  # noqa: E402
from test_forced_check import meter, run_main, seg, write_export  # noqa: E402

EN, FR, HI = ("<|en|>", 0.9), ("<|fr|>", 0.7), ("<|hi|>", 0.8)


def rows(*pairs):
    """detect_language rows, best first, with the rest of the languages filled in below."""
    return sorted(pairs, key=lambda x: -x[1]) + [("<|x%d|>" % i, 0.001) for i in range(10)]


def flagged(start, end, *flags):
    return dict(seg(start, end), flags=list(flags or ["window_language"]))


FILM = {"film": {"media_file_id": 2}, "incomplete": False,
        "segments": [seg(0, 1000), flagged(5000, 9000), dict(flagged(10000, 13000, "untranscribed"), untranscribed=True), flagged(20000, 80000)],
        "kcheck": {"stretches": [{"start_ms": 100, "end_ms": 3100}], "lines": [{"start_ms": 5500, "end_ms": 7500, "text": "Bonjour"},
                                                                                  {"start_ms": 30000, "end_ms": 32000, "text": "Salut"}]}}


class Selection(unittest.TestCase):
    def test_the_flagged_segments_then_the_stretches_then_the_lines_with_ids_and_refs(self):
        items = fc.select_clips(FILM)
        self.assertEqual([(i["id"], i["kind"], i["ref"], i["transcribe"]) for i in items],
                         [(0, "segment", 1, False), (1, "segment", 2, False), (2, "segment", 3, False), (3, "stretch", 0, False),
                          (4, "line", 0, True), (5, "line", 1, True)])
        self.assertEqual((items[1]["start_ms"], items[1]["end_ms"]), (10000, 13000))  # the untranscribed one is covered

    def test_a_plain_film_has_no_kcheck_clips(self):
        self.assertEqual(fc.select_clips({"segments": [flagged(0, 1000)]}), [
            {"id": 0, "kind": "segment", "ref": 0, "start_ms": 0, "end_ms": 1000, "transcribe": False}])
        self.assertEqual(fc.select_clips({"segments": [seg()], "kcheck": {}}), [])

    def test_a_clip_is_the_first_30_seconds_of_the_span(self):
        self.assertEqual(fc.clip_span({"start_ms": 20000, "end_ms": 80000}), (20000, 50000))
        self.assertEqual(fc.clip_span({"start_ms": 20000, "end_ms": 50000}), (20000, 50000))
        self.assertEqual(fc.clip_span({"start_ms": 20000, "end_ms": 21000}), (20000, 21000))


class Records(unittest.TestCase):
    def test_b_keeps_the_top_five_and_finds_p_en_below_them(self):
        r = fc.b_record([("<|fr|>", 0.5)] + [("<|x%d|>" % i, 0.1) for i in range(6)] + [("<|en|>", 0.01)])
        self.assertEqual((r["lang"], r["p"], r["p_en"], r["pass"]), ("fr", 0.5, 0.01, "language"))
        self.assertEqual(r["top"], [["fr", 0.5], ["x0", 0.1], ["x1", 0.1], ["x2", 0.1], ["x3", 0.1]])
        self.assertNotIn("transcript", r)

    def test_b_marks_a_transcript_pass(self):
        r = fc.b_record(rows(FR, EN), "Bonjour")
        self.assertEqual((r["pass"], r["transcript"], r["lang"], r["p_en"]), ("language+transcript", "Bonjour", "en", 0.9))
        self.assertEqual(fc.b_record(rows(EN), "")["pass"], "language+transcript")  # an empty transcript is still a transcript pass

    def test_a_reads_its_labels_like_the_bench_does(self):
        labels = ["ab: Abkhazian", "en: English", "fr: French"]
        self.assertEqual(fc.a_record(labels, [0.01, 0.2, 0.79]), {"lang": "fr", "p": 0.79, "p_en": 0.2, "pass": "language"})
        self.assertEqual(fc.a_record(labels, [0.01, 0.95, 0.04])["lang"], "en")

    def test_a_needs_exactly_one_english_label(self):
        for labels in (["ab: Abkhazian", "fr: French"], ["en: English", "en: English again"]):
            with self.assertRaisesRegex(RuntimeError, "expected one English label"):
                fc.a_record(labels, [0.5, 0.5])

    def test_part_cost_is_wall_cpu_passes_and_seconds_per_pass(self):
        p1, p2 = fc.bench.Phase(), fc.bench.Phase()
        p1.wall, p1.cpu, p2.wall, p2.cpu = 6.0, 11.0, 4.0, 9.0
        self.assertEqual(fc.part_cost("m", [p1, p2], 5, 2048, x=1), {"x": 1, "model": "m", "passes": 5, "wall_seconds": 10.0, "cpu_seconds": 20.0,
                                                                    "wall_per_pass": 2.0, "peak_rss_kb": 2048})
        self.assertIsNone(fc.part_cost("m", [p1], 0, 1)["wall_per_pass"])


class Audio:
    def __init__(self, tag):
        self.tag = tag

    def tofile(self, path):
        with open(path, "wb") as f:
            f.write(self.tag.encode())


class StubKit:
    def __init__(self, fail_audio=None, fail_encode=None, by_start=None):
        self.heard, self.transcribed, self.fail_audio, self.fail_encode = [], [], fail_audio, fail_encode
        self.by_start = by_start or {}

    def audio(self, start, end):
        self.heard.append((start, end))
        if start == self.fail_audio:
            raise RuntimeError("decode failed")
        return Audio("%d-%d" % (start, end))

    def encode(self, audio):
        if audio.tag.startswith("%d-" % (self.fail_encode or -1)):
            raise RuntimeError("encode failed")
        return audio.tag

    def languages(self, enc):
        return self.by_start.get(int(enc.split("-")[0]), rows(EN, FR))

    def transcribe(self, enc, lang):
        self.transcribed.append((enc, lang))
        return "said in " + lang


class ConfirmB(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(lambda: shutil.rmtree(self.tmp))

    def test_every_clip_is_decoded_once_encoded_once_and_kept_for_a(self):
        kit = StubKit(by_start={5500: rows(("<|fr|>", 0.95), EN)})
        items = fc.run_confirm_b(kit, fc.select_clips(FILM), os.path.join(self.tmp, "clips"), meter())
        self.assertEqual(kit.heard, [(5000, 9000), (10000, 13000), (20000, 50000), (100, 3100), (5500, 7500), (30000, 32000)])
        self.assertEqual([(i["id"], i["file"]) for i in items], [(n, "%04d.f32" % n) for n in range(6)])
        with open(os.path.join(self.tmp, "clips", "0002.f32"), "rb") as f:
            self.assertEqual(f.read(), b"20000-50000")  # the first 30 s, as heard

    def test_only_the_lines_are_transcribed_and_each_record_says_which_pass_ran(self):
        kit = StubKit(by_start={5500: rows(("<|fr|>", 0.95), EN)})
        items = fc.run_confirm_b(kit, fc.select_clips(FILM), os.path.join(self.tmp, "c"), meter())
        self.assertEqual(kit.transcribed, [("5500-7500", "fr"), ("30000-32000", "en")])
        self.assertEqual([i["b"]["pass"] for i in items], ["language"] * 4 + ["language+transcript"] * 2)
        self.assertEqual(items[4]["b"]["transcript"], "said in fr")
        self.assertEqual(items[0]["b"]["lang"], "en")

    def test_a_failed_decode_or_encode_is_recorded_and_the_rest_goes_on(self):
        kit = StubKit(fail_audio=10000, fail_encode=20000)
        items = fc.run_confirm_b(kit, fc.select_clips(FILM), os.path.join(self.tmp, "c"), meter())
        self.assertEqual(items[1]["error"], "decode failed")
        self.assertNotIn("file", items[1])
        self.assertEqual(items[2]["error"], "encode failed")
        self.assertEqual(items[2]["file"], "0002.f32")  # decoded, so A can still hear it
        self.assertNotIn("b", items[2])
        self.assertEqual([i["b"]["lang"] for i in items if "b" in i], ["en"] * 4)

    def test_the_pause_is_waited_at_every_clip(self):
        m, waits = meter(), []
        m.pauser.wait = lambda: waits.append(1)
        fc.run_confirm_b(StubKit(), fc.select_clips(FILM), os.path.join(self.tmp, "c"), m)
        self.assertEqual(len(waits), 6)

    def test_progress_is_logged_every_25_clips(self):
        items = [{"id": i, "kind": "segment", "ref": i, "start_ms": i, "end_ms": i + 10, "transcribe": False} for i in range(26)]
        log = []
        fc.run_confirm_b(StubKit(), items, os.path.join(self.tmp, "c"), meter(), log.append)
        self.assertEqual(log, ["B: 25 of 26 clips"])


class StubClassifier:
    labels = ["en: English", "fr: French"]

    def __init__(self, fail_on=None):
        self.fail_on, self.heard = fail_on, []

    def classify(self, samples):
        self.heard.append(samples)
        if samples == "0001.f32":
            raise RuntimeError("classify failed")
        return {"0000.f32": [0.99, 0.01], "0002.f32": [0.3, 0.7]}.get(samples, [0.5, 0.5])


class ConfirmA(unittest.TestCase):
    ITEMS = [{"id": 0, "file": "0000.f32"}, {"id": 1, "file": "0001.f32"}, {"id": 2, "file": "0002.f32"}, {"id": 3, "error": "decode failed"}]

    def test_a_runs_on_every_decoded_clip_and_skips_the_others(self):
        c = StubClassifier()
        out = fc.run_confirm_a(c, self.ITEMS, "dir", lambda p: os.path.basename(p), meter())
        self.assertEqual(c.heard, ["0000.f32", "0001.f32", "0002.f32"])
        self.assertEqual(out["0"], {"lang": "en", "p": 0.99, "p_en": 0.99, "pass": "language"})
        self.assertEqual(out["2"]["lang"], "fr")
        self.assertNotIn("3", out)

    def test_a_failure_is_recorded_on_its_clip_and_the_rest_goes_on(self):
        out = fc.run_confirm_a(StubClassifier(), self.ITEMS, "dir", lambda p: os.path.basename(p), meter())
        self.assertEqual(out["1"], {"error": "classify failed"})
        self.assertIn("p_en", out["2"])

    def test_a_clip_that_cannot_be_loaded_is_a_failure_too(self):
        def load(path):
            raise OSError("gone")
        self.assertEqual(fc.run_confirm_a(StubClassifier(), self.ITEMS[:1], "dir", load, meter()), {"0": {"error": "gone"}})


def rec(kind, ref, a=None, b=None, start=0, end=1000, **kw):
    return dict({"id": ref, "kind": kind, "ref": ref, "start_ms": start, "end_ms": end, "flags": None, "a": a, "b": b, "error": None}, **kw)


def en(p):
    return {"lang": "en", "p": p, "p_en": p}


class Projection(unittest.TestCase):
    def test_the_bars_are_at_or_over_and_the_b_arithmetic_counts_the_skipped_ones_only(self):
        film = {"segments": [], "kcheck": {}}
        records = [rec("segment", 0, en(0.9), en(0.1)),     # at 0.90 only; B calls it foreign
                   rec("segment", 1, en(0.95), en(0.5)),    # at 0.90 and 0.95; B unsure (1 - 0.5 is under 0.8)
                   rec("segment", 2, en(0.99), en(0.2)),    # all three; B foreign (1 - 0.2 = 0.8 exactly)
                   rec("segment", 3, en(0.8999), en(0.0)),  # under every bar
                   rec("segment", 4, {"error": "x"}, en(0.0)),  # A failed: never skipped
                   rec("segment", 5, None, None),           # no clip at all
                   rec("stretch", 0, en(0.99), en(0.0))]    # not a flagged segment: not counted
        got = [(p["bar"], p["flagged"], p["skipped"], p["b_not_english"], p["lines"], p["lines_lost"]) for p in fc.projection(film, records)]
        self.assertEqual(got, [(0.9, 6, 3, 2, None, None), (0.95, 6, 2, 1, None, None), (0.99, 6, 1, 1, None, None)])

    def test_a_bar_is_compared_at_nine_places_so_a_float_dust_value_is_over_it(self):
        r = [rec("segment", 0, en(0.95 - 1e-12))]
        self.assertEqual([p["skipped"] for p in fc.projection({"segments": []}, r)], [1, 1, 0])

    def test_a_line_is_lost_when_every_flagged_segment_over_it_is_skipped(self):
        lines = [{"start_ms": 1000, "end_ms": 2000},    # one flagged segment, skipped at 0.9: lost
                 {"start_ms": 5000, "end_ms": 6000},    # two segments, one kept: not lost
                 {"start_ms": 9000, "end_ms": 9500},    # no flagged segment: already unseen, not counted
                 {"start_ms": 12000, "end_ms": 13000}]  # one segment, A under 0.9: kept, not lost
        film = {"segments": [], "kcheck": {"lines": lines}}
        records = [rec("segment", 0, en(0.97), None, start=900, end=2100), rec("segment", 1, en(0.97), None, start=4900, end=5200),
                   rec("segment", 2, en(0.5), None, start=5100, end=5900), rec("segment", 3, en(0.6), None, start=11000, end=14000)]
        got = [(p["lines"], p["lines_lost"]) for p in fc.projection(film, records)]
        self.assertEqual(got, [(4, 1), (4, 1), (4, 0)])  # nothing is over 0.99 here
        records[1] = rec("segment", 1, en(0.5), None, start=4900, end=5200)
        records[2] = rec("segment", 2, en(0.995), None, start=5100, end=5900)
        records[0] = rec("segment", 0, en(0.92), None, start=900, end=2100)
        self.assertEqual([p["lines_lost"] for p in fc.projection(film, records)], [1, 0, 0])

    def test_a_line_that_only_touches_a_segment_is_not_over_it(self):
        film = {"segments": [], "kcheck": {"lines": [{"start_ms": 1000, "end_ms": 2000}]}}
        self.assertEqual([p["lines_lost"] for p in fc.projection(film, [rec("segment", 0, en(0.99), None, start=2000, end=3000)])], [0, 0, 0])

    def test_kcheck_a_counts_english_stretches_and_foreign_lines_at_the_08_bar(self):
        records = [rec("stretch", i, en(p)) for i, p in enumerate((0.8, 0.79, 0.99))] + \
                  [rec("line", i, en(p)) for i, p in enumerate((0.2, 0.21, 0.0))] + [rec("line", 3, None), rec("segment", 0, en(0.0))]
        self.assertEqual(fc.kcheck_a(records), {"stretches": 3, "stretches_english": 2, "lines": 4, "lines_foreign": 2})


def parts(film=FILM, **errors):
    items = [dict(i, file="%04d.f32" % i["id"], b=fc.b_record(rows(EN, FR), "t" if i["transcribe"] else None)) for i in fc.select_clips(film)]
    cost_b = {"model": "large-v3", "passes": len(items), "wall_seconds": 120.0, "cpu_seconds": 230.0, "wall_per_pass": 20.0, "peak_rss_kb": 3 * 1048576,
              "decode_wall_seconds": 12.0}
    results = {str(i["id"]): dict(en(0.95), **{"pass": "language"}) for i in items}
    cost_a = {"model": "a", "passes": len(items), "wall_seconds": 30.0, "cpu_seconds": 50.0, "wall_per_pass": 5.0, "peak_rss_kb": 2 * 1048576}
    return {"items": items, "cost": cost_b, "versions": {"numpy": "2"}}, {"results": results, "cost": cost_a, "versions": {"torch": "2.2.2"}}


class Assemble(unittest.TestCase):
    def test_each_record_carries_both_models_and_the_flags_of_its_segment(self):
        b, a = parts()
        r = fc.assemble(FILM, b, a)
        self.assertEqual([x["kind"] for x in r["records"]], ["segment"] * 3 + ["stretch"] + ["line"] * 2)
        self.assertEqual(r["records"][1]["flags"], ["untranscribed"])
        self.assertIsNone(r["records"][3]["flags"])
        self.assertEqual((r["records"][4]["b"]["pass"], r["records"][0]["b"]["pass"]), ("language+transcript", "language"))
        self.assertEqual(r["records"][0]["a"]["lang"], "en")
        self.assertEqual((r["models"]["A"]["name"], r["models"]["B"]["name"]), ("voxlingua107-ecapa", "large-v3"))
        self.assertEqual((r["versions"], r["errors"]), ({"a": {"torch": "2.2.2"}, "b": {"numpy": "2"}}, {"a": 0, "b": 0}))
        json.dumps(r)

    def test_errors_of_both_models_are_counted_and_their_records_kept(self):
        b, a = parts()
        b["items"][0].pop("b")
        b["items"][0]["error"] = "decode failed"
        a["results"]["2"] = {"error": "classify failed"}
        del a["results"]["0"]
        r = fc.assemble(FILM, b, a)
        self.assertEqual(r["errors"], {"a": 1, "b": 1})
        self.assertIsNone(r["records"][0]["a"])
        self.assertEqual(r["records"][0]["error"], "decode failed")

    def test_the_lines_the_owner_pastes_back(self):
        lines = fc.confirm_lines(fc.assemble(FILM, *parts()))
        self.assertEqual(lines[0], "film 2 confirm A (VoxLingua107 ECAPA, PyTorch): 30 s wall (50 s cpu), 6 passes, 5.00 s per pass; peak RSS 2048 MB")
        self.assertEqual(lines[1], "film 2 confirm B (large-v3, language only; transcripts on 2 K-check lines): 120 s wall (230 s cpu), 6 passes, "
                                   "20.00 s per pass; decode 12 s; peak RSS 3072 MB")
        self.assertEqual(lines[2], "film 2 would skip at A p(en) >= 0.90: 3 of 3 flagged clips; B calls 0 of them not English; 2 of 2 eligible cue lines lost")
        self.assertIn("p(en) >= 0.95: 3 of 3", lines[3])
        self.assertIn("p(en) >= 0.99: 0 of 3 flagged clips; B calls 0 of them not English; 0 of 2 eligible cue lines lost", lines[4])
        self.assertEqual(lines[5], "film 2 K-check A (reported, not gated): 1 of 1 stretches English at p(en) >= 0.8")
        self.assertEqual(lines[6], "film 2 K-check A (reported, not gated): 0 of 2 lines foreign (1 - p(en) >= 0.8)")
        self.assertEqual(len(lines), 7)

    def test_a_film_without_kcheck_clips_prints_no_kcheck_or_line_clauses_and_failures_are_named(self):
        film = {"film": {"media_file_id": 7}, "segments": [flagged(0, 1000)]}
        b, a = parts(film)
        a["results"]["0"] = {"error": "x"}
        lines = fc.confirm_lines(fc.assemble(film, b, a))
        self.assertTrue(all("cue lines" not in x for x in lines[2:5]))
        self.assertEqual(len([x for x in lines if "K-check A" in x]), 0)
        self.assertEqual(lines[-1], "film 7 confirm: 0 clip(s) failed in B, 1 in A")
        self.assertIn("would skip at A p(en) >= 0.90: 0 of 1 flagged clips", lines[2])


class Cli(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(lambda: shutil.rmtree(self.tmp))
        self.export, self.out = os.path.join(self.tmp, "export"), os.path.join(self.tmp, "out")
        write_export(self.export)
        os.makedirs(self.out)
        self.work = os.path.join(self.out, "confirm-2")

    def confirm(self, part, *extra, film="--sidecar", fid="199"):
        return run_main(["confirm", "--part", part, "--export", self.export, film, fid, "--out-dir", self.out, *extra])

    def write(self, path, obj):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w") as f:
            json.dump(obj, f)

    def test_a_missing_scan_result_is_refused_before_any_model_is_loaded(self):
        rc, out, err = self.confirm("b", "--media-root", self.tmp, "--model-dir", "m")
        self.assertEqual((rc, out), (2, ""))
        self.assertIn("no scan result for film 2 (run kcheck or scan first)", err)
        self.assertEqual(self.confirm("merge", film="--film-id", fid="2")[0], 2)

    def test_an_incomplete_scan_is_refused(self):
        self.write(os.path.join(self.out, "film-2.json"), dict(FILM, incomplete=True))
        rc, _, err = self.confirm("merge")
        self.assertEqual(rc, 2)
        self.assertIn("the scan of film 2 is incomplete: rerun it before confirming", err)

    def test_b_and_a_name_what_they_need_and_merge_needs_both_parts(self):
        self.write(os.path.join(self.out, "film-2.json"), FILM)
        self.assertIn("--part b needs --media-root and --model-dir", self.confirm("b")[2])
        self.write(os.path.join(self.work, "b.json"), parts()[0])
        self.assertIn("--part a needs --lid-dir", self.confirm("a")[2])
        self.assertIn("no A part for film 2 (run --part a first)", self.confirm("merge")[2])
        shutil.rmtree(self.work)
        self.assertIn("no B part for film 2 (run --part b first)", self.confirm("a", "--lid-dir", "x")[2])

    def test_merge_writes_the_confirm_json_prints_the_lines_and_removes_the_audio(self):
        self.write(os.path.join(self.out, "film-2.json"), FILM)
        b, a = parts()
        self.write(os.path.join(self.work, "b.json"), b)
        self.write(os.path.join(self.work, "a.json"), a)
        self.write(os.path.join(self.work, "clips", "0000.f32"), 1)
        rc, out, _ = self.confirm("merge")
        self.assertEqual(rc, 0)
        self.assertIn("film 2 confirm A (VoxLingua107 ECAPA, PyTorch)", out)
        self.assertIn("film 2 would skip at A p(en) >= 0.99", out)
        with open(os.path.join(self.out, "film-2.confirm.json")) as f:
            r = json.load(f)
        self.assertEqual((len(r["records"]), r["errors"], r["settings"]["skip_bars"]), (6, {"a": 0, "b": 0}, [0.9, 0.95, 0.99]))
        self.assertFalse(os.path.exists(self.work))

    def test_a_clip_that_failed_makes_the_merge_exit_1_but_the_result_is_kept(self):
        self.write(os.path.join(self.out, "film-2.json"), FILM)
        b, a = parts()
        a["results"]["0"] = {"error": "x"}
        self.write(os.path.join(self.work, "b.json"), b)
        self.write(os.path.join(self.work, "a.json"), a)
        rc, out, _ = self.confirm("merge")
        self.assertEqual(rc, 1)
        self.assertIn("film 2 confirm: 0 clip(s) failed in B, 1 in A", out)
        self.assertTrue(os.path.exists(os.path.join(self.out, "film-2.confirm.json")))

    def test_report_prints_the_confirm_lines_and_does_not_take_the_confirm_file_for_a_scan(self):
        with open(os.path.join(self.out, "film-2.confirm.json"), "w") as f:
            json.dump(fc.assemble(FILM, *parts()), f)
        rc, out, err = run_main(["report", "--export", self.export, "--out-dir", self.out])
        self.assertEqual(rc, 0)
        self.assertIn("film 2 confirm B (large-v3, language only", out)
        self.assertNotIn("scan ", out.split("film 2 confirm A")[0])
        self.assertIn("no result yet for sidecar(s) 144, 199", out)
        self.assertEqual(err, "")


class FakeClassifier:
    labels = ["en: English", "fr: French"]

    def classify(self, samples):
        return [0.1, 0.9]


class Smoke(unittest.TestCase):
    def test_a_smoke_loads_the_classifier_and_classifies_the_tone_and_reports_the_top_language_and_seconds(self):
        ticks = iter([10.0, 13.25])
        self.assertEqual(fc.smoke_a(FakeClassifier, "tone", clock=lambda: next(ticks)), ("fr", 3.25))

    def test_b_smoke_loads_the_model_and_detects_the_silence(self):
        heard = []
        ticks = iter([0.0, 12.0])
        self.assertEqual(fc.smoke_b(lambda: (lambda audio: heard.append(audio) or rows(EN, FR)), "silence", clock=lambda: next(ticks)), ("en", 12.0))
        self.assertEqual(heard, ["silence"])

    def run_smoke(self, part, *extra):
        return run_main(["smoke", "--part", part, *extra])

    def test_the_command_prints_one_ok_line(self):
        with mock.patch.object(fc, "synthetic_audio", lambda kind: kind), mock.patch.object(fc, "Classifier", lambda d: FakeClassifier()):
            rc, out, err = self.run_smoke("a", "--lid-dir", "x")
        self.assertEqual((rc, err), (0, ""))
        self.assertRegex(out, r"^A smoke: OK \(fr, [0-9.]+ s\)\n$")
        with mock.patch.object(fc, "synthetic_audio", lambda kind: kind), mock.patch.object(fc, "load_b_languages", lambda d: lambda audio: rows(EN)):
            rc, out, _ = self.run_smoke("b", "--model-dir", "m")
        self.assertEqual(rc, 0)
        self.assertRegex(out, r"^B smoke: OK \(en, [0-9.]+ s\)\n$")

    def test_a_runtime_that_cannot_load_dies_with_its_error_and_no_ok_line(self):
        def broken(d):
            raise ImportError("torch 2.2.2 and speechbrain do not fit")
        with mock.patch.object(fc, "synthetic_audio", lambda kind: kind), mock.patch.object(fc, "Classifier", broken):
            rc, out, err = self.run_smoke("a", "--lid-dir", "x")
        self.assertEqual((rc, out), (1, ""))
        self.assertEqual(err, "A smoke: FAILED: ImportError: torch 2.2.2 and speechbrain do not fit\n")

    def test_a_model_that_cannot_detect_dies_with_its_error(self):
        def broken(d):
            raise RuntimeError("model.bin is truncated")
        with mock.patch.object(fc, "synthetic_audio", lambda kind: kind), mock.patch.object(fc, "load_b_languages", broken):
            rc, out, err = self.run_smoke("b", "--model-dir", "m")
        self.assertEqual((rc, out, err), (1, "", "B smoke: FAILED: RuntimeError: model.bin is truncated\n"))

    def test_a_classifier_with_no_english_label_fails_the_smoke_too(self):
        class NoEnglish(FakeClassifier):
            labels = ["fr: French", "de: German"]
        with mock.patch.object(fc, "synthetic_audio", lambda kind: kind), mock.patch.object(fc, "Classifier", lambda d: NoEnglish()):
            rc, _, err = self.run_smoke("a", "--lid-dir", "x")
        self.assertEqual(rc, 1)
        self.assertIn("expected one English label", err)

    def test_each_part_names_the_directory_it_needs(self):
        self.assertIn("--part a needs --lid-dir", self.run_smoke("a")[2])
        self.assertIn("--part b needs --model-dir", self.run_smoke("b")[2])
        self.assertEqual(self.run_smoke("a")[0], 2)

    def test_the_synthetic_audio_is_two_seconds_at_16_khz(self):
        try:
            import numpy  # noqa: F401
        except ImportError:
            self.skipTest("numpy is not installed here")
        self.assertEqual((len(fc.synthetic_audio("tone")), len(fc.synthetic_audio("silence"))), (32000, 32000))
        self.assertGreater(float(abs(fc.synthetic_audio("tone")).max()), 0.05)
        self.assertEqual(float(abs(fc.synthetic_audio("silence")).max()), 0.0)


class Pins(unittest.TestCase):
    def read(self, name):
        with open(os.path.join(HERE, "..", "..", "forcedcheck", name), encoding="utf-8") as f:
            return f.read()

    def test_a_revision_is_the_one_fetch_lid_downloads(self):
        self.assertIn("fetch_repo %s %s " % (fc.A_MODEL["repo"], fc.A_MODEL["revision"]), self.read("bench-models.sh"))

    def test_a_venv_lock_is_hashed_pytorch_222_with_numpy_1_and_no_onnx(self):
        pins = [x for x in self.read("bench-mac-a-requirements.lock").splitlines() if x and not x.startswith("#")]
        self.assertTrue(all(" --hash=sha256:" in x for x in pins))
        names = {x.split("==")[0]: x.split("==")[1].split()[0] for x in pins}
        self.assertEqual((names["torch"], names["torchaudio"], names["speechbrain"]), ("2.2.2", "2.2.2", "1.0.3"))
        self.assertTrue(names["numpy"].startswith("1."))
        self.assertFalse([n for n in names if "onnx" in n])
        self.assertFalse([n for n in names if n in ("soundfile", "cffi")])  # 1.1.2's, not 1.0.3's
        # 1.0.3 imports requests without declaring it, which huggingface_hub 0.x brings: held at 0.x, with requests locked
        self.assertTrue(names["huggingface-hub"].startswith("0.") and "requests" in names)


if __name__ == "__main__":
    unittest.main()
