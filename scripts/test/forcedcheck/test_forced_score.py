"""The offline scoring (K1b-2) of forced_score.py, on hand-made results with hand-worked numbers. No model, no audio."""
import contextlib
import io
import json
import os
import shutil
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "forcedcheck"))

import forced_check as fc  # noqa: E402
import forced_score as fs  # noqa: E402

PRIVATE = "Zebraville"
BARS = fs.BARS
F, E, U = 0.1, 0.95, 0.5  # p(en): foreign, English, unsure


def p(p_en, lang=None):
    return None if p_en is None else {"lang": lang or ("en" if p_en >= 0.5 else "fr"), "p_en": p_en}


def seg(ref, start, end, a=F, b=None, **extra):
    return dict({"kind": "segment", "ref": ref, "start_ms": start, "end_ms": end, "a": p(a), "b": p(a if b is None else b),
                 "error": None, "too_short": False}, **extra)


def line(start, end, a=U, b=U, match=False, speech=500, eligible=True, past_end=False, lang=None, error=None):
    return {"start_ms": start, "end_ms": end, "eligible": eligible, "past_end": past_end, "speech_ms": speech,
            "a": p(a), "b": p(b, lang), "match": match, "error": error, "text": PRIVATE, "words": [PRIVATE]}


def cue(start, end):
    return line(start, end, eligible=False)


def film(*segments, lines=None, bars=None, speech=(), unflagged=()):
    """With no speech every segment's time is its own span. The speech is given unpadded. As in real results, the scan holds
    each confirmed segment, flagged, beside the unflagged ones."""
    candidates = None if lines is None else {"candidates": [{"sidecar_id": 5, "origin": "FILE", "lines": lines}]}
    scan = {"settings": {"vad_pad_ms_default": 0}, "speech": list(speech),
            "segments": [{"start_ms": x["start_ms"], "end_ms": x["end_ms"], "flags": ["x"]} for x in segments if x["kind"] == "segment"]
            + [{"start_ms": s, "end_ms": e, "flags": []} for s, e in unflagged]}
    return fs.score_film(1, scan, {"records": list(segments)}, candidates, dict(BARS, **(bars or {})))


def spans(rows):
    return [(x["start_ms"], x["end_ms"]) for x in rows]


class Windows(unittest.TestCase):
    def verdict(self, record, **bars):
        return fs.window_verdict(record, dict(BARS, **bars))

    def test_both_sides_of_every_bar(self):
        self.assertEqual(self.verdict(seg(0, 0, 1000, a=0.2, b=0.2)), "foreign")  # 1 - p(en) is exactly 0.8
        self.assertEqual(self.verdict(seg(0, 0, 1000, a=0.2001, b=0.2)), "doubtful")
        self.assertEqual(self.verdict(seg(0, 0, 1000, a=0.2, b=0.2001)), "doubtful")
        self.assertEqual(self.verdict(seg(0, 0, 1000, a=0.8, b=0.8)), "english")
        self.assertEqual(self.verdict(seg(0, 0, 1000, a=0.7999, b=0.8)), "doubtful")
        self.assertEqual(self.verdict(seg(0, 0, 1000, a=0.8, b=0.7999)), "doubtful")

    def test_disagreement_a_missing_model_and_a_failure_are_doubtful(self):
        self.assertEqual(self.verdict(seg(0, 0, 1000, a=F, b=E)), "doubtful")  # A foreign, B English
        self.assertEqual(self.verdict(seg(0, 0, 1000, a=E, b=F)), "doubtful")
        self.assertEqual(self.verdict(dict(seg(0, 0, 1000), a=None)), "doubtful")
        self.assertEqual(self.verdict(dict(seg(0, 0, 1000), b=None)), "doubtful")
        self.assertEqual(self.verdict(dict(seg(0, 0, 1000), a={"error": "x"})), "doubtful")
        self.assertEqual(self.verdict(seg(0, 0, 1000, error="x")), "doubtful")

    def test_too_short_by_its_mark_or_its_length_even_in_a_result_from_before_the_rule(self):
        self.assertEqual(self.verdict(dict(seg(0, 0, 99), a={"error": "padding"})), "too_short")
        self.assertEqual(self.verdict(seg(0, 0, 100)), "foreign")
        self.assertEqual(self.verdict(seg(0, 0, 500, too_short=True)), "too_short")

    def test_each_models_bar_is_its_own(self):
        self.assertEqual(self.verdict(seg(0, 0, 1000, a=0.5, b=0.2), a_foreign=0.5), "foreign")
        self.assertEqual(self.verdict(seg(0, 0, 1000, a=0.2, b=0.5), a_foreign=0.5), "doubtful")
        self.assertEqual(self.verdict(seg(0, 0, 1000, a=0.2, b=0.5), b_foreign=0.5), "foreign")
        self.assertEqual(self.verdict(seg(0, 0, 1000, a=0.6, b=0.8), a_english=0.6), "english")
        self.assertEqual(self.verdict(seg(0, 0, 1000, a=0.8, b=0.6), a_english=0.6), "doubtful")
        self.assertEqual(self.verdict(seg(0, 0, 1000, a=0.8, b=0.6), b_english=0.6), "english")

    def test_counts_leave_out_the_other_kinds_and_too_short_counts_nowhere(self):
        stretch = dict(seg(9, 90000, 99000), kind="stretch")
        r = film(seg(0, 0, 1000), seg(1, 5000, 6000, a=E), seg(2, 9000, 10000, a=U), seg(3, 12000, 12050), stretch)
        self.assertEqual(r["window_counts"], {"foreign": 1, "english": 1, "doubtful": 1, "too_short": 1})
        self.assertEqual((r["foreign_ms"], r["doubtful_ms"]), (1000, 1000))
        self.assertEqual([w["verdict"] for w in r["windows"]], ["foreign", "english", "doubtful", "too_short"])


class Runs(unittest.TestCase):
    def test_a_gap_of_exactly_the_merge_gap_joins_and_one_more_does_not(self):
        for kind, p_en, other in (("foreign_runs", F, "doubtful_runs"), ("doubtful_runs", U, "foreign_runs")):
            joined = film(seg(0, 0, 1000, a=p_en), seg(1, 2000, 3000, a=p_en))
            self.assertEqual(spans(joined[kind]), [(0, 3000)])
            apart = film(seg(0, 0, 1000, a=p_en), seg(1, 2001, 3000, a=p_en))
            self.assertEqual(spans(apart[kind]), [(0, 1000), (2001, 3000)])
            self.assertEqual(apart[other], [])
        wider = film(seg(0, 0, 1000), seg(1, 2001, 3000), bars={"run_gap_ms": 1001})
        self.assertEqual(spans(wider["foreign_runs"]), [(0, 3000)])

    def test_a_run_never_bridges_a_segment_of_another_verdict(self):
        for between in (U, E):
            r = film(seg(0, 0, 1000), seg(1, 1200, 1400, a=between), seg(2, 1600, 2000))
            self.assertEqual(spans(r["foreign_runs"]), [(0, 1000), (1600, 2000)], between)
        for between in (F, E):
            r = film(seg(0, 0, 1000, a=U), seg(1, 1200, 1400, a=between), seg(2, 1600, 2000, a=U))
            self.assertEqual(spans(r["doubtful_runs"]), [(0, 1000), (1600, 2000)], between)

    def test_too_short_and_a_segment_outside_the_gap_do_not_stop_a_run(self):
        r = film(seg(0, 0, 1000), seg(1, 1200, 1250), seg(2, 1600, 2000), seg(3, 2000, 2500, a=E))
        self.assertEqual(spans(r["foreign_runs"]), [(0, 2000)])

    def test_overlapped_time_counts_once_and_both_foreign_and_doubtful_is_foreign(self):
        r = film(seg(0, 0, 2000), seg(1, 1000, 3000), seg(2, 2500, 5000, a=U), seg(3, 4000, 6000, a=U))
        self.assertEqual((r["foreign_ms"], r["doubtful_ms"]), (3000, 3000))
        self.assertEqual(spans(r["foreign_runs"]), [(0, 3000)])
        self.assertEqual(spans(r["doubtful_runs"]), [(3000, 6000)])

    def test_a_segment_inside_another_adds_nothing(self):
        r = film(seg(0, 0, 5000), seg(1, 1000, 2000))
        self.assertEqual((r["foreign_ms"], spans(r["foreign_runs"])), (5000, [(0, 5000)]))

    def test_a_doubtful_segment_round_a_foreign_one_is_two_runs(self):
        r = film(seg(0, 500, 3500, a=U), seg(1, 1000, 2000))
        self.assertEqual(spans(r["doubtful_runs"]), [(500, 1000), (2000, 3500)])
        self.assertEqual(r["doubtful_ms"], 2000)

    def test_totals_are_segment_time_and_a_long_run_is_2_seconds_or_more(self):
        r = film(seg(0, 0, 1000), seg(1, 1500, 2000))
        self.assertEqual((r["foreign_ms"], r["long_foreign_runs"]), (1500, 1))
        self.assertEqual(film(seg(0, 0, 1000), seg(1, 1500, 1999))["long_foreign_runs"], 0)
        self.assertEqual(film(seg(0, 0, 1999), bars={"long_run_ms": 1999})["long_foreign_runs"], 1)


class SegmentTime(unittest.TestCase):
    def test_silence_in_a_span_is_no_time_and_time_past_the_heard_30_s_is_doubtful(self):
        speech = [(0, 2000), (58000, 60000)]
        r = film(seg(0, 0, 60000), speech=speech, lines=[line(0, 2000), line(58000, 60000)])
        self.assertEqual((r["foreign_ms"], r["doubtful_ms"], r["past_clip_segments"]), (2000, 2000, 1))
        self.assertEqual((spans(r["foreign_runs"]), spans(r["doubtful_runs"])), ([(0, 2000)], [(58000, 60000)]))
        self.assertEqual((r["candidates"][0]["coverage"], r["candidates"][0]["uncovered"]), (1.0, []))
        self.assertEqual(r["candidates"][0]["offset"]["coverage_at_zero"], 1.0)

    def test_the_scans_vad_pad_is_taken_off_the_speech(self):
        scan = {"speech": [(600, 2400)], "segments": []}  # the default pad, 400
        _, times, _ = fs.film_windows(scan, [seg(0, 0, 5000)], BARS)
        self.assertEqual(times["foreign"], [[1000, 2000]])

    def test_no_pad_comes_off_speech_that_ends_with_the_film(self):
        scan = {"film": {"duration_ms": 5000}, "speech": [(3000, 5000)], "segments": []}
        _, times, _ = fs.film_windows(scan, [seg(0, 3000, 5000)], BARS)
        self.assertEqual(times["foreign"], [[3400, 5000]])

    def test_a_segment_with_no_speech_under_it_keeps_its_own_span(self):
        r = film(seg(0, 5000, 5300), speech=[(0, 2000)])
        self.assertEqual((r["foreign_ms"], spans(r["foreign_runs"])), (300, [(5000, 5300)]))

    def test_a_segment_of_30_s_is_all_heard_and_1_ms_more_is_not(self):
        r = film(seg(0, 1000, 31000))
        self.assertEqual((r["foreign_ms"], r["doubtful_ms"], r["past_clip_segments"]), (30000, 0, 0))
        r = film(seg(0, 1000, 31001))
        self.assertEqual((r["foreign_ms"], r["doubtful_ms"], r["past_clip_segments"]), (30000, 1, 1))

    def test_an_english_clips_unheard_time_is_doubtful_too(self):
        r = film(seg(0, 0, 40000, a=E))
        self.assertEqual((r["foreign_ms"], r["doubtful_ms"], r["window_counts"]["english"]), (0, 10000, 1))

    def test_no_run_bridges_an_unflagged_segment(self):
        for p_en, kind in ((F, "foreign_runs"), (U, "doubtful_runs")):
            r = film(seg(0, 0, 1000, a=p_en), seg(1, 2000, 3000, a=p_en), unflagged=[(1200, 1800)])
            self.assertEqual(spans(r[kind]), [(0, 1000), (2000, 3000)])
            self.assertEqual(r["long_foreign_runs"], 0)
        r = film(seg(0, 0, 1000), seg(1, 2000, 3000), unflagged=[(1200, 1800)], lines=[cue(9000, 9500)])
        self.assertEqual(r["candidates"][0]["uncovered"], [])

    def test_foreign_and_doubtful_time_win_over_an_unflagged_segment_and_its_silence_blocks_nothing(self):
        r = film(seg(0, 0, 1000), seg(1, 1000, 1500, a=U), unflagged=[(0, 1500)])
        self.assertEqual((r["foreign_ms"], r["doubtful_ms"]), (1000, 500))
        r = film(seg(0, 0, 1000), seg(1, 2000, 3000), unflagged=[(500, 2500)], speech=[(0, 1000), (2000, 3000)])
        self.assertEqual(spans(r["foreign_runs"]), [(0, 3000)])


class Lines(unittest.TestCase):
    def verdict(self, x, **bars):
        return fs.line_verdict(x, dict(BARS, **bars))

    def test_silent_comes_before_every_other_verdict(self):
        self.assertEqual(self.verdict(line(0, 1, a=F, b=F, speech=0)), "silent")
        self.assertEqual(self.verdict(line(0, 1, b=E, match=True, speech=0)), "silent")
        self.assertEqual(self.verdict(line(0, 1, speech=0, error="x")), "silent")
        self.assertEqual(self.verdict(line(0, 1, a=F, b=F, speech=1)), "foreign")

    def test_foreign_needs_both_models(self):
        self.assertEqual(self.verdict(line(0, 1, a=0.2, b=0.2)), "foreign")
        self.assertEqual(self.verdict(line(0, 1, a=0.21, b=0.2)), "doubtful")
        self.assertEqual(self.verdict(line(0, 1, a=0.2, b=0.21)), "doubtful")
        self.assertEqual(self.verdict(line(0, 1, a=None, b=F)), "doubtful")
        self.assertEqual(self.verdict(line(0, 1, a=F, b=None, match=None)), "doubtful")

    def test_english_needs_bs_english_at_its_bar_and_the_words_and_no_vote_of_a(self):
        self.assertEqual(self.verdict(line(0, 1, a=F, b=0.8, match=True)), "english")
        self.assertEqual(self.verdict(line(0, 1, a=None, b=0.8, match=True)), "english")
        self.assertEqual(self.verdict(line(0, 1, b=0.7999, match=True)), "doubtful")
        self.assertEqual(self.verdict(line(0, 1, b=0.8, match=False)), "doubtful")
        self.assertEqual(self.verdict(line(0, 1, b=0.95, match=True, lang="fr")), "doubtful")
        self.assertEqual(self.verdict(line(0, 1, b=0.6, match=True), b_english=0.6), "english")

    def test_misplaced_is_sure_english_whose_words_do_not_match(self):
        self.assertEqual(self.verdict(line(0, 1, b=0.8999)), "doubtful")
        self.assertEqual(self.verdict(line(0, 1, b=0.9)), "misplaced")
        self.assertEqual(self.verdict(line(0, 1, a=F, b=0.95)), "misplaced")
        self.assertEqual(self.verdict(line(0, 1, b=0.9, match=True)), "english")
        self.assertEqual(self.verdict(line(0, 1, b=0.95, match=None)), "doubtful")
        self.assertEqual(self.verdict(line(0, 1, b=0.95, lang="fr")), "doubtful")
        self.assertEqual(self.verdict(line(0, 1, b=0.85), misplaced_b=0.85), "misplaced")

    def test_a_failed_line_is_doubtful(self):
        self.assertEqual(self.verdict(line(0, 1, a=F, b=F, error="x")), "doubtful")
        self.assertEqual(self.verdict(dict(line(0, 1, b=E, match=True), a={"error": "x"})), "doubtful")


class Scores(unittest.TestCase):
    def one(self, segments, lines, **bars):
        return film(*segments, lines=lines, bars=bars)["candidates"][0]

    def test_counts_and_shares_are_of_eligible_in_film_lines_past_end_apart(self):
        c = self.one([], [line(0, 1000, a=F, b=F), line(2000, 3000, b=E, match=True), line(4000, 5000, speech=0),
                          line(6000, 7000), cue(8000, 9000), line(9000, 10000, speech=0, past_end=True)])
        self.assertEqual(c["counts"], {"foreign": 1, "english": 1, "misplaced": 0, "silent": 1, "doubtful": 1})
        self.assertEqual((c["eligible"], c["past_end"]), (4, 1))
        self.assertEqual(c["shares"], {"foreign": 0.25, "english": 0.25, "misplaced": 0.0, "silent": 0.25, "doubtful": 0.25})
        self.assertEqual([x["verdict"] for x in c["lines"]], ["foreign", "english", "silent", "doubtful", None, "past_end"])

    def test_no_eligible_line_and_no_foreign_time_give_nulls(self):
        c = self.one([], [cue(0, 1000)])
        self.assertEqual(set(c["shares"].values()), {None})
        self.assertIsNone(c["coverage"])
        self.assertEqual(c["offset"], {"best_shift_ms": None, "coverage": None, "coverage_at_zero": None, "agrees": None})
        self.assertEqual(c["uncovered"], [])

    def test_no_cues_cover_nothing_and_have_no_offset(self):
        c = self.one([seg(0, 0, 3000)], [])
        self.assertEqual((c["coverage"], spans(c["uncovered"])), (0.0, [(0, 3000)]))
        self.assertIsNone(c["offset"]["best_shift_ms"])

    def test_coverage_is_of_foreign_segment_time_by_any_cue_counted_once(self):
        c = self.one([seg(0, 1000, 3000), seg(1, 3500, 5500)],  # one run of 4.5 s, 4 s of segment time
                     [cue(1000, 2000), cue(1500, 2500), cue(3000, 4500)])
        self.assertEqual(c["coverage"], (1500 + 1000) / 4000)

    def test_an_uncovered_run_of_2000_ms_is_listed_and_1999_is_not(self):
        self.assertEqual(self.one([seg(0, 0, 5000)], [cue(0, 3001)])["uncovered"], [])
        self.assertEqual(spans(self.one([seg(0, 0, 5000)], [cue(0, 3000)])["uncovered"]), [(3000, 5000)])
        self.assertEqual(spans(self.one([seg(0, 0, 5000)], [cue(0, 3001)], uncovered_min_ms=1999)["uncovered"]), [(3001, 5000)])

    def test_uncovered_pieces_merge_by_the_gap_but_not_over_another_verdict(self):
        segs = [seg(0, 0, 1000), seg(1, 2000, 3000)]
        self.assertEqual(spans(self.one(segs, [cue(9000, 9500)])["uncovered"]), [(0, 3000)])
        for between in (U, E):
            self.assertEqual(self.one(segs + [seg(2, 1200, 1400, a=between)], [cue(9000, 9500)])["uncovered"], [])
        self.assertEqual(self.one(segs, [cue(9000, 9500)], run_gap_ms=999)["uncovered"], [])


    def test_uncovered_pieces_never_merge_across_time_a_cue_covers(self):
        segs = [seg(0, 0, 3000)]  # pieces of 1.5 s and 0.9 s either side of a 0.6 s cue
        self.assertEqual(self.one(segs, [cue(1500, 2100)])["uncovered"], [])
        apart = [seg(0, 0, 2000), seg(1, 2800, 4800)]
        self.assertEqual(spans(self.one(apart, [cue(9000, 9500)])["uncovered"]), [(0, 4800)])
        self.assertEqual(spans(self.one(apart, [cue(2300, 2400)])["uncovered"]), [(0, 2000), (2800, 4800)])


class Offset(unittest.TestCase):
    FOREIGN = [[10000, 12000], [20000, 21000]]

    def check(self, cues, foreign=None, **bars):
        return fs.offset_check(fs.union(cues), foreign or self.FOREIGN, dict(BARS, **bars))

    def moved(self, by):
        return [(s + by, e + by) for s, e in self.FOREIGN]

    def test_a_file_moved_either_way_is_moved_back(self):
        self.assertEqual(self.check(self.moved(3000)), {"best_shift_ms": -3000, "coverage": 1.0, "coverage_at_zero": 0.0, "agrees": False})
        self.assertEqual(self.check(self.moved(-3000)), {"best_shift_ms": 3000, "coverage": 1.0, "coverage_at_zero": 0.0, "agrees": False})

    def test_no_shift_covering_anything_is_no_shift_and_no_agreement(self):
        self.assertEqual(self.check([(90000, 91000)]), {"best_shift_ms": None, "coverage": 0.0, "coverage_at_zero": 0.0, "agrees": None})
        offset = self.check([(90000, 91000)])
        r = {"film": {"media_file_id": 1}, "bars": BARS, "window_counts": dict.fromkeys(fs.WINDOW_VERDICTS, 0), "foreign_ms": 0,
             "doubtful_ms": 0, "long_foreign_runs": 0, "doubtful_runs": [], "past_clip_segments": 0, "failed_clips": {}, "text_refused": [], "text_unheard": [], "text_candidates": None,
             "candidates": [{"sidecar_id": 5, "origin": "FILE", "counts": dict.fromkeys(fs.LINE_VERDICTS, 0), "eligible": 0,
                             "past_end": 0, "coverage": 0.0, "uncovered": [], "offset": offset}]}
        self.assertTrue(fs.result_lines(r)[-1].endswith("best shift none: no shift covers foreign speech"))

    def test_agreement_is_at_most_1000_ms(self):
        for by, agrees in ((1000, True), (-1000, True), (1100, False), (-1100, False)):
            got = self.check(self.moved(by))
            self.assertEqual((got["best_shift_ms"], got["agrees"]), (-by, agrees))
        self.assertTrue(self.check(self.moved(1100), offset_agree_ms=1100)["agrees"])

    def test_ties_go_to_the_smallest_shift_then_the_negative_one(self):
        one = [[10000, 11000]]
        self.assertEqual(self.check([(8000, 9000), (12000, 13000)], one)["best_shift_ms"], -2000)
        self.assertEqual(self.check([(8000, 9000), (13000, 14000)], one)["best_shift_ms"], 2000)
        self.assertEqual(self.check([(9000, 12000)], one)["best_shift_ms"], 0)
        self.assertEqual(self.check([(10500, 13000)], one)["best_shift_ms"], -500)

    def test_the_search_range_and_step(self):
        self.assertEqual(self.check(self.moved(30000))["best_shift_ms"], -30000)
        self.assertEqual(self.check(self.moved(-30000))["best_shift_ms"], 30000)
        beyond = self.check([(40100, 42100)], [[10000, 12000]])
        self.assertEqual((beyond["best_shift_ms"], beyond["coverage"]), (-30000, 0.95))
        self.assertEqual(self.check([(40100, 42100)], [[10000, 12000]], offset_range_ms=30100)["best_shift_ms"], -30100)
        self.assertEqual(self.check(self.moved(2050))["best_shift_ms"], -2000)
        self.assertEqual(self.check(self.moved(2050), offset_step_ms=50)["best_shift_ms"], -2050)

    def test_overlapping_cues_count_once_under_a_shift(self):
        got = self.check([(10000, 11000), (10000, 11000)], [[10000, 12000]])
        self.assertEqual((got["coverage"], got["coverage_at_zero"]), (0.5, 0.5))


class Cli(unittest.TestCase):
    def setUp(self):
        self.out = tempfile.mkdtemp(prefix=PRIVATE)  # the path is private too
        self.addCleanup(lambda: shutil.rmtree(self.out))

    def put(self, name, obj):
        with open(os.path.join(self.out, name), "w", encoding="utf-8") as f:
            f.write(obj if isinstance(obj, str) else json.dumps(obj))

    def results(self, fid, records, lines=None, incomplete=False, flagged=None):
        segments = [{"start_ms": r["start_ms"], "end_ms": r["end_ms"], "flags": ["x"], "text": PRIVATE} for r in records]
        segments.append({"start_ms": 80000, "end_ms": 81000, "flags": flagged or [], "text": PRIVATE})
        self.put("film-%d.json" % fid, {"film": {"media_file_id": fid, "server_path": "/media/" + PRIVATE}, "incomplete": incomplete, "segments": segments, "speech": []})
        self.put("film-%d.confirm.json" % fid, {"records": records})
        if lines is not None:
            self.put("film-%d.lines.json" % fid, lines)

    def run_it(self, *args):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            rc = fs.main(["score", "--out-dir", self.out] + list(args))
        self.assertNotIn(PRIVATE, out.getvalue() + err.getvalue())
        return rc, out.getvalue().splitlines(), err.getvalue().splitlines()

    def saved(self, fid):
        with open(os.path.join(self.out, "film-%d.score.json" % fid), encoding="utf-8") as f:
            return json.load(f)

    def one_film(self):
        lines = {"candidates": [{"sidecar_id": 5, "origin": "OPENSUBTITLES", "lines": [line(1000, 3000, a=F, b=F), line(20000, 21000, b=E)]}]}
        self.results(7, [seg(0, 1000, 3000), seg(1, 10000, 14000), seg(2, 30000, 31500, a=U), seg(3, 40000, 40010)], lines)

    def test_the_printed_lines_and_the_saved_result(self):
        self.one_film()
        rc, out, err = self.run_it("--film-id", "7")
        self.assertEqual((rc, err), (0, []))
        self.assertEqual(out, [
            "film 7 score windows: 2 foreign, 0 english, 1 doubtful, 1 too short; 0 run past the 30 s heard (the rest counted doubtful)",
            "film 7 score runs: foreign 6.0 s, 2 run(s) of 2.0 s or more; doubtful 1.5 s in 1 run(s)",
            "film 7 score candidate 5 (OPENSUBTITLES): 2 eligible lines: 1 foreign, 0 english, 1 misplaced, 0 silent, 0 doubtful; 0 past the end; "
            "coverage 33%; 1 uncovered foreign run(s), longest 4.0 s; best shift +0 ms (coverage 33%), agrees"])
        r = self.saved(7)
        self.assertEqual((r["film"], r["bars"]), ({"media_file_id": 7}, BARS))
        self.assertEqual(spans(r["foreign_runs"]), [(1000, 3000), (10000, 14000)])
        self.assertEqual(spans(r["candidates"][0]["uncovered"]), [(10000, 14000)])
        self.assertNotIn(PRIVATE, json.dumps(r))

    def test_failed_clips_are_counted_and_said_for_each_result_and_nothing_is_said_without_one(self):
        bad = dict(line(1000, 3000, error="x"), joined_ms=[[1000, 3000]])
        records = [seg(0, 1000, 3000, error="x"), seg(1, 10000, 14000), seg(2, 40000, 40002, error="x", too_short=True)]
        self.results(7, records, {"candidates": [{"sidecar_id": 5, "origin": "FILE", "lines": [bad, bad]}]})
        out = self.run_it("--film-id", "7")[1]
        self.assertEqual(out[2:4], ["film 7 score: 1 of 2 confirm clips failed (counted doubtful)", "film 7 score: 1 of 1 lines clips failed (counted doubtful)"])
        self.assertEqual(self.saved(7)["failed_clips"], {"confirm": [1, 2], "lines": [1, 1]})
        self.one_film()
        self.assertNotIn("failed", " ".join(self.run_it("--film-id", "7")[1]))

    def test_the_longest_uncovered_run_is_the_one_printed(self):
        self.results(7, [seg(0, 0, 2500), seg(1, 10000, 14000)], {"candidates": [{"sidecar_id": 5, "origin": "FILE", "lines": []}]})
        _, out, _ = self.run_it()
        self.assertIn("2 uncovered foreign run(s), longest 4.0 s", out[2])

    def test_a_confirm_result_of_another_scan_with_the_same_segments_count_is_refused(self):
        self.results(7, [seg(0, 0, 2000)])
        self.put("film-7.confirm.json", {"records": [seg(0, 0, 2001)]})
        self.assertEqual(self.run_it(), (1, [], ["film 7 score: the confirm result does not cover the scan's flagged segments: run confirm again"]))

    def test_the_ends_of_the_bars_ranges_are_allowed(self):
        for given in ({"a_foreign": 0, "b_english": 1}, {"offset_range_ms": 0}, {"offset_step_ms": 30000}):
            self.put("bars", given)
            self.assertEqual(fs.load_bars(os.path.join(self.out, "bars")), dict(BARS, **given))

    def test_custom_bars_are_used_and_echoed(self):
        self.one_film()
        self.put("bars", {"a_foreign": 0.5, "b_foreign": 0.5})
        rc, out, _ = self.run_it("--bars", os.path.join(self.out, "bars"))
        self.assertEqual(rc, 0)
        self.assertEqual(out[0], "film 7 score windows: 3 foreign, 0 english, 0 doubtful, 1 too short; 0 run past the 30 s heard (the rest counted doubtful)")
        self.assertEqual(self.saved(7)["bars"], dict(BARS, a_foreign=0.5, b_foreign=0.5))

    def test_a_bad_bars_file_is_refused_and_nothing_is_scored(self):
        self.one_film()
        path = os.path.join(self.out, "bars")
        for text, want in (('{"b_foreing": 0.5}', "unknown bar(s): b_foreing"), ('{"b_foreign": "0.5"}', "bar b_foreign is not"),
                           ('{"b_foreign": true}', "bar b_foreign is not"), ('{"offset_step_ms": 0}', "bar offset_step_ms is not"),
                           ('{"run_gap_ms": 1.5}', "bar run_gap_ms is not"), ('{"run_gap_ms": -1}', "bar run_gap_ms is not"),
                           ('{"b_foreign": 80}', "bar b_foreign is not"), ('{"a_english": -0.1}', "bar a_english is not"),
                           ('{"misplaced_b": NaN}', "bar misplaced_b is not"), ('{"a_foreign": Infinity}', "bar a_foreign is not"),
                           ('{"run_gap_ms": Infinity}', "bar run_gap_ms is not"), ('{"offset_step_ms": 60000}', "bar offset_step_ms is not"),
                           ('{"offset_range_ms": 50}', "bar offset_step_ms is not"),
                           ("[1]", "one JSON object"), ("nonsense", "cannot read the bars file")):
            self.put("bars", text)
            rc, out, err = self.run_it("--bars", path)
            self.assertEqual((rc, out), (2, []), text)
            self.assertIn(want, err[0])
        self.assertFalse(os.path.exists(os.path.join(self.out, "film-7.score.json")))

    def test_without_ids_every_confirmed_film_is_taken_and_a_bad_one_fails_at_the_end(self):
        records = [seg(0, 1000, 3000)]
        self.results(1, records, incomplete=True)
        self.results(2, records)
        os.remove(os.path.join(self.out, "film-2.json"))
        self.results(3, records, flagged=["x"])  # a flagged segment the confirm result never saw
        self.results(4, records, lines="{" + PRIVATE)
        self.results(5, records, lines={"candidates": [{"lines": [{"text": PRIVATE}]}]})
        self.results(6, records)
        self.put("film-6.confirm.json", "{")
        self.results(10, records)
        self.put("film-notes.confirm.json", "{")
        self.put("film-11.json", {})  # scanned, not confirmed: not asked for
        rc, out, err = self.run_it()
        self.assertEqual(rc, 1)
        self.assertEqual(err, [
            "film 1 score: the scan result is missing, unreadable or incomplete",
            "film 2 score: the scan result is missing, unreadable or incomplete",
            "film 3 score: the confirm result does not cover the scan's flagged segments: run confirm again",
            "film 4 score: the lines result is unreadable",
            "film 5 score: a result cannot be scored or written (KeyError)",
            "film 6 score: the confirm result is missing or unreadable"])
        self.assertEqual(out, [
            "film 10 score windows: 1 foreign, 0 english, 0 doubtful, 0 too short; 0 run past the 30 s heard (the rest counted doubtful)",
            "film 10 score runs: foreign 2.0 s, 1 run(s) of 2.0 s or more; doubtful 0.0 s in 0 run(s)",
            "film 10 score: no lines result, so no candidate is scored (run 'lines --film-id 10' first)"])
        self.assertIsNone(self.saved(10)["candidates"])

    def test_a_film_that_fails_loses_its_older_score_and_nothing_else(self):
        self.one_film()
        self.assertEqual(self.run_it("--film-id", "7")[0], 0)
        self.put("film-8.score.json", {})
        self.put("film-7.confirm.json", "{")
        self.assertEqual(self.run_it("--film-id", "7")[0], 1)
        self.assertEqual(sorted(os.listdir(self.out)), ["film-7.confirm.json", "film-7.json", "film-7.lines.json", "film-8.score.json"])

    def test_several_ids_and_one_with_no_confirm_result(self):
        self.results(2, [seg(0, 1000, 3000)])
        self.put("film-3.json", {"segments": []})
        rc, out, err = self.run_it("--film-id", "3", "--film-id", "2")
        self.assertEqual((rc, err), (1, ["film 3 score: the confirm result is missing or unreadable"]))
        self.assertTrue(out[0].startswith("film 2 score windows:"))

    def text_result(self, fid, *candidates, at=None):
        """candidates: (sidecar_id, english, shift_ms). The scan is dated 1000, the text result at `at`."""
        name = "film-%d.text.json" % fid
        self.put(name, {"candidates": [{"sidecar_id": s, "origin": "FILE", "english": e, "shift_ms": m} for s, e, m in candidates]})
        os.utime(os.path.join(self.out, "film-%d.json" % fid), (1000, 1000))
        os.utime(os.path.join(self.out, name), (at or 2000, at or 2000))

    REFUSED = "film 7 score candidate %d (FILE): refused: its words are the film's English, moved by %s s"

    def test_a_refused_candidate_the_lines_step_skipped_is_shown_with_its_shift(self):
        self.one_film()  # lines result of candidate 5
        self.text_result(7, (3, True, -23500), (5, False, None))
        rc, out, _ = self.run_it("--film-id", "7")
        self.assertEqual(rc, 0)
        self.assertEqual(out[2], self.REFUSED % (3, "-23.5"))
        self.assertTrue(out[3].startswith("film 7 score candidate 5 (OPENSUBTITLES): 2 eligible lines:"))
        self.assertTrue(out[3].endswith("agrees"))
        self.assertEqual(len(out), 4)
        self.assertEqual(self.saved(7)["text_refused"], [{"sidecar_id": 3, "origin": "FILE", "shift_ms": -23500}])

    def test_a_refused_candidate_that_has_lines_keeps_its_figures_and_says_refused(self):
        self.one_film()
        self.text_result(7, (5, True, 1500))
        out = self.run_it("--film-id", "7")[1]
        self.assertEqual(len(out), 3)
        self.assertTrue(out[2].endswith("agrees; refused: its words are the film's English, moved by +1.5 s"))

    def test_with_every_candidate_refused_nothing_asks_for_the_lines_step(self):
        self.results(7, [])
        self.text_result(7, (3, True, 0), (4, True, 2000))
        rc, out, _ = self.run_it("--film-id", "7")
        self.assertEqual((rc, out[2:]), (0, [self.REFUSED % (3, "+0.0"), self.REFUSED % (4, "+2.0")]))

    def test_a_candidate_neither_refused_nor_in_the_lines_is_named_as_not_heard(self):
        self.one_film()  # lines result of candidate 5
        self.text_result(7, (5, False, None), (6, False, None))
        out = self.run_it("--film-id", "7")[1]
        self.assertEqual(out[2], "film 7 score candidate 6 (FILE): not heard yet (run 'lines --film-id 7')")
        self.assertEqual((len(out), self.saved(7)["text_unheard"]), (4, [{"sidecar_id": 6, "origin": "FILE"}]))

    def test_a_lines_result_older_than_the_scan_counts_as_none_and_one_of_the_same_instant_does_not(self):
        self.one_film()
        for at, scored in ((999, False), (1000, True)):
            os.utime(os.path.join(self.out, "film-7.json"), (1000, 1000))
            os.utime(os.path.join(self.out, "film-7.lines.json"), (at, at))
            self.assertEqual(self.run_it("--film-id", "7")[0], 0)
            self.assertEqual(self.saved(7)["candidates"] is not None, scored, at)

    def test_with_a_candidate_not_refused_and_no_lines_the_lines_step_is_still_asked_for(self):
        self.results(7, [])
        self.text_result(7, (3, True, 0), (4, False, None))
        self.assertEqual(self.run_it("--film-id", "7")[1][2:], [self.REFUSED % (3, "+0.0"),
                         "film 7 score candidate 4 (FILE): not heard yet (run 'lines --film-id 7')"])

    def test_a_film_with_no_candidate_says_so(self):
        self.results(7, [])
        self.text_result(7)
        self.assertEqual(self.run_it("--film-id", "7")[1][2:], ["film 7 score: no candidate subtitle to score"])

    def test_a_text_result_older_than_the_scan_is_ignored_and_an_unreadable_one_fails(self):
        self.results(7, [])
        self.text_result(7, (3, True, 0), at=999)
        rc, out, _ = self.run_it("--film-id", "7")
        self.assertEqual((rc, out[2:]), (0, ["film 7 score: no lines result, so no candidate is scored (run 'lines --film-id 7' first)"]))
        self.put("film-7.text.json", "{")
        rc, out, err = self.run_it("--film-id", "7")
        self.assertEqual((rc, out, err), (1, [], ["film 7 score: the text match result is unreadable"]))

    def test_a_text_result_names_no_film_to_score(self):
        self.results(2, [])
        self.put("film-9.text.json", {"candidates": []})
        self.assertEqual(fs.film_ids(self.out), [2])

    def test_nothing_to_score_is_said_and_the_report_does_not_read_a_score_as_a_scan(self):
        self.assertEqual(self.run_it()[:2], (0, ["forced-check: no confirm result to score yet"]))
        self.put("film-7.score.json", {"film": {}})
        self.put("films.jsonl", "")
        self.put("sidecars.jsonl", "")
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.assertEqual(fc.main(["report", "--export", self.out, "--out-dir", self.out]), 0)
        self.assertIn("no results yet", out.getvalue())


if __name__ == "__main__":
    unittest.main()
