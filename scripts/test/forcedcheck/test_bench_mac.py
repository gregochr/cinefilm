import contextlib
import io
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "forcedcheck"))
import bench  # noqa: E402
import test_bench as tb  # noqa: E402  (its map_result and CUES builders; imported as a module so its tests run once)

CUES = dict(tb.CUES, mean_os_candidates=3.0, mean_eligible_cues=60.0, films_with_candidates=200)
ENV = {"peak_rss_kb": 2 * 1048576, "cgroup_peak_bytes": None, "nproc": None}


def whisper(cpu, wall, rss_kb=2 * 1048576):
    return {"mean_cpu_per_pass": cpu - 1.0, "mean_cpu_per_pass_with_decode": cpu, "mean_wall_per_pass_with_decode": wall,
            "env": dict(ENV, peak_rss_kb=rss_kb)}


class CueClipsOnly(unittest.TestCase):
    def test_passes_are_cues_times_corrected_candidates_with_no_map_and_no_wide_net(self):
        c = bench.cue_clips_only(CUES, cpu_per_pass=20.0, wall_per_pass=6.0)
        self.assertEqual(c["passes_per_film"], 180.0)  # 60 x 3
        self.assertEqual(c["cpu_hours_per_film"], 180 * 20 / 3600.0)
        self.assertEqual(c["wall_hours_per_film"], 180 * 6 / 3600.0)

    def test_backfill_is_wall_clock_for_the_films_that_have_candidates_in_one_process(self):
        c = bench.cue_clips_only(CUES, cpu_per_pass=20.0, wall_per_pass=6.0)
        self.assertEqual(c["films"], 200)
        self.assertAlmostEqual(c["backfill_wall_days"], 180 * 6 * 200 / 86400.0)  # 2.5 days

    def test_fewer_than_one_candidate_counts_as_one(self):
        c = bench.cue_clips_only(dict(CUES, mean_os_candidates=0.0), 1.0, 1.0)
        self.assertEqual(c["passes_per_film"], 60.0)


class MacRows(unittest.TestCase):
    MAP = tb.map_result(tb.Projections.WINDOWS)

    def rows(self, results):
        return bench.mac_rows(self.MAP, results, CUES)

    def test_one_row_per_model_and_thread_count_in_order(self):
        rows = self.rows({})
        self.assertEqual([(r["model"], r["threads"]) for r in rows],
                         [("large-v3", 2), ("large-v3", 4), ("turbo", 2), ("turbo", 4)])
        self.assertEqual({r["gate"] for r in rows}, {"NO RESULT"})

    def test_a_row_has_the_pass_numbers_and_both_projections(self):
        rows = self.rows({("turbo", 4): whisper(cpu=30.0, wall=9.0)})
        r = [x for x in rows if x["model"] == "turbo" and x["threads"] == 4][0]
        self.assertEqual((r["cpu_per_pass"], r["wall_per_pass"], r["peak_rss_mb"]), (30.0, 9.0, 2048.0))
        self.assertEqual(r["wide_net"]["map_cpu_seconds"], 150.0)  # the server's map
        self.assertEqual(r["wide_net"]["passes_per_film"], 3 + 60 * 3)
        self.assertEqual(r["wide_net"]["cpu_seconds_per_pass"], 30.0)
        self.assertEqual(r["cue_only"]["passes_per_film"], 180.0)
        self.assertAlmostEqual(r["cue_only"]["backfill_wall_days"], 180 * 9 * 200 / 86400.0)

    def test_a_failed_model_run_is_no_result_with_its_failure(self):
        rows = self.rows({("large-v3", 4): {"failed": "exit 137"}})
        r = [x for x in rows if x["model"] == "large-v3" and x["threads"] == 4][0]
        self.assertEqual((r["gate"], r["failure"]), ("NO RESULT", {"failed": "exit 137"}))

    def test_a_result_without_decode_numbers_falls_back_to_the_pass_alone(self):
        r = self.rows({("turbo", 2): {"mean_cpu_per_pass": 12.0, "env": ENV}})[2]
        self.assertEqual((r["cpu_per_pass"], r["wall_per_pass"]), (12.0, 0.0))


class PeakRss(unittest.TestCase):
    def test_macos_reports_bytes_and_linux_kilobytes(self):
        self.assertEqual(bench.peak_rss_kb(3 * 1024 * 1024 * 1024, platform="darwin"), 3 * 1024 * 1024)
        self.assertEqual(bench.peak_rss_kb(3 * 1024 * 1024, platform="linux"), 3 * 1024 * 1024)


class MacReport(unittest.TestCase):
    def make(self, tmp, results):
        os.makedirs(os.path.join(tmp, "server"))
        os.makedirs(os.path.join(tmp, "out"))
        with open(os.path.join(tmp, "server", "map.json"), "w") as f:
            json.dump(tb.map_result(tb.Projections.WINDOWS), f)
        with open(os.path.join(tmp, "server", "bench.json"), "w") as f:
            json.dump({"cues": CUES}, f)
        for name, body in results.items():
            with open(os.path.join(tmp, "out", name), "w") as f:
                f.write(body if isinstance(body, str) else json.dumps(body))

    def run_report(self, tmp):
        buf = io.StringIO()
        root = os.path.realpath(tmp) + "/"
        with contextlib.redirect_stdout(buf):
            rc = bench.main(["mac-report", "--server-out", os.path.join(tmp, "server"), "--out-dir",
                             os.path.join(tmp, "out")], work_root=root)
        return rc, buf.getvalue()

    def test_prints_every_row_and_writes_the_json(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.make(tmp, {"whisper-turbo-t4.json": whisper(30.0, 9.0), "whisper-large-v3-t2.failed": "exit 137\n"})
            rc, text = self.run_report(tmp)
            self.assertEqual(rc, 0)
            self.assertIn("large-v3 2 threads: NO RESULT", text)
            self.assertIn("exit 137", text)
            self.assertIn("turbo    4 threads: 30.0 CPU s and 9.0 wall s per pass with decode, peak RSS 2048 MB", text)
            self.assertIn("cue clips only: 180.0 passes/film", text)
            self.assertIn("200 films with candidates, one process: 3.8 days wall (the 4-thread figure)", text)
            with open(os.path.join(tmp, "out", "bench-mac.json")) as f:
                self.assertEqual(len(json.load(f)["rows"]), 4)

    def test_a_missing_server_file_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.make(tmp, {})
            os.remove(os.path.join(tmp, "server", "bench.json"))
            err = io.StringIO()
            with contextlib.redirect_stderr(err):
                rc, _ = self.run_report(tmp)
            self.assertEqual(rc, 1)
            self.assertIn("bench mac-report failed", err.getvalue())

    def test_the_media_root_override_lets_a_native_path_through(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = os.path.realpath(tmp) + "/"
            os.makedirs(os.path.join(root, "films"))
            os.makedirs(os.path.join(root, "out"))
            with open(os.path.join(root, "map.json"), "w") as f:
                json.dump({}, f)
            media = os.path.join(root, "films", "x.mkv")
            argv = ["whisper", "--media", media, "--map", root + "map.json", "--model", "turbo",
                    "--model-dir", root + "m", "--out", root + "out/r.json", "--threads", "4"]
            seen = []

            def fake(path, *rest):
                seen.append(path)
                return {"ok": 1}

            real = bench.run_whisper
            bench.run_whisper = fake
            os.environ["BENCH_MEDIA_ROOT"] = root + "films/"
            os.environ["BENCH_WORK_ROOT"] = root
            try:
                with contextlib.redirect_stderr(io.StringIO()):
                    rc = bench.main(argv)
                    refused = bench.main(["whisper", "--media", "/elsewhere/x.mkv"] + argv[3:])
            finally:
                bench.run_whisper = real
                del os.environ["BENCH_MEDIA_ROOT"]
                del os.environ["BENCH_WORK_ROOT"]
            self.assertEqual((rc, seen), (0, [media]))
            self.assertEqual(refused, 1)

    def test_paths_outside_the_work_root_are_refused(self):
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            rc = bench.main(["mac-report", "--server-out", "/elsewhere", "--out-dir", "/elsewhere"], work_root="/work/")
        self.assertEqual(rc, 1)
        self.assertIn("must be under /work/", err.getvalue())

    def test_the_roots_and_the_pause_file_can_be_replaced_by_the_environment(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.make(tmp, {})
            os.environ["BENCH_WORK_ROOT"] = os.path.realpath(tmp) + "/"
            try:
                buf = io.StringIO()
                with contextlib.redirect_stdout(buf):
                    rc = bench.main(["mac-report", "--server-out", os.path.join(tmp, "server"), "--out-dir",
                                     os.path.join(tmp, "out")])
            finally:
                del os.environ["BENCH_WORK_ROOT"]
            self.assertEqual(rc, 0)
            pause = os.path.join(tmp, "pause")
            os.environ["BENCH_PAUSE_FILE"] = pause
            try:
                self.assertFalse(bench.Pauser().exists())
                open(pause, "w").close()
                self.assertTrue(bench.Pauser().exists())
            finally:
                del os.environ["BENCH_PAUSE_FILE"]


if __name__ == "__main__":
    unittest.main()
