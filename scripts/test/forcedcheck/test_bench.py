import contextlib
import io
import json
import os
import shutil
import sys
import tempfile
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "forcedcheck"))
import bench  # noqa: E402


CHUNK = 600000


class SpeechWindows(unittest.TestCase):
    def test_hops_one_second_apart_and_a_tail_window_ending_at_the_stretch_end(self):
        self.assertEqual(bench.speech_windows([(0, 3500)], CHUNK), [0, 1000, 1500])
        self.assertEqual(bench.speech_windows([(500, 3500)], CHUNK), [500, 1500])  # 1500 is the tail: no duplicate

    def test_a_stretch_exactly_one_window_long_has_one(self):
        self.assertEqual(bench.speech_windows([(4000, 6000)], CHUNK), [4000])

    def test_a_short_stretch_gets_one_window_centred_on_it(self):
        self.assertEqual(bench.speech_windows([(10000, 11200)], CHUNK), [9600])

    def test_a_short_stretch_at_the_start_of_a_chunk_is_clamped(self):
        self.assertEqual(bench.speech_windows([(0, 1200)], CHUNK), [0])

    def test_a_short_stretch_at_the_end_of_a_chunk_is_clamped(self):
        self.assertEqual(bench.speech_windows([(CHUNK - 1200, CHUNK)], CHUNK), [CHUNK - 2000])

    def test_a_tail_window_is_never_past_the_chunk(self):
        for w in bench.speech_windows([(0, 900), (CHUNK - 3500, CHUNK)], CHUNK):
            self.assertTrue(0 <= w and w + 2000 <= CHUNK)

    def test_every_stretch_has_a_window_and_windows_stay_in_order(self):
        w = bench.speech_windows([(0, 1500), (2500, 3000), (8000, 12500)], CHUNK)
        self.assertEqual(w, sorted(w))
        self.assertEqual([x for x in w if x < 8000], [0, 1750])  # centred and clamped; centred on 2.75 s
        self.assertEqual([x for x in w if x >= 8000], [8000, 9000, 10000, 10500])

    def test_merging_and_the_recount_take_tail_windows_in_their_stride(self):
        starts = bench.speech_windows([(0, 3500)], CHUNK)
        self.assertEqual(bench.merge_windows(starts), [(0, 3500)])
        windows = [(s, 0.2 if s == 1500 else 0.99) for s in starts]
        self.assertEqual(bench.wide_net(windows, 0.5), [(1500, 3500)])
        self.assertEqual(bench.wide_net(windows, 0.9), [(1500, 3500)])


class MergeWindows(unittest.TestCase):
    def test_overlapping_windows_merge_into_one_clip(self):
        self.assertEqual(bench.merge_windows([0, 1000, 2000]), [(0, 4000)])

    def test_touching_windows_merge(self):
        self.assertEqual(bench.merge_windows([0, 2000]), [(0, 4000)])

    def test_a_gap_starts_a_new_clip(self):
        self.assertEqual(bench.merge_windows([0, 3000]), [(0, 2000), (3000, 5000)])

    def test_a_clip_is_at_most_ten_seconds(self):
        self.assertEqual(bench.merge_windows(list(range(0, 9000, 1000))), [(0, 10000)])
        self.assertEqual(bench.merge_windows([0, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000]),
                         [(0, 10000), (9000, 11000)])

    def test_every_clip_is_within_the_limit_on_a_long_run(self):
        clips = bench.merge_windows(list(range(0, 60000, 1000)))
        self.assertTrue(all(b - a <= 10000 for a, b in clips))
        self.assertEqual(clips[0][0], 0)
        self.assertEqual(clips[-1][1], 61000)

    def test_unsorted_input_and_nothing(self):
        self.assertEqual(bench.merge_windows([3000, 0]), [(0, 2000), (3000, 5000)])
        self.assertEqual(bench.merge_windows([]), [])


class WideNet(unittest.TestCase):
    WINDOWS = [(0, 0.99), (1000, 0.95), (2000, 0.9), (3000, 0.5), (4000, 0.1), (9000, 0.3)]

    def test_below_the_threshold_only(self):
        self.assertEqual(bench.wide_net(self.WINDOWS, 0.9), [(3000, 6000), (9000, 11000)])

    def test_the_threshold_itself_is_not_in_the_net(self):
        self.assertEqual(bench.wide_net([(0, 0.9)], 0.9), [])

    def test_the_stricter_recount_from_the_same_windows(self):
        self.assertEqual(bench.wide_net(self.WINDOWS, 0.5), [(4000, 6000), (9000, 11000)])


class EnglishLabel(unittest.TestCase):
    def test_finds_the_code(self):
        self.assertEqual(bench.english_label({"de: German": 1, "en: English": 20, "eo: Esperanto": 21}), "en: English")

    def test_needs_exactly_one(self):
        with self.assertRaises(RuntimeError):
            bench.english_label({"de: German": 1})
        with self.assertRaises(RuntimeError):
            bench.english_label({"en: English": 1, "en: Other": 2})


class ChooseClips(unittest.TestCase):
    CLIPS = [(i * 20000, i * 20000 + 4000) for i in range(30)]

    def test_twenty_clips_in_film_order_and_repeatable(self):
        a, padded = bench.choose_clips(self.CLIPS, [])
        b, _ = bench.choose_clips(self.CLIPS, [])
        self.assertEqual(len(a), 20)
        self.assertEqual(a, b)
        self.assertEqual(a, sorted(a))
        self.assertEqual(padded, 0)
        self.assertTrue(set(a) <= set(self.CLIPS))

    def test_fewer_clips_are_topped_up_with_the_least_english_windows(self):
        clips = [(0, 4000)]
        windows = [(100000 + i * 3000, 0.5 + i / 100.0) for i in range(30)] + [(1000, 0.0)]
        chosen, padded = bench.choose_clips(clips, windows, n=5)
        self.assertEqual(len(chosen), 5)
        self.assertEqual(padded, 4)
        self.assertEqual(chosen[0], (0, 4000))
        self.assertNotIn((1000, 3000), chosen)  # overlaps the clip already chosen
        self.assertIn((100000, 102000), chosen)

    def test_a_film_with_nothing_gives_nothing(self):
        self.assertEqual(bench.choose_clips([], [], n=5), ([], 0))


SRT = """1
00:00:01,000 --> 00:00:03,000
Hello there my friend

2
00:00:04,000 --> 00:00:04,500
Too short

3
00:00:05,000 --> 00:00:07,000
Hi

4
00:00:08,000 --> 00:00:10,000
- Where are you going now?
"""


class Cues(unittest.TestCase):
    def test_counts_cues_with_three_words_and_a_second(self):
        self.assertEqual(bench.count_eligible(SRT), 2)

    def test_the_offset_is_applied_as_served(self):
        self.assertEqual(bench.count_eligible(SRT, -9500), 0)  # cues 1-3 end before 0 and are dropped; cue 4 is left 0.5 s long

    def test_cue_stats_mean_and_candidates(self):
        forced = [{"offset_ms": 0, "cues_text": SRT}, {"offset_ms": None, "cues_text": SRT.split("\n\n")[0]}]
        s = bench.cue_stats(forced, [3, 1, 2], 1100)
        self.assertEqual(s["forced_files"], 2)
        self.assertEqual(s["eligible_total"], 3)
        self.assertAlmostEqual(s["mean_eligible_cues"], 1.5)
        self.assertEqual(s["films_with_candidates"], 3)
        self.assertAlmostEqual(s["mean_os_candidates_raw"], 2.0)
        self.assertAlmostEqual(s["mean_os_candidates"], 3.0)  # the film with 3 counts as 6
        self.assertEqual(s["library_films"], 1100)

    def test_no_files_means_zero_not_a_division_error(self):
        s = bench.cue_stats([], [], 10)
        self.assertEqual((s["mean_eligible_cues"], s["mean_os_candidates"]), (0.0, 0.0))


class CorrectedCandidates(unittest.TestCase):
    def test_films_at_or_over_the_cap_count_as_at_least_twice_the_cap(self):
        self.assertEqual(bench.corrected_candidates([1, 2, 3, 8]), (1 + 2 + 6 + 8) / 4.0)

    def test_films_under_the_cap_keep_their_length(self):
        self.assertEqual(bench.corrected_candidates([1, 2]), 1.5)

    def test_stats_carry_both_means_and_the_projection_rises(self):
        forced = [{"offset_ms": 0, "cues_text": SRT}]
        capped = bench.cue_stats(forced, [3, 3, 8, 1], 100)
        self.assertEqual(capped["films_at_cap"], 3)
        self.assertEqual(capped["mean_os_candidates_raw"], 3.75)
        self.assertEqual(capped["mean_os_candidates"], 5.25)
        raw = bench.project(0, 0, 10, capped["mean_os_candidates_raw"], 1, 1)
        fixed = bench.project(0, 0, 10, capped["mean_os_candidates"], 1, 1)
        self.assertEqual(raw["passes_per_film"], 37.5)
        self.assertEqual(fixed["passes_per_film"], 52.5)
        self.assertGreater(fixed["cpu_seconds_per_film"], raw["cpu_seconds_per_film"])

    def test_the_report_summary_prints_both_means(self):
        with tempfile.TemporaryDirectory() as tmp:
            Report().make_work(tmp)
            with open(os.path.join(tmp, "in", "os.txt"), "w") as f:
                f.write("3\n1\n")
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                bench.main(["report", "--in-dir", os.path.join(tmp, "in"), "--out-dir", os.path.join(tmp, "out")],
                           work_root=os.path.realpath(tmp) + "/")
            self.assertIn("2.00 stored", buf.getvalue())
            self.assertIn("3.50 corrected", buf.getvalue())


class Projection(unittest.TestCase):
    def test_passes_cost_and_backfill(self):
        p = bench.project(map_cpu_s=600, wide_clips=100, mean_cues=40, mean_os=2.5, cpu_per_pass=10, films=1000)
        self.assertEqual(p["passes_per_film"], 200)  # 100 + 40 * 2.5
        self.assertEqual(p["cpu_seconds_per_film"], 2600)  # 600 + 200 * 10
        self.assertAlmostEqual(p["backfill_cpu_hours"], 2600 * 1000 / 3600.0)
        self.assertAlmostEqual(p["backfill_days"], 2600 * 1000 / 3600.0 / 24)
        self.assertEqual(p["gate"], "PASS")  # 2,600 s is under two hours; 722 CPU hours is about 30 days

    def test_candidates_below_one_count_as_one(self):
        p = bench.project(0, 0, 10, 0.0, 1, 1)
        self.assertEqual(p["passes_per_film"], 10)

    def test_the_two_hour_limit_is_inclusive(self):
        self.assertEqual(bench.project(0, 7200, 0, 1, 1, 1)["gate"], "PASS")
        self.assertEqual(bench.project(0, 7201, 0, 1, 1, 1)["gate"], "FAIL")

    def test_the_ninety_day_limit_is_inclusive(self):
        films = 90 * 24  # one CPU hour per film: 2160 films in 2160 hours is exactly 90 days
        self.assertEqual(bench.project(3600, 0, 0, 1, 1, films)["gate"], "PASS")
        self.assertEqual(bench.project(3600, 0, 0, 1, 1, films + 1)["gate"], "FAIL")

    def test_either_limit_fails_it(self):
        self.assertEqual(bench.project(7300, 0, 0, 1, 1, 1)["gate"], "FAIL")
        self.assertEqual(bench.project(1000, 0, 0, 1, 1, 100000)["gate"], "FAIL")


def map_result(windows):
    return {"windows": windows, "decode_vad": {"cpu_seconds": 100.0, "wall_seconds": 110.0},
            "a": {"cpu_seconds": 50.0, "wall_seconds": 60.0}, "paused_seconds": 0.0, "speech_windows": len(windows),
            "wide_net": {"threshold": 0.9, "windows": sum(1 for _, p in windows if p < 0.9),
                         "clips": bench.wide_net(windows, 0.9)}}


CUES = {"mean_eligible_cues": 10.0, "mean_os_candidates": 2.0, "library_films": 100, "forced_files": 5,
        "films_with_candidates": 4}


class Projections(unittest.TestCase):
    WINDOWS = [(0, 0.99), (3000, 0.7), (4000, 0.7), (20000, 0.2), (40000, 0.6)]

    def test_both_nets_use_the_map_cpu_and_the_model_pass_cost(self):
        out = bench.projections(map_result(self.WINDOWS), {"large-v3": {"mean_cpu_per_pass": 20.0}}, CUES)
        full, fallback = out["wide_net_0.9"]["large-v3"], out["fallback_0.5"]["large-v3"]
        self.assertEqual(full["wide_net_clips"], 3)  # (3000-6000), (20000-22000), (40000-42000)
        self.assertEqual(fallback["wide_net_clips"], 1)  # only the 0.2 window is below 0.5
        self.assertEqual(full["map_cpu_seconds"], 150.0)
        self.assertEqual(full["passes_per_film"], 3 + 10 * 2)
        self.assertEqual(fallback["passes_per_film"], 1 + 10 * 2)
        self.assertEqual(full["cpu_seconds_per_film"], 150 + 23 * 20)
        self.assertEqual(fallback["cpu_seconds_per_film"], 150 + 21 * 20)

    def test_the_clips_own_decode_cpu_is_part_of_a_pass(self):
        model = {"mean_cpu_per_pass": 20.0, "mean_cpu_per_pass_with_decode": 22.0}
        out = bench.projections(map_result(self.WINDOWS), {"large-v3": model}, CUES)
        full = out["wide_net_0.9"]["large-v3"]
        self.assertEqual(full["cpu_seconds_per_pass"], 22.0)
        self.assertEqual(full["cpu_seconds_per_film"], 150 + 23 * 22)  # 20 s per pass alone would give 150 + 23 * 20

    def test_a_model_with_no_result_is_reported_not_projected(self):
        out = bench.projections(map_result(self.WINDOWS), {"turbo": {"model": "turbo", "failed": "exit 137"}}, CUES)
        self.assertEqual(out["wide_net_0.9"]["turbo"]["gate"], "NO RESULT")
        self.assertEqual(out["wide_net_0.9"]["turbo"]["failure"]["failed"], "exit 137")


class PauserTests(unittest.TestCase):
    def test_waits_until_the_file_is_gone_and_counts_the_time(self):
        states = iter([True, True, False])
        clock = iter([100.0, 125.0])
        slept = []
        p = bench.Pauser(exists=lambda: next(states), sleep=slept.append, clock=lambda: next(clock), poll=10)
        p.wait()
        self.assertEqual(slept, [10, 10])
        self.assertEqual(p.paused, 25.0)

    def test_no_file_no_wait(self):
        clock = iter([5.0, 5.0])
        p = bench.Pauser(exists=lambda: False, sleep=lambda s: self.fail("slept"), clock=lambda: next(clock))
        p.wait()
        self.assertEqual(p.paused, 0.0)


class PhaseTests(unittest.TestCase):
    def test_accumulates_over_blocks(self):
        ph = bench.Phase()
        with ph:
            sum(range(200000))
        first = ph.cpu
        with ph:
            sum(range(200000))
        self.assertGreater(ph.cpu, first)
        self.assertGreaterEqual(ph.wall, 0.0)
        self.assertEqual(set(ph.as_dict()), {"cpu_seconds", "wall_seconds"})


class Report(unittest.TestCase):
    def make_work(self, tmp, with_turbo=True, failed_large=False):
        os.makedirs(os.path.join(tmp, "in"))
        os.makedirs(os.path.join(tmp, "out"))
        with open(os.path.join(tmp, "in", "forced.jsonl"), "w") as f:
            f.write(json.dumps({"offset_ms": 0, "cues_text": SRT}) + "\n")
        with open(os.path.join(tmp, "in", "os.txt"), "w") as f:
            f.write("2\n4\n")
        with open(os.path.join(tmp, "in", "films.txt"), "w") as f:
            f.write("50\n")
        with open(os.path.join(tmp, "out", "map.json"), "w") as f:
            json.dump(map_result(Projections.WINDOWS), f)
        env = {"peak_rss_kb": 2048000, "cgroup_peak_bytes": None, "nproc": 2}
        one = {"model": "x", "mean_cpu_per_pass": 5.0, "clips": [{}] * 20, "errors": 0, "load": {"cpu_seconds": 30.0},
               "threads": 2, "env": env}
        if with_turbo:
            with open(os.path.join(tmp, "out", "whisper-turbo.json"), "w") as f:
                json.dump(dict(one, model="turbo"), f)
        if failed_large:
            with open(os.path.join(tmp, "out", "whisper-large-v3.failed"), "w") as f:
                f.write("exit 137\n")

    def run_main(self, tmp):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = bench.main(["report", "--in-dir", os.path.join(tmp, "in"), "--out-dir", os.path.join(tmp, "out")],
                            work_root=os.path.realpath(tmp) + "/")
        return rc, buf.getvalue()

    def test_writes_bench_json_and_prints_the_gate_for_both_nets(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.make_work(tmp, failed_large=True)
            rc, text = self.run_main(tmp)
            self.assertEqual(rc, 0)
            self.assertIn("wide_net_0.9:", text)
            self.assertIn("fallback_0.5:", text)
            self.assertIn("turbo     PASS", text)
            self.assertIn("large-v3  NO RESULT", text)
            with open(os.path.join(tmp, "out", "bench.json")) as f:
                result = json.load(f)
            self.assertEqual(result["cues"]["eligible_total"], 2)
            self.assertEqual(result["projection"]["wide_net_0.9"]["turbo"]["passes_per_film"], 3 + 2 * 4.0)  # candidates 2 and 4: 2 and 6
            self.assertEqual(len(result["map"]["windows"]), 5)
            self.assertNotIn("Hello there", json.dumps(result))  # counts only: no subtitle text in the result

    def test_a_missing_map_is_a_failure_not_a_traceback(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.make_work(tmp)
            os.remove(os.path.join(tmp, "out", "map.json"))
            err = io.StringIO()
            with contextlib.redirect_stderr(err):
                rc, _ = self.run_main(tmp)
            self.assertEqual(rc, 1)
            self.assertIn("bench report failed", err.getvalue())


class MainRefusals(unittest.TestCase):
    def refused(self, argv):
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            rc = bench.main(argv)
        return rc, err.getvalue()

    def test_media_outside_media_is_refused(self):
        rc, err = self.refused(["map", "--media", "/etc/passwd", "--lid-dir", "/work/models/x", "--out", "/work/out/m.json"])
        self.assertEqual(rc, 1)
        self.assertIn("must be under", err)

    def test_output_outside_work_is_refused(self):
        rc, _ = self.refused(["map", "--media", "/media/a.mkv", "--lid-dir", "/work/models/x", "--out", "/tmp/m.json"])
        self.assertEqual(rc, 1)

    def test_a_model_directory_outside_work_is_refused(self):
        rc, err = self.refused(["whisper", "--media", "/media/a.mkv", "--map", "/work/out/map.json", "--model", "turbo",
                                "--model-dir", "/etc", "--out", "/work/out/w.json"])
        self.assertEqual(rc, 1)
        self.assertIn("must be under", err)

    def test_report_directories_must_be_under_work(self):
        rc, _ = self.refused(["report", "--in-dir", "/etc", "--out-dir", "/work/out"])
        self.assertEqual(rc, 1)


class Environment(unittest.TestCase):
    def test_reports_what_the_container_sees(self):
        env = bench.environment()
        self.assertGreaterEqual(env["cpu_count"], 1)
        self.assertGreater(env["peak_rss_kb"], 0)
        self.assertIn("cgroup_peak_bytes", env)


class LoadClassifier(unittest.TestCase):
    """A's load against a stand-in shaped like SpeechBrain 1.0.3: from_hparams fetches hyperparams.yaml, then the optional
    custom.py, and each fetch keeps a file already in the savedir, else unlinks the destination and creates it anew."""

    FILES = ("hyperparams.yaml", "embedding_model.ckpt")

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.models = tmp.name
        self.lid = os.path.join(self.models, "vox")
        os.mkdir(self.lid)
        for name in self.FILES:
            with open(os.path.join(self.lid, name), "w") as out:
                out.write(name)
        self.calls = []
        self.between_unlink_and_create = None
        outer = self

        class Classifier:
            @staticmethod
            def from_hparams(source, savedir, overrides, run_opts, local_strategy="symlink"):
                outer.calls.append({"savedir": savedir, "strategy": local_strategy, "found": sorted(os.listdir(savedir))})
                for name in ("hyperparams.yaml", "custom.py", "embedding_model.ckpt"):
                    outer.fetch(os.path.join(source, name), os.path.join(savedir, name), local_strategy)
                lab2ind = {"en: English": 3}
                return types.SimpleNamespace(hparams=types.SimpleNamespace(
                    label_encoder=types.SimpleNamespace(lab2ind=lab2ind)))

        torch = types.SimpleNamespace(set_num_threads=lambda n: None)
        classifiers = types.ModuleType("speechbrain.inference.classifiers")
        classifiers.EncoderClassifier = Classifier
        fetching = types.ModuleType("speechbrain.utils.fetching")
        fetching.LocalStrategy = types.SimpleNamespace(SYMLINK="symlink", COPY="copy")
        stubs = mock.patch.dict(sys.modules, {"torch": torch, "speechbrain.inference.classifiers": classifiers,
                                              "speechbrain.utils.fetching": fetching})
        stubs.start()
        self.addCleanup(stubs.stop)

    def fetch(self, src, dst, strategy):
        if os.path.exists(dst):
            return
        if os.path.lexists(dst):
            os.unlink(dst)
        hook, self.between_unlink_and_create = self.between_unlink_and_create, None
        if hook:
            hook()
        if strategy == "copy":
            shutil.copy(src, dst)
        else:
            os.symlink(src, dst)

    def load(self):
        return bench.load_classifier(self.lid, 1)

    def assert_nothing_left(self):
        self.assertEqual([n for n in os.listdir(self.models) if n.startswith("lid-savedir-")], [])

    def test_copies_into_a_fresh_directory_beside_the_model_and_removes_it(self):
        _, label, index = self.load()
        self.assertEqual((label, index), ("en: English", 3))
        call, = self.calls
        self.assertEqual(call["strategy"], "copy")
        self.assertEqual(call["found"], ["custom.py"])  # empty, so fetch() does not try to copy the file the model lacks
        self.assertEqual(os.path.dirname(call["savedir"]), self.models)
        self.assert_nothing_left()

    def test_what_an_earlier_attempt_left_in_the_old_savedir_is_not_used(self):
        old = os.path.join(self.models, "lid-savedir")
        os.mkdir(old)
        os.symlink(os.path.join(self.lid, "hyperparams.yaml"), os.path.join(old, "hyperparams.yaml"))
        os.symlink(os.path.join(self.lid, "custom.py"), os.path.join(old, "custom.py"))  # broken, as SpeechBrain left it
        self.load()
        self.assertNotEqual(self.calls[0]["savedir"], old)
        self.assertEqual(self.calls[0]["found"], ["custom.py"])

    def test_a_second_run_fetching_hyperparams_mid_fetch_does_not_fail_the_first(self):
        # Two runs that linked into one shared savedir: the second created hyperparams.yaml between the first one's unlink
        # and its create, and the first raised FileExistsError.
        self.between_unlink_and_create = self.load
        self.load()
        first, second = self.calls
        self.assertNotEqual(first["savedir"], second["savedir"])
        self.assert_nothing_left()

    def test_a_failed_load_removes_its_directory(self):
        os.unlink(os.path.join(self.lid, "embedding_model.ckpt"))
        with self.assertRaises(FileNotFoundError):
            self.load()
        self.assert_nothing_left()


if __name__ == "__main__":
    unittest.main()
