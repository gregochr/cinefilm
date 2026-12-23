import contextlib
import io
import json
import math
import os
import re
import sys
import tempfile
import types
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "forcedcheck"))
import forced_check as fc  # noqa: E402


def seg(start=0, end=1000, text="Hello there", lp=-0.2, window_lang="en", text_lang="en", flags=None, wlp=-0.1):
    return {"start_ms": start, "end_ms": end, "text": text, "avg_logprob": lp, "window_avg_logprob": wlp, "window_lang": window_lang,
            "text_lang": text_lang, "flags": flags or []}


def meter():
    return fc.Meter(fc.bench.Pauser(exists=lambda: False))


def run_main(argv):
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        rc = fc.main(argv)
    return rc, out.getvalue(), err.getvalue()


class PathMapping(unittest.TestCase):
    ROW = {"media_file_id": 7, "server_path": "/media/Films/Shrek (2001)/Shrek.mkv", "size_bytes": 1000}

    def test_the_server_prefix_is_replaced_by_the_media_root(self):
        self.assertEqual(fc.map_media_path("/media/Films/A.mkv", "/Volumes/Media Library/Movies"), "/Volumes/Media Library/Movies/Films/A.mkv")

    def test_a_path_outside_the_server_prefix_or_climbing_out_is_refused(self):
        for bad in ("/other/A.mkv", "/media/../etc/passwd", "/media/a/../../b", "/media/", "media/A.mkv"):
            with self.subTest(bad=bad), self.assertRaises(fc.KitError):
                fc.map_media_path(bad, "/root")

    def test_empty_and_dot_parts_are_dropped(self):
        self.assertEqual(fc.map_media_path("/media//a/./b.mkv", "/r"), "/r/a/b.mkv")

    def test_the_file_must_exist_with_the_exported_size(self):
        self.assertEqual(fc.resolve_film(self.ROW, "/r", isfile=lambda p: True, getsize=lambda p: 1000), "/r/Films/Shrek (2001)/Shrek.mkv")

    def test_a_missing_file_stops_and_says_it_will_not_guess(self):
        with self.assertRaisesRegex(fc.KitError, "film 7: .* is not a file here .*not guessing another file"):
            fc.resolve_film(self.ROW, "/r", isfile=lambda p: False)

    def test_a_size_mismatch_stops_with_both_sizes(self):
        with self.assertRaisesRegex(fc.KitError, "is 999 bytes, the server has 1000"):
            fc.resolve_film(self.ROW, "/r", isfile=lambda p: True, getsize=lambda p: 999)

    def test_a_row_without_a_stored_size_is_refused(self):
        with self.assertRaises(fc.KitError):
            fc.resolve_film(dict(self.ROW, size_bytes=None), "/r", isfile=lambda p: True, getsize=lambda p: 5)


class TextLanguage(unittest.TestCase):
    def test_top_language_its_p_and_p_en(self):
        calls = []
        r = fc.text_language(lambda t: (calls.append(t) or (("__label__fr", "__label__en"), (0.7, 0.2))), "Bonjour\nmes amis")
        self.assertEqual(r, {"lang": "fr", "p": 0.7, "p_en": 0.2})
        self.assertEqual(calls, ["Bonjour mes amis"])  # fastText takes one line

    def test_p_en_is_zero_when_english_is_not_in_the_top_languages(self):
        self.assertEqual(fc.text_language(lambda t: (("__label__de",), (0.9,)), "Guten Tag")["p_en"], 0.0)

    def test_english_on_top(self):
        self.assertEqual(fc.text_language(lambda t: (("__label__en",), (0.99,)), "Hello"), {"lang": "en", "p": 0.99, "p_en": 0.99})

    def test_the_shape_fasttext_predict_returns_for_predict_text_k(self):
        """fasttext-predict 0.9.2.4 (python/fasttext_module/fasttext/FastText.py): predict(text, k) is (labels, probs), two
        tuples, labels as '__label__xx', best first; a prediction with nothing in it is ([], ())."""
        self.assertEqual(fc.text_language(lambda t: (("__label__de", "__label__en", "__label__nl"), (0.8, 0.15, 0.03)), "Guten Tag"),
                         {"lang": "de", "p": 0.8, "p_en": 0.15})
        self.assertIsNone(fc.text_language(lambda t: ([], ()), "Guten Tag"))

    def test_text_without_words_is_not_asked(self):
        self.assertIsNone(fc.text_language(lambda t: self.fail("asked"), " ♪ ... "))
        self.assertIsNone(fc.text_language(lambda t: self.fail("asked"), ""))

    def test_whisper_language_rows(self):
        rows = [("<|hi|>", 0.7), ("<|ur|>", 0.2), ("<|en|>", 0.05)]
        self.assertEqual(fc.language_summary(rows), ("hi", 0.7, 0.05))
        self.assertEqual(fc.language_summary([("<|fr|>", 1.0)]), ("fr", 1.0, 0.0))


class Flags(unittest.TestCase):
    def test_a_clean_english_segment_is_not_flagged(self):
        self.assertEqual(fc.flag_reasons(seg()), [])

    def test_each_reason_alone(self):
        self.assertEqual(fc.flag_reasons(seg(window_lang="hi")), ["window_language"])
        self.assertEqual(fc.flag_reasons(seg(text_lang="fr")), ["text_language"])
        self.assertEqual(fc.flag_reasons(seg(lp=-0.51)), ["low_logprob"])
        self.assertEqual(fc.flag_reasons(seg(wlp=-0.51)), ["window_logprob"])
        self.assertEqual(fc.flag_reasons(seg(text=" ", text_lang=None)), ["empty"])

    def test_the_logprob_bar_itself_is_not_flagged_for_either_value(self):
        self.assertEqual(fc.flag_reasons(seg(lp=fc.LOGPROB_BAR, wlp=fc.LOGPROB_BAR)), [])

    def test_a_missing_logprob_is_not_a_flag(self):
        self.assertEqual(fc.flag_reasons(seg(lp=None, wlp=None)), [])

    def test_the_segments_own_value_is_the_mean_of_the_word_log_probabilities(self):
        self.assertAlmostEqual(fc.mean_word_logprob([0.5, 0.5]), math.log(0.5))
        self.assertAlmostEqual(fc.mean_word_logprob([1.0, math.exp(-1.0)]), -0.5)
        self.assertEqual(fc.mean_word_logprob([0.0]), math.log(1e-6))
        self.assertIsNone(fc.mean_word_logprob([]))

    def test_reasons_add_up_in_a_fixed_order(self):
        self.assertEqual(fc.flag_reasons(seg(window_lang="de", text_lang="de", lp=-1.0, wlp=-1.0)),
                         ["window_language", "window_logprob", "text_language", "low_logprob"])

    def test_no_text_language_means_no_text_flag(self):
        self.assertEqual(fc.flag_reasons(seg(text="Hi", text_lang=None)), [])


class Windows(unittest.TestCase):
    MAX = 30 * fc.SR

    def test_clips_pack_in_order_into_30_second_windows(self):
        s = fc.SR
        clips = [(0, 10 * s), (12 * s, 22 * s), (25 * s, 35 * s), (40 * s, 60 * s)]
        self.assertEqual(fc.window_spans(clips, self.MAX), [(0, 35 * s), (40 * s, 60 * s)])

    def test_an_exact_fit_stays_in_one_window_and_one_more_sample_starts_the_next(self):
        self.assertEqual(fc.window_spans([(0, 15), (20, 35)], 30), [(0, 35)])
        self.assertEqual(fc.window_spans([(0, 15), (20, 36)], 30), [(0, 15), (20, 36)])

    def test_no_clips_no_windows_and_one_clip_one_window(self):
        self.assertEqual(fc.window_spans([], 30), [])
        self.assertEqual(fc.window_spans([(5, 9)], 30), [(5, 9)])

    def test_a_time_inside_a_window_and_one_between_two(self):
        spans = [(0, 10), (20, 30)]
        self.assertEqual(fc.window_index(spans, 5), 0)
        self.assertEqual(fc.window_index(spans, 25), 1)
        self.assertEqual(fc.window_index(spans, 12), 0)  # in the gap: the nearer edge
        self.assertEqual(fc.window_index(spans, 17), 1)
        self.assertEqual(fc.window_index(spans, 99), 1)

    def test_spans_are_half_open_so_a_window_owns_its_start(self):
        spans = [(0, 30000), (30000, 60000)]
        self.assertEqual([fc.window_index(spans, t) for t in (0, 29999, 30000, 59999, 60000)], [0, 0, 1, 1, 1])


class Uncovered(unittest.TestCase):
    def test_nothing_is_left_when_a_segment_covers_all_the_speech(self):
        self.assertEqual(fc.uncovered_pieces([(1000, 5000)], [(500, 6000)]), [])
        self.assertEqual(fc.uncovered_pieces([(1000, 5000)], [(1000, 3000), (3000, 5000)]), [])

    def test_no_segment_leaves_the_whole_interval(self):
        self.assertEqual(fc.uncovered_pieces([(1000, 5000)], []), [(1000, 5000)])

    def test_partial_cover_leaves_the_head_and_the_tail(self):
        self.assertEqual(fc.uncovered_pieces([(0, 10000)], [(2000, 4000), (6000, 7000)]),
                         [(0, 2000), (4000, 6000), (7000, 10000)])

    def test_gaps_closer_than_300_ms_merge_and_exactly_300_does_not(self):
        self.assertEqual(fc.uncovered_pieces([(0, 4000)], [(1000, 1299)]), [(0, 4000)])
        self.assertEqual(fc.uncovered_pieces([(0, 4000)], [(1000, 1300)]), [(0, 1000), (1300, 4000)])
        self.assertEqual(fc.uncovered_pieces([(0, 1000), (1200, 3000)], []), [(0, 3000)])  # across two speech intervals

    def test_pieces_under_1000_ms_are_dropped_and_1000_is_kept(self):
        self.assertEqual(fc.uncovered_pieces([(0, 3000)], [(999, 3000)]), [])
        self.assertEqual(fc.uncovered_pieces([(0, 3000)], [(1000, 3000)]), [(0, 1000)])

    def test_clips_shrink_by_the_pad_and_a_clip_with_nothing_left_is_gone(self):
        self.assertEqual(fc.shrink([(10000, 14000), (20000, 20800), (30000, 30801)], 400), [(10400, 13600), (30400, 30401)])

    def test_touching_clips_keep_the_edges_they_share_and_an_isolated_clip_shrinks_both_sides(self):
        # under twice the pad of silence is split between two clips, so they touch at 5000 and share that edge
        self.assertEqual(fc.shrink([(0, 5000), (5000, 9000)], 400), [(400, 5000), (5000, 8600)])
        self.assertEqual(fc.shrink([(1000, 5000)], 400, lo=0, hi=20000), [(1400, 4600)])

    def test_a_chunk_edge_side_is_not_shrunk(self):
        self.assertEqual(fc.shrink([(0, 5000), (8000, 20000)], 400, lo=0, hi=20000), [(0, 4600), (8400, 20000)])

    def test_a_missed_1500_ms_line_between_two_touching_clips_survives_as_one_piece(self):
        clips = [(0, 6200), (6200, 12000)]  # padded clips touching around a 1.5 s line nobody transcribed at 5.0-6.5 s
        core = fc.shrink(clips, 400, lo=0, hi=12000)
        self.assertEqual(core, [(0, 6200), (6200, 12000)])
        self.assertEqual(fc.uncovered_pieces(core, [(0, 4000), (7500, 12000)], cover_pad_ms=250), [(4250, 7250)])
        self.assertEqual(fc.uncovered_pieces(fc.shrink(clips, 400), [(0, 4000), (7500, 12000)], cover_pad_ms=250), [(4250, 7250)])

    def test_words_inside_the_vad_pad_leave_no_piece(self):
        # a clip 10.0-14.0 s padded by 0.4 s each side; its words run 10.5-13.5 s
        self.assertEqual(fc.uncovered_pieces(fc.shrink([(10000, 14000)], 400), [(10500, 13500)], cover_pad_ms=250), [])

    def test_a_600_ms_pause_between_sentences_leaves_no_piece(self):
        core = fc.shrink([(0, 10000)], 400)
        self.assertEqual(fc.uncovered_pieces(core, [(400, 3000), (3600, 9600)], cover_pad_ms=250), [])

    def test_a_1500_ms_stretch_nobody_spoke_for_leaves_one_piece(self):
        core = fc.shrink([(0, 10000)], 400)
        self.assertEqual(fc.uncovered_pieces(core, [(400, 3000), (4500, 9600)], cover_pad_ms=250), [(3250, 4250)])
        self.assertEqual(fc.uncovered_pieces(core, [(400, 3000), (4499, 9600)], cover_pad_ms=250), [])  # 1,499 ms: 999 left

    def test_a_window_with_no_segment_gives_pieces_over_its_whole_shrunk_speech(self):
        self.assertEqual(fc.uncovered_pieces(fc.shrink([(0, 6000)], 400), [], cover_pad_ms=250), [(400, 5600)])

    def test_pieces_over_10_s_split_into_equal_parts_of_at_most_10_s(self):
        self.assertEqual(fc.uncovered_pieces([(0, 10000)], []), [(0, 10000)])
        self.assertEqual(fc.uncovered_pieces([(0, 10001)], []), [(0, 5000), (5000, 10001)])
        self.assertEqual(fc.uncovered_pieces([(5000, 35000)], []), [(5000, 15000), (15000, 25000), (25000, 35000)])

    def test_times_are_absolute_so_a_chunk_offset_is_just_part_of_them(self):
        self.assertEqual(fc.uncovered_pieces([(600000, 604000)], [(601000, 602000)]), [(600000, 601000), (602000, 604000)])

    def test_unsorted_input_gives_the_same_answer(self):
        self.assertEqual(fc.uncovered_pieces([(5000, 8000), (0, 3000)], [(6000, 7000), (1000, 2000)]),
                         [(0, 1000), (2000, 3000), (5000, 6000), (7000, 8000)])

    def test_the_constants_are_in_the_settings(self):
        self.assertEqual((fc.SETTINGS["untranscribed_merge_ms"], fc.SETTINGS["untranscribed_min_ms"], fc.SETTINGS["untranscribed_max_ms"]), (300, 1000, 10000))
        self.assertEqual((fc.SETTINGS["vad_pad_ms_default"], fc.SETTINGS["untranscribed_segment_pad_ms"]), (400, 250))

    def test_an_untranscribed_entry_is_flagged_on_its_own_whatever_else_it_holds(self):
        self.assertEqual(fc.flag_reasons(dict(seg(text="", text_lang=None, window_lang="hi", wlp=-2.0), untranscribed=True)), ["untranscribed"])


class Overlap(unittest.TestCase):
    def test_touching_is_not_overlapping(self):
        self.assertTrue(fc.overlaps(0, 10, 9, 20))
        self.assertFalse(fc.overlaps(0, 10, 10, 20))
        self.assertFalse(fc.overlaps(10, 20, 0, 10))

    def test_cues_with_a_segment_over_them_are_counted_once(self):
        cues = [{"start_ms": 0, "end_ms": 1000}, {"start_ms": 5000, "end_ms": 6000}, {"start_ms": 9000, "end_ms": 9500}]
        segs = [{"start_ms": 500, "end_ms": 5500}, {"start_ms": 900, "end_ms": 1200}]
        self.assertEqual(fc.count_overlapped(cues, segs), 2)


class Gates(unittest.TestCase):
    @staticmethod
    def stretches(n_english, n=10):
        return [{"p_en": 0.8 if i < n_english else 0.79} for i in range(n)]

    def test_need_is_rounded_up(self):
        self.assertEqual([fc.need_of(n, 10, 13) for n in (0, 1, 12, 13, 14, 26)], [0, 1, 10, 10, 11, 20])

    def test_a_exactly_9_of_10_at_exactly_p_0_8_passes_and_8_fails(self):
        self.assertTrue(fc.gate_a(self.stretches(9))[0])
        self.assertFalse(fc.gate_a(self.stretches(8))[0])
        self.assertTrue(fc.gate_a(self.stretches(10))[0])

    def test_a_needs_ten_stretches_and_ignores_failed_ones(self):
        self.assertFalse(fc.gate_a(self.stretches(9, n=9))[0])
        self.assertFalse(fc.gate_a(self.stretches(9)[:8] + [{"error": "x"}, {"error": "y"}])[0])

    def test_a_prints_the_numbers(self):
        self.assertIn("9 of 10 Shrek stretches", fc.gate_a(self.stretches(9))[1])

    @staticmethod
    def lines(n_foreign, n=5):
        return [{"p_en": 0.2 if i < n_foreign else 0.21} for i in range(n)]

    def test_b_is_80_percent_foreign_inclusive(self):
        self.assertTrue(fc.gate_b(self.lines(4))[0])  # 1 - 0.2 is the bar itself
        self.assertFalse(fc.gate_b(self.lines(3))[0])
        self.assertTrue(fc.gate_b(self.lines(13, n=13))[0])
        self.assertFalse(fc.gate_b(self.lines(10, n=13))[0])  # 77%
        self.assertTrue(fc.gate_b(self.lines(11, n=13))[0])  # 84.6%

    def test_b_with_no_lines_or_failed_clips_fails(self):
        self.assertFalse(fc.gate_b([])[0])
        self.assertFalse(fc.gate_b([{"error": "x"}] * 5)[0])
        self.assertIn("4 of 5 eligible Marigold lines are foreign by B (1 - p(en) >= 0.8) = 80%", fc.gate_b(self.lines(4))[1])

    @staticmethod
    def cues_and_segments(n_cues, n_hit, flagged=True):
        cues = [{"start_ms": i * 10000, "end_ms": i * 10000 + 2000} for i in range(n_cues)]
        segs = [dict(seg(c["start_ms"] + 500, c["start_ms"] + 1500), flags=["window_language"] if flagged else []) for c in cues[:n_hit]]
        return cues, segs

    def test_c_needs_10_of_13(self):
        self.assertTrue(fc.gate_c(*self.cues_and_segments(13, 10))[0])
        self.assertFalse(fc.gate_c(*self.cues_and_segments(13, 9))[0])

    def test_c_scales_to_a_count_that_is_not_13_and_says_so(self):
        ok, text = fc.gate_c(*self.cues_and_segments(14, 11))
        self.assertTrue(ok)
        self.assertIn("need 11", text)
        self.assertIn("the plan expects 13 eligible, there are 14", text)
        self.assertFalse(fc.gate_c(*self.cues_and_segments(14, 10))[0])
        self.assertTrue(fc.gate_c(*self.cues_and_segments(12, 10))[0])
        self.assertFalse(fc.gate_c(*self.cues_and_segments(12, 9))[0])

    def test_c_counts_untranscribed_speech_over_a_cue_as_a_flagged_segment(self):
        cues, segs = self.cues_and_segments(13, 0)
        lost = [{"start_ms": c["start_ms"] + 100, "end_ms": c["end_ms"] - 100, "text": "", "untranscribed": True, "flags": ["untranscribed"]}
                for c in cues[:10]]
        self.assertTrue(fc.gate_c(cues, lost)[0])
        self.assertFalse(fc.gate_c(cues, lost[:9])[0])

    def test_c_counts_only_flagged_segments_and_never_passes_with_no_cues(self):
        self.assertFalse(fc.gate_c(*self.cues_and_segments(13, 13, flagged=False))[0])
        self.assertFalse(fc.gate_c([], [])[0])
        self.assertNotIn("plan expects", fc.gate_c(*self.cues_and_segments(13, 13))[1])

    @staticmethod
    def ready():
        cues = [{"start_ms": i * 10000, "end_ms": i * 10000 + 2000, "p_en": 0.1} for i in range(13)]
        segs = [dict(seg(c["start_ms"], c["end_ms"]), flags=["window_language"]) for c in cues]
        return {"kcheck": {"stretches": [{"p_en": 0.99}] * 10}}, {"kcheck": {"lines": cues}, "segments": segs}

    def test_all_three_pass_on_complete_results(self):
        self.assertEqual([ok for ok, _ in fc.gates(*self.ready())], [True, True, True])

    def test_a_result_without_the_kcheck_payload_runs_no_gate_and_says_so(self):
        shrek, marigold = self.ready()
        out = fc.gates(dict(shrek, kcheck={}), dict(marigold, kcheck={}))
        self.assertEqual([ok for ok, _ in out], [None, None, None])
        self.assertEqual(out[0][1], "K-check (a): K-check data unavailable, rerun kcheck")
        self.assertEqual([ok for ok, _ in fc.gates(shrek, dict(marigold, kcheck={}))], [True, None, None])  # each gate by its own film's payload
        self.assertEqual([ok for ok, _ in fc.gates(dict(shrek, kcheck={}), marigold)], [None, True, True])

    def test_an_incomplete_film_fails_every_gate_it_feeds_with_the_reason(self):
        shrek, marigold = self.ready()
        out = fc.gates(dict(shrek, incomplete=True, scan_errors=[{}, {}]), marigold)
        self.assertEqual(out[0], (False, "K-check (a): the scan is INCOMPLETE (2 chunk(s) failed): FAIL"))
        self.assertEqual([ok for ok, _ in out[1:]], [True, True])
        out = fc.gates(shrek, dict(marigold, incomplete=True, scan_errors=[{}]))
        self.assertEqual([ok for ok, _ in out], [True, False, False])
        self.assertTrue(out[2][1].endswith("INCOMPLETE (1 chunk(s) failed): FAIL"))

    def test_incomplete_wins_over_missing_data(self):
        shrek, marigold = self.ready()
        self.assertEqual(fc.gates(dict(shrek, kcheck={}, incomplete=True), marigold)[0][0], False)

    def test_gates_end_in_pass_or_fail(self):
        cues, segs = self.cues_and_segments(13, 13)
        marigold = {"kcheck": {"lines": [dict(c, p_en=0.1) for c in cues]}, "segments": segs}
        shrek = {"kcheck": {"stretches": self.stretches(8)}}
        out = fc.gates(shrek, marigold)
        self.assertEqual([ok for ok, _ in out], [False, True, True])
        self.assertEqual([t[-4:] for _, t in out], ["FAIL", "PASS", "PASS"])


class Cues(unittest.TestCase):
    SRT = "1\n00:00:01,000 --> 00:00:03,000\nHello there my friend\n\n2\n00:00:04,000 --> 00:00:04,500\nHi there you\n\n3\n00:00:05,000 --> 00:00:07,000\nOk\n"

    def test_only_k0_eligible_cues_with_the_offset_applied(self):
        self.assertEqual(fc.eligible_cues(self.SRT, 500), [{"start_ms": 1500, "end_ms": 3500, "text": "Hello there my friend"}])


class Costs(unittest.TestCase):
    def test_per_pass_figures_and_none_without_passes(self):
        m = meter()
        m.scan.wall, m.clips.wall = 200.0, 60.0
        c = fc.costs(m, 10, 4, 4096)
        self.assertEqual((c["scan_wall_per_window"], c["clip_wall_per_pass"], c["peak_rss_kb"]), (20.0, 15.0, 4096))
        c = fc.costs(m, 0, 0, 1)
        self.assertEqual((c["scan_wall_per_window"], c["clip_wall_per_pass"]), (None, None))

    def test_versions_name_what_is_missing(self):
        def get(n):
            if n == "av":
                raise LookupError(n)
            return "1.2"
        v = fc.versions(["faster-whisper", "av"], get=get)
        self.assertEqual((v["faster-whisper"], v["av"]), ("1.2", None))
        self.assertRegex(v["python"], r"^\d+\.\d+")


class FakeEngine:
    """scan_chunk answers one window with two segments per chunk; clip_pass fails at failing_start."""

    def __init__(self, failing_chunk=None, failing_start=None):
        self.chunks, self.clips, self.failing_chunk, self.failing_start = [], [], failing_chunk, failing_start

    def duration_ms(self):
        return 1500000

    def stream_info(self):
        return {"index": 1, "language": "eng", "title": None}

    def scan_chunk(self, start, end):
        self.chunks.append((start, end))
        if start == self.failing_chunk:
            raise RuntimeError("decode failed")
        window = {"lang": "en" if start != 600000 else "hi", "p": 0.9, "p_en": 0.9 if start != 600000 else 0.01, "start_ms": start, "end_ms": end,
                  "window_avg_logprob": -0.3, "window_no_speech_prob": 0.02}
        base = {"avg_logprob": -0.1, "clamped_end_ms": None, "window": 0, "words": []}
        return [window], [dict(base, start_ms=start + 100, end_ms=start + 900, text="Hello there"),
                          dict(base, start_ms=start + 1000, end_ms=start + 2000, text="Goodbye now")], [(start + 100, start + 2000)]

    def clip_pass(self, start, end):
        self.clips.append((start, end))
        if start == self.failing_start:
            raise RuntimeError("clip failed")
        return {"lang": "hi", "p": 0.9, "p_en": 0.05, "transcript": "x"}


class RunFilm(unittest.TestCase):
    ROW = {"media_file_id": 5, "edition_id": 2, "server_path": "/media/a.mkv", "size_bytes": 10, "duration_ms": 1500000, "files_in_edition": 1}

    def go(self, engine, **kw):
        return fc.run_film(engine, lambda t: (("__label__en",), (0.9,)), self.ROW, meter(), **kw)

    def test_the_film_is_scanned_in_ten_minute_chunks(self):
        e = FakeEngine()
        r = self.go(e)
        self.assertEqual(e.chunks, [(0, 600000), (600000, 1200000), (1200000, 1500000)])
        self.assertEqual(len(r["windows"]), 3)
        self.assertEqual([s["window"] for s in r["segments"]], [0, 0, 1, 1, 2, 2])  # the chunk-local index made film-wide

    def test_a_segment_carries_its_windows_language_and_t(self):
        s = self.go(FakeEngine())["segments"][2]
        self.assertEqual((s["window_lang"], s["window_p"], s["window_p_en"]), ("hi", 0.9, 0.01))
        self.assertEqual((s["window_avg_logprob"], s["window_no_speech_prob"], s["avg_logprob"]), (-0.3, 0.02, -0.1))  # both kept raw
        self.assertEqual((s["text_lang"], s["text_lang_p"], s["text_p_en"]), ("en", 0.9, 0.9))
        self.assertEqual(s["flags"], ["window_language"])

    def test_only_flagged_segments_get_a_clip_pass_and_each_keeps_its_index(self):
        e = FakeEngine()
        r = self.go(e)
        self.assertEqual(e.clips, [(600100, 600900), (601000, 602000)])
        self.assertEqual([(c["segment"], c["lang"], c["p_en"]) for c in r["clips"]], [(2, "hi", 0.05), (3, "hi", 0.05)])

    def test_a_failed_chunk_is_recorded_and_the_rest_goes_on(self):
        r = self.go(FakeEngine(failing_chunk=0))
        self.assertEqual(r["scan_errors"], [{"start_ms": 0, "end_ms": 600000, "error": "decode failed"}])
        self.assertEqual(len(r["segments"]), 4)

    def test_untranscribed_speech_is_flagged_clip_passed_counted_and_kept_with_the_speech_list(self):
        # real Engine.scan_chunk output: each chunk's one 16 s clip has words only at 1-3 s, so the rest of it is untranscribed
        scan = EngineScan()

        class Real(FakeEngine):
            def scan_chunk(self, start, end):
                self.chunks.append((start, end))
                seg = EngineScan.raw(1.0, 3.0, "Hello", [EngineScan.word("Hello", 1.0, 3.0, 0.9)])
                return scan.engine([(0, 16 * fc.SR)], [EngineScan.EN], [seg]).scan_chunk(start, end)
        e = Real()
        r = self.go(e)
        lost = [i for i, x in enumerate(r["segments"]) if x.get("untranscribed")]
        self.assertEqual(len(lost), 6)  # two pieces a chunk, three chunks
        self.assertEqual({tuple(r["segments"][i]["flags"]) for i in lost}, {("untranscribed",)})
        self.assertEqual(r["untranscribed_segments"], 6)
        self.assertEqual([c["segment"] for c in r["clips"] if c["segment"] in lost], lost)
        self.assertEqual([(x["start_ms"], x["end_ms"]) for x in r["segments"] if x.get("untranscribed")][:2], [(3250, 9425), (9425, 15600)])
        self.assertIn((3250, 9425), e.clips)
        self.assertEqual(r["speech"], [(0, 16000), (600000, 616000), (1200000, 1216000)])
        self.assertIn("; 6 of 9 segments flagged", fc.cost_line(r))  # the three real ones are clean

    def test_a_failed_chunk_marks_the_result_incomplete_and_the_cost_line_says_so(self):
        r = self.go(FakeEngine(failing_chunk=0))
        self.assertTrue(r["incomplete"])
        self.assertRegex(fc.cost_line(r), r"^film 5: INCOMPLETE \(1 scan chunk\(s\) failed\): scan ")
        self.assertFalse(self.go(FakeEngine())["incomplete"])
        self.assertNotIn("INCOMPLETE", fc.cost_line(self.go(FakeEngine())))

    def test_a_failed_clip_is_recorded_and_the_rest_goes_on(self):
        r = self.go(FakeEngine(failing_start=600100))
        self.assertEqual(r["clips"][0]["error"], "clip failed")
        self.assertEqual(r["clips"][1]["transcript"], "x")

    def test_a_tail_under_a_second_is_not_scanned(self):
        e = FakeEngine()
        e.duration_ms = lambda: 600500
        fc.run_film(e, lambda t: (("__label__en",), (0.9,)), dict(self.ROW, duration_ms=None), meter())
        self.assertEqual(e.chunks, [(0, 600000)])

    def test_the_kcheck_stretches_and_cue_lines_are_passed_and_counted(self):
        e = FakeEngine()
        r = self.go(e, stretches=[{"start_ms": 1, "end_ms": 3001}], cues=[{"start_ms": 5, "end_ms": 2005, "text": "Hi there you"}])
        self.assertEqual(r["kcheck"]["stretches"][0]["p_en"], 0.05)
        self.assertEqual(r["kcheck"]["lines"][0]["text"], "Hi there you")
        self.assertEqual(r["costs"]["clip_passes"], 2 + 1 + 1)
        self.assertEqual(r["costs"]["scan_windows"], 3)

    def test_the_result_names_the_film_the_models_and_the_settings(self):
        r = self.go(FakeEngine())
        self.assertEqual(r["film"], self.ROW)
        self.assertEqual(r["stream"]["index"], 1)
        self.assertEqual((r["model"]["name"], r["text_model"]["name"], r["settings"]["logprob_bar"]), ("large-v3", "lid.176.ftz", fc.LOGPROB_BAR))
        self.assertEqual((r["kcheck"], r["clamped_segments"]), ({}, 0))
        self.assertIn("faster-whisper", r["versions"])
        self.assertGreater(r["costs"]["peak_rss_kb"], 0)

    def test_the_cost_line_has_the_spike_numbers(self):
        line = fc.cost_line(self.go(FakeEngine()))
        self.assertRegex(line, r"^film 5: scan \d+ s wall .* 3 windows, .* s per window; clips \d+ s wall, 2 passes, .* s per pass; .*2 of 6 segments flagged$")


    def test_without_the_clip_pass_no_flagged_segment_is_heard_and_the_result_and_cost_line_say_so(self):
        e = FakeEngine()
        r = self.go(e, clip_flagged=False)
        self.assertEqual((e.clips, r["clips"], r["clip_pass_skipped"], r["incomplete"], r["costs"]["clip_passes"], r["costs"]["clip_wall_per_pass"]),
                         ([], [], True, False, 0, None))
        self.assertEqual(sum(1 for s in r["segments"] if s["flags"]), 2)  # still flagged, for confirm
        self.assertEqual([x["ref"] for x in fc.select_clips(r)], [2, 3])
        line = fc.cost_line(r)
        self.assertRegex(line, r"^film 5: scan .* per window; clip pass not run \(confirm does it\); decode \d+ s; peak RSS \d+ MB; 2 of 6 segments flagged$")
        self.assertNotIn("per pass", line)
        self.assertNotIn("clip_pass_skipped", self.go(FakeEngine()))

    def test_without_the_clip_pass_the_kcheck_clips_are_still_heard(self):
        e = FakeEngine()
        self.go(e, clip_flagged=False, stretches=[{"start_ms": 5, "end_ms": 9}])
        self.assertEqual(e.clips, [(5, 9)])


class Recorder(unittest.TestCase):
    class Inner:
        is_multilingual = True

        def detect_language(self, enc):
            return [[("<|en|>", 0.9)], [("<|fr|>", 0.8)]]

    def test_it_records_only_while_active_and_returns_the_real_answer(self):
        r = fc.LangRecorder(self.Inner())
        self.assertEqual(len(r.detect_language("x")), 2)
        self.assertEqual(r.rows, [])
        r.active = True
        r.detect_language("x")
        r.detect_language("y")
        self.assertEqual(len(r.rows), 4)

    def test_everything_else_is_the_real_models(self):
        self.assertTrue(fc.LangRecorder(self.Inner()).is_multilingual)


class EngineScan(unittest.TestCase):
    """Engine.scan_chunk with the pipeline, the recorder and the decode stubbed (no faster-whisper)."""
    S = fc.SR
    EN = [("<|en|>", 0.9), ("<|fr|>", 0.1)]
    FR = [("<|fr|>", 0.8), ("<|en|>", 0.15)]

    @staticmethod
    def word(w, a, b, p):
        return types.SimpleNamespace(word=w, start=a, end=b, probability=p)

    @staticmethod
    def raw(a, b, text, words, lp=-0.4, ns=0.03):
        return types.SimpleNamespace(start=a, end=b, text=text, avg_logprob=lp, no_speech_prob=ns, words=words)

    def engine(self, clips, rows, segments, fail=None, gens=(), vad_pad=None):
        e = object.__new__(fc.Engine)
        e.meter, e.audio = meter(), lambda a, b: "audio"
        e.rec = types.SimpleNamespace(rows=[], gens=[], active=False)
        info = types.SimpleNamespace(transcription_options=types.SimpleNamespace(clip_timestamps=[{"start": a, "end": b} for a, b in clips]))
        if vad_pad is not None:
            info.vad_options = types.SimpleNamespace(speech_pad_ms=vad_pad)

        def transcribe(audio, **kw):
            self.kw = kw
            self.active_inside = e.rec.active
            e.rec.rows.extend(rows)
            e.rec.gens.extend(gens)
            if fail == "call":
                raise RuntimeError("call failed")

            def gen():
                yield from segments[:1]
                if fail == "iter":
                    raise RuntimeError("iteration failed")
                yield from segments[1:]
            return gen(), info
        e.pipe = types.SimpleNamespace(transcribe=transcribe)
        return e

    def test_windows_and_segments_in_ms_with_the_chunk_start_added(self):
        s = self.S
        segs = [self.raw(0.5, 3.2, " Hello  there ", [self.word("Hello", 0.5, 1.0, 0.5), self.word("there", 1.0, 3.2, 0.5)], lp=-0.4, ns=0.03),
                self.raw(17.0, 18.0, "Gap", [], lp=-0.4, ns=0.03),  # starts in the gap after window 0: the nearer window
                self.raw(21.0, 40.0, "Bonjour", [self.word("Bonjour", 21.0, 40.0, 1.0)], lp=-0.9, ns=0.5)]  # its end runs past window 1
        e = self.engine([(0, 16 * s), (20 * s, 36 * s)], [self.EN, self.FR], segs)
        windows, everything, speech = e.scan_chunk(600000, 1200000)
        segments = [x for x in everything if not x.get("untranscribed")]
        self.assertEqual(speech, [(600000, 616000), (620000, 636000)])
        self.assertEqual(windows, [
            {"lang": "en", "p": 0.9, "p_en": 0.9, "start_ms": 600000, "end_ms": 616000, "window_avg_logprob": -0.4, "window_no_speech_prob": 0.03,
             "n_segments": 2, "generated": None},
            {"lang": "fr", "p": 0.8, "p_en": 0.15, "start_ms": 620000, "end_ms": 636000, "window_avg_logprob": -0.9, "window_no_speech_prob": 0.5,
             "n_segments": 1, "generated": None}])
        self.assertEqual([(x["start_ms"], x["end_ms"], x["clamped_end_ms"], x["window"], x["text"]) for x in segments], [
            (600500, 603200, None, 0, "Hello  there"),
            (617000, 617000, 618000, 0, "Gap"),  # past its window's end: zero length, the raw end kept
            (621000, 636000, 640000, 1, "Bonjour")])
        self.assertAlmostEqual(segments[0]["avg_logprob"], math.log(0.5))  # its own, from its words, not the window's
        self.assertIsNone(segments[1]["avg_logprob"])
        self.assertEqual(segments[2]["avg_logprob"], 0.0)
        self.assertEqual(segments[0]["words"], [["Hello", 600500, 601000, 0.5], ["there", 601000, 603200, 0.5]])
        self.assertEqual(self.kw["multilingual"], True)
        self.assertEqual((self.kw["vad_filter"], self.kw["word_timestamps"], self.kw["without_timestamps"], self.kw["language"]), (True, True, False, "en"))
        self.assertTrue(self.active_inside)
        self.assertFalse(e.rec.active)

    def test_a_segment_starting_on_the_shared_boundary_belongs_to_the_next_window_and_is_not_clamped(self):
        s = self.S
        e = self.engine([(0, 30 * s), (30 * s, 60 * s)], [self.EN, self.EN], [self.raw(30.0, 32.0, "Next", [self.word("Next", 30.0, 32.0, 1.0)])])
        _, segments, _ = e.scan_chunk(0, 60000)
        real = [x for x in segments if not x.get("untranscribed")]
        self.assertEqual([(x["window"], x["start_ms"], x["end_ms"], x["clamped_end_ms"]) for x in real], [(1, 30000, 32000, None)])

    def test_no_speech_no_windows(self):
        self.assertEqual(self.engine([], [], []).scan_chunk(0, 1000), ([], [], []))

    def test_a_window_that_returns_no_segment_keeps_its_speech_as_untranscribed_pieces_and_its_model_values(self):
        s = self.S
        gens = [{"no_speech_prob": 0.1, "avg_logprob": -0.2, "tokens": 40}, {"no_speech_prob": 0.7, "avg_logprob": -1.4, "tokens": 3}]
        segs = [self.raw(1.0, 3.0, "Hello", [self.word("Hello", 1.0, 3.0, 0.9)])]
        # window 0: speech 0-16 s with a segment over 1-3 s; window 1: speech 20-36 s and no segment at all
        e = self.engine([(0, 16 * s), (20 * s, 36 * s)], [self.EN, self.FR], segs, gens=gens)
        windows, segments, speech = e.scan_chunk(600000, 1200000)
        self.assertEqual([(w["n_segments"], w["generated"]) for w in windows], [(1, gens[0]), (0, gens[1])])
        self.assertEqual([(w["window_avg_logprob"], w["window_no_speech_prob"]) for w in windows], [(-0.4, 0.03), (None, None)])
        pieces = [(x["start_ms"], x["end_ms"], x["window"]) for x in segments if x.get("untranscribed")]
        # window 0: speech 0.4-15.6 s after the 0.4 s pad; the segment's words 1-3 s widened to 0.75-3.25 s leave 0.4-0.75 s (too
        # short to keep) and 3.25-15.6 s (split in two); window 1: all of 20.4-35.6 s, split in two
        self.assertEqual(pieces, [(603250, 609425, 0), (609425, 615600, 0), (620400, 628000, 1), (628000, 635600, 1)])
        entry = [x for x in segments if x.get("untranscribed")][-1]
        self.assertEqual((entry["text"], entry["words"], entry["avg_logprob"], entry["clamped_end_ms"]), ("", [], None, None))

    def test_the_pipelines_own_vad_pad_is_used_when_it_reports_one(self):
        s = self.S
        e = self.engine([(2 * s, 8 * s)], [self.EN], [], vad_pad=1000)
        _, segments, _ = e.scan_chunk(0, 20000)
        self.assertEqual([(x["start_ms"], x["end_ms"]) for x in segments], [(3000, 7000)])

    def test_a_clip_at_the_chunk_start_is_not_shrunk_on_that_side(self):
        s = self.S
        e = self.engine([(0, 6 * s)], [self.EN], [])
        _, segments, _ = e.scan_chunk(0, 20000)
        self.assertEqual([(x["start_ms"], x["end_ms"]) for x in segments], [(0, 5600)])

    def test_a_generate_count_that_differs_from_the_window_count_leaves_generated_none(self):
        s = self.S
        e = self.engine([(0, 16 * s), (20 * s, 36 * s)], [self.EN, self.FR], [], gens=[{"no_speech_prob": 0.1, "avg_logprob": -0.2, "tokens": 4}])
        windows, _, _ = e.scan_chunk(0, 40000)
        self.assertEqual([w["generated"] for w in windows], [None, None])

    def test_a_generate_result_that_cannot_be_read_never_raises_into_the_pipeline(self):
        results = [types.SimpleNamespace(no_speech_prob=0.1, scores=[-0.5], sequences_ids=[[1]]), types.SimpleNamespace(scores=[-0.5])]
        rec = fc.LangRecorder(types.SimpleNamespace(generate=lambda *a, **k: results))
        rec.active = True
        self.assertIs(rec.generate("enc"), results)
        self.assertEqual(rec.gens, [])  # the call adds nothing, so the windows' count check leaves "generated" None

    def test_the_recorder_keeps_generate_results_while_active(self):
        r = types.SimpleNamespace(no_speech_prob=0.25, scores=[-0.5], sequences_ids=[[1, 2, 3]])
        inner = types.SimpleNamespace(generate=lambda *a, **k: [r])
        rec = fc.LangRecorder(inner)
        rec.generate("enc")
        self.assertEqual(rec.gens, [])
        rec.active = True
        self.assertEqual(rec.generate("enc"), [r])
        self.assertEqual(rec.gens, [{"no_speech_prob": 0.25, "avg_logprob": -0.5 * 3 / 4, "tokens": 3}])

    def test_a_window_count_that_differs_from_the_detections_raises(self):
        e = self.engine([(0, 16 * self.S), (20 * self.S, 36 * self.S)], [self.EN], [])
        with self.assertRaisesRegex(RuntimeError, "2 packed windows but 1 language detections"):
            e.scan_chunk(0, 1000)
        self.assertFalse(e.rec.active)

    def test_the_recorder_is_switched_off_when_the_pipeline_raises(self):
        for fail in ("call", "iter"):
            with self.subTest(fail=fail):
                e = self.engine([(0, self.S)], [self.EN], [self.raw(0.0, 1.0, "a", []), self.raw(0.0, 1.0, "b", [])], fail=fail)
                with self.assertRaises(RuntimeError):
                    e.scan_chunk(0, 1000)
                self.assertFalse(e.rec.active)


def write_export(d, size=10):
    os.makedirs(os.path.join(d, "cues"))
    rows = [{"media_file_id": 1, "server_path": "/media/Shrek.mkv", "size_bytes": size, "duration_ms": 1000},
            {"media_file_id": 2, "server_path": "/media/Marigold.mkv", "size_bytes": size, "duration_ms": 1000}]
    with open(os.path.join(d, "films.jsonl"), "w") as f:
        f.write("\n".join(json.dumps(r) for r in rows) + "\n")
    with open(os.path.join(d, "sidecars.jsonl"), "w") as f:
        f.write(json.dumps({"sidecar_id": 144, "media_file_id": 1, "offset_ms": 0}) + "\n" + json.dumps({"sidecar_id": 199, "media_file_id": 2, "offset_ms": 0}) + "\n")


class Cli(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(lambda: __import__("shutil").rmtree(self.tmp))
        self.export, self.media, self.out = (os.path.join(self.tmp, n) for n in ("export", "media", "out"))
        write_export(self.export)
        os.makedirs(self.media)
        for n in ("Shrek.mkv", "Marigold.mkv"):
            with open(os.path.join(self.media, n), "wb") as f:
                f.write(b"0123456789")

    def resolve(self, *ids):
        return run_main(["resolve", "--export", self.export, "--media-root", self.media, *ids])

    def test_resolve_prints_the_mapped_path_by_film_or_by_sidecar(self):
        self.assertEqual(self.resolve("--film-id", "1")[:2], (0, os.path.join(self.media, "Shrek.mkv") + "\n"))
        self.assertEqual(self.resolve("--sidecar", "199")[1], os.path.join(self.media, "Marigold.mkv") + "\n")

    def test_resolve_refuses_a_size_mismatch_with_exit_2(self):
        with open(os.path.join(self.media, "Shrek.mkv"), "ab") as f:
            f.write(b"x")
        rc, out, err = self.resolve("--film-id", "1")
        self.assertEqual((rc, out), (2, ""))
        self.assertIn("is 11 bytes, the server has 10", err)

    def test_resolve_refuses_a_film_that_is_not_in_the_export_or_two_selectors_or_none(self):
        self.assertIn("film 9 is not in the export", self.resolve("--film-id", "9")[2])
        self.assertEqual(self.resolve()[0], 2)
        self.assertEqual(self.resolve("--film-id", "1", "--sidecar", "144")[0], 2)

    def test_scan_stops_on_a_missing_file_before_loading_anything(self):
        os.remove(os.path.join(self.media, "Marigold.mkv"))
        rc, _, err = run_main(["scan", "--export", self.export, "--media-root", self.media, "--sidecar", "199", "--cue-lines",
                               "--model-dir", "m", "--lid-model", "l", "--out-dir", self.out])
        self.assertEqual(rc, 2)
        self.assertIn("not guessing another file", err)

    def result(self, film_id, kcheck, segments, **extra):
        os.makedirs(self.out, exist_ok=True)
        r = {"film": {"media_file_id": film_id}, "kcheck": kcheck, "segments": segments, **extra,
             "costs": {"scan": {"wall_seconds": 100.0, "cpu_seconds": 190.0}, "clips": {"wall_seconds": 30.0}, "decode": {"wall_seconds": 5.0},
                       "scan_windows": 5, "scan_wall_per_window": 20.0, "clip_passes": 2, "clip_wall_per_pass": 15.0, "peak_rss_kb": 4 * 1048576}}
        with open(os.path.join(self.out, "film-%d.json" % film_id), "w") as f:
            json.dump(r, f)

    def report(self, *extra):
        return run_main(["report", "--export", self.export, "--out-dir", self.out, *extra])

    def test_report_without_results_says_so_and_only_fails_when_the_gates_are_required(self):
        rc, out, _ = self.report()
        self.assertEqual(rc, 0)
        self.assertIn("no result yet for sidecar(s) 144, 199", out)
        self.assertEqual(self.report("--require-gates")[0], 1)

    def test_report_prints_each_film_and_the_three_gates(self):
        cues = [{"start_ms": i * 10000, "end_ms": i * 10000 + 2000, "p_en": 0.05} for i in range(13)]
        flagged = [dict(seg(c["start_ms"], c["end_ms"]), flags=["window_language"]) for c in cues]
        self.result(1, {"stretches": [{"p_en": 0.99}] * 10}, [])
        self.result(2, {"lines": cues}, flagged)
        rc, out, _ = self.report("--require-gates")
        self.assertEqual(rc, 0)
        self.assertIn("film 1: scan 100 s wall (190 s cpu), 5 windows, 20.0 s per window; clips 30 s wall, 2 passes", out)
        self.assertEqual(re.findall(r"K-check \((.)\).*(PASS|FAIL)$", out, re.M), [("a", "PASS"), ("b", "PASS"), ("c", "PASS")])

    def scan(self, engine, *ids):
        predict = lambda p: (lambda t: (("__label__en",), (0.9,)))  # noqa: E731
        with mock.patch.object(fc, "Engine", lambda *a, **k: engine), mock.patch.object(fc, "load_text_predict", predict):
            return run_main(["scan", "--export", self.export, "--media-root", self.media, *ids, "--model-dir", "m", "--lid-model", "l", "--out-dir", self.out])

    def test_scan_exits_0_when_every_chunk_was_scanned(self):
        rc, out, _ = self.scan(FakeEngine(), "--film-id", "1")
        self.assertEqual((rc, "INCOMPLETE" in out), (0, False))

    def test_scan_exits_1_on_a_failed_chunk_but_keeps_the_diagnostic_json(self):
        rc, out, _ = self.scan(FakeEngine(failing_chunk=0), "--film-id", "1")
        self.assertEqual(rc, 1)
        self.assertIn("film 1: INCOMPLETE (1 scan chunk(s) failed)", out)
        with open(os.path.join(self.out, "film-1.json")) as f:
            saved = json.load(f)
        self.assertEqual((saved["incomplete"], saved["scan_errors"][0]["error"]), (True, "decode failed"))

    def test_scan_with_no_clips_exits_0_without_a_clip_pass_and_without_it_hears_the_flagged(self):
        for extra, heard, skipped in ((("--no-clips",), 0, True), ((), 2, None)):
            engine = FakeEngine()
            with mock.patch.object(fc, "flag_reasons", lambda s: ["x"]):
                rc, out, _ = self.scan(engine, "--film-id", "1", *extra)
            self.assertEqual((rc, len(engine.clips), "clip pass not run" in out), (0, heard, bool(skipped)))
            with open(os.path.join(self.out, "film-1.json")) as f:
                self.assertEqual(json.load(f).get("clip_pass_skipped"), skipped)

    def test_report_does_not_read_a_text_result_as_a_scan(self):
        os.makedirs(self.out, exist_ok=True)
        with open(os.path.join(self.out, "film-1.text.json"), "w") as f:
            json.dump({"film": {"media_file_id": 1}, "candidates": []}, f)
        rc, out, _ = self.report()
        self.assertEqual(rc, 0)
        self.assertIn("no results yet", out)

    def test_report_fails_the_gates_of_an_incomplete_film(self):
        self.result(1, {"stretches": [{"p_en": 0.99}] * 10}, [], incomplete=True, scan_errors=[{"error": "x"}])
        self.result(2, {"lines": []}, [])
        rc, out, _ = self.report()
        self.assertEqual(rc, 1)
        self.assertIn("film 1: INCOMPLETE (1 scan chunk(s) failed): scan", out)
        self.assertIn("K-check (a): the scan is INCOMPLETE (1 chunk(s) failed): FAIL", out)

    def test_a_plain_film_scan_over_a_kcheck_film_leaves_the_gates_not_run_instead_of_crashing(self):
        self.result(1, {}, [])
        self.result(2, {}, [])
        rc, out, _ = self.report()
        self.assertEqual(rc, 0)
        self.assertEqual(out.count("K-check data unavailable, rerun kcheck"), 3)
        self.assertEqual(self.report("--require-gates")[0], 1)

    def test_report_fails_when_a_gate_fails(self):
        self.result(1, {"stretches": [{"p_en": 0.99}] * 8 + [{"p_en": 0.1}] * 2}, [])
        self.result(2, {"lines": []}, [])
        rc, out, _ = self.report()
        self.assertEqual(rc, 1)
        self.assertIn("K-check (a): 8 of 10 Shrek stretches are English by B at p >= 0.8 (need 9 of 10): FAIL", out)


class PinsAgree(unittest.TestCase):
    """The model pins of this file and of bench-models.sh (which fetches them) are one."""

    def setUp(self):
        with open(os.path.join(HERE, "..", "..", "forcedcheck", "bench-models.sh"), encoding="utf-8") as f:
            self.models = f.read()

    def test_the_whisper_revision_is_the_one_fetched(self):
        self.assertIn("fetch_repo %s %s " % (fc.MODEL["repo"], fc.MODEL["revision"]), self.models)

    def test_the_text_model_hash_is_the_one_fetched(self):
        self.assertIn("sum=" + fc.TEXT_MODEL["sha256"], self.models)


if __name__ == "__main__":
    unittest.main()
