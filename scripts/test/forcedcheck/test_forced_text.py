"""The text match and the queue's questions (K1c) of forced_text.py, on hand-made transcripts with hand-worked numbers."""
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
import forced_lines as fl  # noqa: E402
import forced_text as ft  # noqa: E402

PRIVATE = "Zebraville"
BARS = ft.BARS
NOUNS = ("castle dragon sword shield crown river forest bridge tower garden window candle mirror saddle anchor lantern barrel hammer pillow feather bucket "
         "ladder helmet banner goblet orchard meadow harbor cellar chimney quiver dagger sandal basket kettle pebble thimble wagon trumpet violin parrot walrus "
         "badger otter falcon salmon beetle spider rabbit turtle donkey pigeon lizard monkey weasel ferret heron magpie raven sparrow gravel marble copper "
         "silver walnut almond pepper ginger butter biscuit").split()


def three(i):
    """Three content words of line i's own (no other line holds any of them)."""
    return ["%s%s" % (NOUNS[i % len(NOUNS)], "abcdefgh"[i // len(NOUNS)] + tail) for tail in ("x", "y", "z")]


def cue(start, words, length=2000):
    return {"start_ms": start, "end_ms": start + length, "text": words if isinstance(words, str) else " ".join(words)}


def heard(t, words, step=300, length=200):
    """Whisper's word rows from t: one each `step` ms, `length` long."""
    return [[" " + w, t + i * step, t + i * step + length, 0.9] for i, w in enumerate(words)]


def segment(*rows, flags=()):
    return {"flags": list(flags), "words": [r for group in rows for r in group]}


def scan(*segments):
    return {"segments": list(segments)}


def words(*groups, **kw):
    return ft.transcript(scan(segment(*groups, **kw)))


def late(n, by=23500, first=100000, gap=20000):
    """n lines spoken `gap` apart, each cued `by` ms after it was said: (cues, transcript)."""
    spoken = [heard(first + i * gap, three(i)) for i in range(n)]
    return [cue(first + i * gap + by, three(i)) for i in range(n)], words(*spoken)


def figures(r):
    return {k: r[k] for k in ("eligible", "usable", "found", "on_speech", "shift_ms", "english")}


class Match(unittest.TestCase):
    def test_a_file_23_and_a_half_seconds_late_is_found_at_its_shift(self):
        cues, heard_words = late(12)
        r = ft.match_cues(cues, heard_words)
        self.assertEqual(figures(r), {"eligible": 12, "usable": 12, "found": 12, "on_speech": 12, "shift_ms": -23500, "english": True})
        self.assertEqual(r["cues"][:2], [{"start_ms": 123500, "time_ms": 100000, "distance_ms": -23500}, {"start_ms": 143500, "time_ms": 120000, "distance_ms": -23500}])
        self.assertEqual(len(r["cues"]), 12)

    def test_a_file_in_time_and_one_that_is_early(self):
        for by, shift in ((0, 0), (-7000, 7000)):
            r = ft.match_cues(*late(10, by=by))
            self.assertEqual((r["found"], r["shift_ms"], r["english"]), (10, shift, True))

    def test_a_translated_file_is_not_found(self):
        cues, _ = late(12)
        r = ft.match_cues(cues, words(*[heard(100000 + i * 20000, three(20 + i)) for i in range(12)]))
        self.assertEqual(figures(r), {"eligible": 12, "usable": 12, "found": 0, "on_speech": 0, "shift_ms": None, "english": False})
        self.assertEqual(r["cues"], [])

    def test_chance_matches_at_scattered_distances_do_not_add_up(self):
        cues = [cue(100000 + i * 20000, three(i)) for i in range(12)]
        spoken = [heard(100000 + i * 20000 + 7000 * (i + 1), three(i)) for i in range(12)]
        r = ft.match_cues(cues, words(*spoken))
        self.assertEqual((r["found"], r["english"]), (1, False))

    def test_only_unflagged_segments_count(self):
        cues, _ = late(10, by=0)
        spoken = [heard(100000 + i * 20000, three(i)) for i in range(10)]
        flagged = scan(*[segment(s, flags=["window_language"]) for s in spoken])
        self.assertEqual(ft.transcript(flagged), [])
        self.assertEqual(ft.match_cues(cues, ft.transcript(flagged))["found"], 0)
        half = scan(*[segment(s, flags=["x"] if i < 3 else []) for i, s in enumerate(spoken)])
        self.assertEqual(ft.match_cues(cues, ft.transcript(half))["found"], 7)

    def test_ten_lines_refuse_and_nine_do_not(self):
        self.assertEqual(figures(ft.match_cues(*late(9))), {"eligible": 9, "usable": 9, "found": 9, "on_speech": 9, "shift_ms": -23500, "english": False})
        self.assertTrue(ft.match_cues(*late(10))["english"])

    def test_half_of_the_lines_on_speech_refuses_and_under_half_does_not(self):
        for others, on_speech, english in ((10, 20, True), (11, 21, False)):
            cues, found = late(10, by=-5000)
            spoken = [(s, e, w) for s, e, w in found]
            for i in range(others):  # lines in another language, over speech at the same shift
                cues.append(cue(400000 + i * 20000, three(30 + i)))
                spoken.append((405000 + i * 20000, 405200 + i * 20000, "unrelated"))
            cues.append(cue(900000, three(60)))  # over silence: not counted
            r = ft.match_cues(cues, sorted(spoken))
            self.assertEqual(figures(r), {"eligible": 11 + others, "usable": 11 + others, "found": 10, "on_speech": on_speech, "shift_ms": 5000, "english": english})

    def test_on_speech_is_a_word_overlapping_the_line_moved_by_the_shift(self):
        cues, found = late(10, by=-5000)
        other = cue(400000, three(30))  # moved by +5000 it spans 405000 to 407000
        for start, end, on in ((407000, 407200, 0), (406999, 407200, 1), (404800, 405000, 0), (404800, 405001, 1),
                               (400500, 400700, 0), (404999, 404999, 0), (405000, 405000, 1), (407000, 407000, 0)):
            r = ft.match_cues(cues + [other], sorted(found + [(start, end, "unrelated")]))
            self.assertEqual(r["on_speech"], 10 + on, (start, end))

    def test_a_found_line_counts_on_speech_even_when_the_median_shift_leaves_it_over_silence(self):
        cues, found = late(10, by=0)
        odd = cue(400000, three(30), length=1500)
        r = ft.match_cues(cues + [odd], sorted(found + words(heard(403000, three(30)))))
        self.assertEqual((r["found"], r["on_speech"], r["shift_ms"]), (11, 11, 0))

    def test_a_usable_line_has_three_distinct_content_words_and_is_eligible(self):
        cues = [cue(0, "the castle and the dragon"), cue(5000, "castle dragon sword"), cue(10000, "castle castle castle dragon"),
                cue(15000, "castle dragon sword", length=999), cue(20000, "the and of to")]
        eligible, usable = ft.usable_cues(cues, BARS)
        self.assertEqual((eligible, [c["start_ms"] for c, _ in usable], usable[0][1]), (4, [5000], {"castle", "dragon", "sword"}))

    def test_numbers_and_punctuation_are_read_alike(self):
        r = ft.match_cues([cue(0, "25 golden, rings!")], words(heard(0, ["Twenty-five", "Golden", "rings."])))
        self.assertEqual(r["found"], 1)
        self.assertEqual(ft.transcript(scan(segment([[" 25", 10, 20, 0.9]]))), [(10, 20, "five"), (10, 20, "twenty")])


class Finds(unittest.TestCase):
    def finds(self, text, spoken, length=2000, **bars):
        index = {}
        for start, word in spoken:
            index.setdefault(word, []).append((start, start + 200))
        return ft.finds(cue(0, text, length=length), set(text.split()), index, dict(BARS, **bars))

    def held(self, text, n):
        """Whether n of the cue's words, said one after another, find it."""
        return bool(self.finds(text, [(i * 300, w) for i, w in enumerate(text.split()[:n])], length=4000))

    def test_three_quarters_of_the_content_words_rounded_up_and_never_under_three(self):
        four, five, eight = (" ".join(NOUNS[:n]) for n in (4, 5, 8))
        self.assertEqual([self.held(" ".join(NOUNS[:3]), n) for n in (2, 3)], [False, True])
        self.assertEqual([self.held(four, n) for n in (2, 3)], [False, True])
        self.assertEqual([self.held(five, n) for n in (3, 4)], [False, True])
        self.assertEqual([self.held(eight, n) for n in (5, 6)], [False, True])
        self.assertEqual(self.finds("castle dragon sword", [(0, "castle"), (300, "dragon")], match_share=0.1), [])

    def test_the_stretch_is_at_most_the_lines_length_and_two_seconds_more(self):
        text = "castle dragon sword"
        self.assertEqual(self.finds(text, [(100, "castle"), (400, "dragon"), (3900, "sword")]), [(100, 4100, 3)])
        self.assertEqual(self.finds(text, [(100, "castle"), (400, "dragon"), (3901, "sword")]), [])
        self.assertEqual(self.finds(text, [(100, "castle"), (400, "dragon"), (3901, "sword")], slack_ms=2001), [(100, 4101, 3)])

    def test_a_word_of_no_length_at_the_very_end_of_the_stretch_counts(self):
        index = {"castle": [(100, 300)], "dragon": [(400, 600)], "sword": [(4100, 4100)]}
        self.assertEqual(ft.finds(cue(0, "castle dragon sword"), {"castle", "dragon", "sword"}, index, BARS), [(100, 4100, 3)])

    def test_a_word_said_twice_counts_once(self):
        self.assertEqual(self.finds("castle dragon sword", [(0, "castle"), (300, "castle"), (600, "dragon")]), [])

    def test_of_overlapping_finds_the_most_words_then_the_shortest_then_the_earliest_stays(self):
        text = "castle dragon sword shield"
        most = [(0, "castle"), (1000, "dragon"), (2000, "sword"), (4200, "shield"), (4600, "castle")]
        self.assertEqual(self.finds(text, most), [(1000, 4800, 4)])
        shortest = [(0, "castle"), (1000, "dragon"), (2000, "sword"), (4500, "shield")]
        self.assertEqual(self.finds(text, shortest), [(0, 2200, 3)])
        later_is_shorter = [(0, "shield"), (3000, "castle"), (3300, "dragon"), (3900, "sword")]
        self.assertEqual(self.finds(text, later_is_shorter), [(3000, 4100, 3)])
        earliest = [(0, "castle"), (300, "dragon"), (600, "sword"), (900, "castle")]
        self.assertEqual(self.finds(text, earliest), [(0, 800, 3)])

    def test_finds_apart_are_all_kept(self):
        chorus = [(t + i * 300, w) for t in (0, 5000, 10000) for i, w in enumerate(["castle", "dragon", "sword"])]
        self.assertEqual(self.finds("castle dragon sword", chorus), [(0, 800, 3), (5000, 5800, 3), (10000, 10800, 3)])


class Cluster(unittest.TestCase):
    def test_the_distance_with_the_most_cues_wins_over_a_nearer_one(self):
        self.assertEqual(ft.best_cluster([(100, 0), (20000, 1), (20500, 2)], 3000), {1: 20000, 2: 20500})

    def test_the_tolerance_reaches_either_side_and_no_further(self):
        self.assertEqual(len(ft.best_cluster([(10000, 0), (16000, 1)], 3000)), 2)
        self.assertEqual(len(ft.best_cluster([(10000, 0), (16001, 1)], 3000)), 1)
        self.assertEqual(len(ft.best_cluster([(-16000, 0), (-10000, 1)], 3000)), 2)

    def test_ties_go_to_the_smallest_distance_then_the_negative_one(self):
        self.assertEqual(ft.best_cluster([(-10000, 0), (10000, 1)], 3000), {0: -10000})
        self.assertEqual(ft.best_cluster([(-12000, 0), (8000, 1)], 3000), {1: 8000})
        self.assertEqual(ft.best_cluster([(-8000, 0), (12000, 1)], 3000), {0: -8000})
        self.assertEqual(ft.best_cluster([(0, 0), (20000, 1)], 3000), {0: 0})

    def test_a_cue_counts_once_however_often_it_is_found_there(self):
        self.assertEqual(sorted(ft.best_cluster([(0, 0), (1000, 0), (2000, 0), (50000, 1), (50500, 2)], 3000)), [1, 2])
        self.assertEqual(ft.best_cluster([(0, 0), (2500, 0), (2600, 1)], 3000), {0: 2500, 1: 2600})  # its find nearest the middle

    def test_the_shift_is_the_median_of_the_cluster(self):
        cues = [cue(100000, three(0)), cue(200000, three(1)), cue(300000, three(2))]
        spoken = words(heard(100000, three(0)), heard(200100, three(1)), heard(302000, three(2)))
        self.assertEqual(ft.match_cues(cues, spoken)["shift_ms"], 100)

    def test_a_chorus_sung_often_counts_each_line_once_and_still_clusters(self):
        song = ["castle", "dragon", "sword"]
        cues = [cue(10000 + i * 100000, song) for i in range(10)]
        r = ft.match_cues(cues, words(*[heard(10000 + i * 100000, song) for i in range(10)]))
        self.assertEqual((r["found"], r["on_speech"], r["shift_ms"], r["english"]), (10, 10, 0, True))
        one = ft.match_cues(cues[:1], words(*[heard(10000 + i * 100000, song) for i in range(10)]))
        self.assertEqual(one["found"], 1)

    def test_no_cues_and_no_transcript(self):
        none = {"eligible": 0, "usable": 0, "found": 0, "on_speech": 0, "shift_ms": None, "english": False}
        self.assertEqual(figures(ft.match_cues([], words(heard(0, three(0))))), none)
        self.assertEqual(figures(ft.match_cues([cue(0, three(0))], [])), dict(none, eligible=1, usable=1))


def srt(cues):
    stamp = lambda ms: "%02d:%02d:%02d,%03d" % (ms // 3600000, ms // 60000 % 60, ms // 1000 % 60, ms % 1000)  # noqa: E731
    return "\n".join("%d\n%s --> %s\n%s\n" % (i + 1, stamp(c["start_ms"]), stamp(c["end_ms"]), c["text"]) for i, c in enumerate(cues))


class Cli(unittest.TestCase):
    """Film 2 has candidate 8, the film's English 5 s late, and candidate 9, a translation; film 3 has none."""
    ENGLISH = [cue(105000 + i * 20000, three(i)) for i in range(10)]
    OTHER = [cue(105000 + i * 20000, three(40 + i) + [PRIVATE]) for i in range(10)]

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(lambda: shutil.rmtree(self.tmp))
        self.export, self.out = os.path.join(self.tmp, "export"), os.path.join(self.tmp, "out")
        os.makedirs(os.path.join(self.export, "cues"))
        os.makedirs(self.out)
        self.films([{"media_file_id": 2, "server_path": "/media/%s.mkv" % PRIVATE, "size_bytes": 4}, {"media_file_id": 3, "size_bytes": 7}])
        self.sidecars((8, self.ENGLISH), (9, self.OTHER))
        self.scan(2, *[heard(100000 + i * 20000, three(i)) for i in range(10)])

    def put(self, path, rows):
        with open(path, "w", encoding="utf-8") as f:
            f.write(rows if isinstance(rows, str) else "".join(json.dumps(r) + "\n" for r in rows))

    def films(self, rows):
        self.put(os.path.join(self.export, "films.jsonl"), rows)

    def sidecars(self, *candidates, origin="FILE"):
        self.put(os.path.join(self.export, "sidecars.jsonl"),
                 [{"sidecar_id": sid, "media_file_id": 2, "offset_ms": 0, **({"origin": origin} if origin else {})} for sid, _ in candidates])
        for sid, cues in candidates:
            self.put(os.path.join(self.export, "cues", "%d.srt" % sid), srt(cues))

    def scan(self, fid, *groups, size=4, incomplete=False, flags=()):
        rows = [segment(*groups)] + [dict(segment(flags=["x"]), start_ms=1, end_ms=900) for _ in flags]
        path = os.path.join(self.out, "film-%d.json" % fid)
        self.put(path, json.dumps({"incomplete": incomplete, "film": {"media_file_id": fid, "size_bytes": size}, "segments": rows}))

    def run_it(self, *argv):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            rc = ft.main(list(argv))
        self.assertNotIn(PRIVATE, out.getvalue() + err.getvalue())
        return rc, out.getvalue().splitlines(), err.getvalue().splitlines()

    def text(self, fid=2):
        return self.run_it("text", "--export", self.export, "--out-dir", self.out, "--film-id", str(fid))

    def saved(self, fid=2):
        with open(os.path.join(self.out, "film-%d.text.json" % fid), encoding="utf-8") as f:
            return json.load(f)

    LINES = ["film 2 text candidate 8 (FILE): 10 eligible, 10 usable, 10 found of 10 on speech (100%), shift -5.0 s: refused, the film's English",
             "film 2 text candidate 9 (FILE): 10 eligible, 10 usable, 0 found of 0 on speech (none), shift none: not refused"]

    def test_one_candidate_left_prints_both_saves_the_times_and_exits_0(self):
        self.assertEqual(self.text(), (0, self.LINES, []))
        r = self.saved()
        self.assertEqual((r["schema"], r["film"], r["bars"]), (1, {"media_file_id": 2}, BARS))
        self.assertEqual([(c["sidecar_id"], c["origin"], c["english"], c["shift_ms"]) for c in r["candidates"]], [(8, "FILE", True, -5000), (9, "FILE", False, None)])
        self.assertEqual(r["candidates"][0]["cues"][0], {"start_ms": 105000, "time_ms": 100000, "distance_ms": -5000})
        with open(os.path.join(self.out, "film-2.text.json"), encoding="utf-8") as f:
            saved = f.read()
        self.assertNotIn(PRIVATE, saved)
        self.assertNotIn("castle", saved)
        self.assertEqual(self.run_it("summary", "--out-dir", self.out), (0, self.LINES, []))

    def test_every_candidate_refused_exits_3_and_says_so(self):
        self.sidecars((8, self.ENGLISH))
        self.assertEqual(self.text(), (3, [self.LINES[0], "film 2 text: every candidate is the film's English: nothing left to hear"], []))

    def test_a_film_with_no_candidate_exits_3_without_needing_a_scan(self):
        self.assertEqual(self.text(3), (3, ["film 3 text: no candidate subtitle in the export"], []))
        self.assertEqual(self.saved(3)["candidates"], [])

    def test_an_old_export_and_an_incomplete_or_missing_scan_are_errors(self):
        self.sidecars((8, self.ENGLISH), origin=None)
        rc, out, err = self.text()
        self.assertEqual((rc, out), (2, []))
        self.assertIn("make a new export with export.sh", err[0])
        self.sidecars((8, self.ENGLISH))
        self.scan(2, incomplete=True)
        self.assertEqual(self.text()[0], 2)
        os.remove(os.path.join(self.out, "film-2.json"))
        self.assertEqual(self.text()[0], 2)
        self.assertFalse(os.path.exists(os.path.join(self.out, "film-2.text.json")))

    def test_a_film_not_in_the_export_is_an_error(self):
        self.assertEqual(self.text(4)[2], ["forced-check: film 4 is not in the export"])

    def test_the_films_in_file_order(self):
        self.films([{"media_file_id": 30}, {"media_file_id": 4}, {"media_file_id": 0}])
        self.assertEqual(self.run_it("films", "--export", self.export), (0, ["30", "4", "0"], []))

    def test_a_bad_film_row_refuses_the_export_and_prints_no_id(self):
        for rows, want in (([{"media_file_id": 2}, {"media_file_id": "3; rm -rf x"}], "not a number"), ([{"media_file_id": True}], "not a number"),
                           ([{"media_file_id": -1}], "not a number"), ([{}], "not a number"), ([[2]], "not a number"),
                           ([{"media_file_id": 2}, {"media_file_id": 2}], "a film twice"), ("", "no films"), ("{nonsense\n", "cannot read")):
            self.films(rows)
            rc, out, err = self.run_it("films", "--export", self.export)
            self.assertEqual((rc, out), (2, []), rows)
            self.assertIn(want, err[0])

    def current(self, step, fid=2):
        return self.run_it("current", "--step", step, "--export", self.export, "--out-dir", self.out, "--film-id", str(fid))[0]

    def age(self, name, seconds):
        os.utime(os.path.join(self.out, name), (seconds, seconds))

    def result(self, step, obj, at=2000):
        self.put(os.path.join(self.out, "film-2.%s.json" % step), obj if isinstance(obj, str) else json.dumps(obj))
        self.age("film-2.%s.json" % step, at)
        self.age("film-2.json", 1000)

    def test_a_scan_is_current_when_complete_and_of_the_exported_file(self):
        self.assertEqual(self.current("scan"), 0)
        self.scan(2, size=5)
        self.assertEqual(self.current("scan"), 3)
        self.scan(2, incomplete=True)
        self.assertEqual(self.current("scan"), 3)
        self.put(os.path.join(self.out, "film-2.json"), "{")
        self.assertEqual(self.current("scan"), 3)
        os.remove(os.path.join(self.out, "film-2.json"))
        self.assertEqual(self.current("scan"), 3)

    def test_confirm_is_current_when_it_covers_the_flagged_segments_of_this_scan(self):
        self.scan(2, flags=["x"])
        covering = {"records": [{"kind": "segment", "ref": 1, "start_ms": 1, "end_ms": 900, "id": 0}]}
        self.assertEqual(self.current("confirm"), 3)
        self.result("confirm", covering)
        self.assertEqual(self.current("confirm"), 0)
        self.result("confirm", {"records": []})
        self.assertEqual(self.current("confirm"), 3)
        self.result("confirm", "{")
        self.assertEqual(self.current("confirm"), 3)
        self.result("confirm", covering, at=999)  # older than the scan: the scan was redone
        self.assertEqual(self.current("confirm"), 3)
        self.result("confirm", covering)
        self.films([{"media_file_id": 2, "size_bytes": 99}])  # the scan is of another file
        self.assertEqual(self.current("confirm"), 3)

    def lines_result(self, *ids, cues=None, at=2000):
        have = {c["sidecar_id"]: c["cues"] for c in fl.load_candidates(self.export, 2)}
        self.result("lines", {"candidates": [{"sidecar_id": i, "lines": cues if cues is not None else have[i]} for i in ids]}, at)

    def test_a_result_written_in_the_same_instant_as_the_scan_is_current(self):
        self.result("confirm", {"records": []}, at=1000)
        self.assertEqual(self.current("confirm"), 0)
        self.lines_result(9, at=1000)
        self.assertEqual(self.current("lines"), 0)

    def confirm_of(self, clips, failed=0, short=0, side="b"):
        records = [{"kind": "stretch", "id": i} for i in range(clips)] + [{"kind": "stretch", "id": 100 + i, "too_short": True} for i in range(short)]
        for r in records[:failed]:
            if side != "a":
                r["error"] = "x"
            if side != "b":
                r["a"] = {"error": "x"}
        self.result("confirm", {"records": records})
        return self.current("confirm")

    def test_confirm_is_kept_with_at_most_one_clip_in_twenty_failed(self):
        for side in ("a", "b", "both"):
            self.assertEqual([self.confirm_of(20, n, side=side) for n in (0, 1, 2, 20)], [0, 4, 3, 3], side)
        self.assertEqual(self.confirm_of(19, 1, short=1), 3)  # a clip too short to hear is not counted
        self.assertEqual(self.confirm_of(0), 0)

    def test_lines_is_kept_with_at_most_one_clip_in_twenty_failed(self):
        def state(clips, *bad, shared=0):
            have = fl.load_candidates(self.export, 2)[1]["cues"]
            heard = [{"start_ms": 0, "end_ms": 1, "text": "", "joined_ms": [[i, i + 1]], "error": None, "a": None} for i in range(clips)]
            for i, key in bad:
                heard[i][key] = "x" if key == "error" else {"error": "x"}
            self.result("lines", {"candidates": [{"sidecar_id": 9, "lines": have}, {"sidecar_id": 8, "lines": heard + heard[:shared]}]})
            return self.current("lines")
        self.assertEqual([state(20), state(20, (0, "error")), state(20, (0, "a"), (0, "error")), state(20, (0, "a"), (1, "error"))], [0, 4, 4, 3])
        self.assertEqual(state(20, *[(i, "error") for i in range(20)]), 3)
        self.assertEqual(state(20, (0, "a"), shared=5), 4)  # a shared clip fails once
        self.assertEqual(state(19, (18, "a"), shared=5), 3)  # and is one clip; the ten lines without a clip are none

    def test_lines_with_one_of_two_candidates_left_to_hear_is_not_current(self):
        self.sidecars((9, self.OTHER), (10, self.OTHER))
        self.lines_result(9)
        self.assertEqual(self.current("lines"), 3)
        self.lines_result(9, 10)
        self.assertEqual(self.current("lines"), 0)

    def test_lines_is_current_when_every_candidate_not_refused_is_in_it_as_exported(self):
        self.assertEqual(self.current("lines"), 3)
        self.lines_result(9)  # 8 is refused by the text match, so it need not be there
        self.assertEqual(self.current("lines"), 0)
        self.lines_result(8)
        self.assertEqual(self.current("lines"), 3)
        self.lines_result(8, 9, at=999)
        self.assertEqual(self.current("lines"), 3)
        self.lines_result(9, cues=fl.load_candidates(self.export, 2)[1]["cues"][:-1])
        self.assertEqual(self.current("lines"), 3)
        self.lines_result(9)
        self.put(os.path.join(self.export, "cues", "9.srt"), srt([dict(c, start_ms=c["start_ms"] + 1) for c in self.OTHER]))
        self.assertEqual(self.current("lines"), 3)


if __name__ == "__main__":
    unittest.main()
