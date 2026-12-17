import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "linecheck"))
import line_check as lc  # noqa: E402


def cue(a, b, text=""):
    return {"start_ms": a, "end_ms": b, "text": text}


class Normalise(unittest.TestCase):
    def test_music_brackets_html_dashes(self):
        self.assertEqual(lc.normalise("♪ Hello there ♫"), ["hello", "there"])
        self.assertEqual(lc.normalise("[door slams] Get out (loudly) now"), ["get", "out", "now"])
        self.assertEqual(lc.normalise("<i>Run away!</i>"), ["run", "away"])
        self.assertEqual(lc.normalise("- Hello\n- Who is it?"), ["hello", "who", "is", "it"])
        self.assertEqual(lc.normalise("—Wait for me"), ["wait", "for", "me"])

    def test_bracket_spanning_two_lines(self):
        self.assertEqual(lc.normalise("Hello [door\nslams] there friend"), ["hello", "there", "friend"])

    def test_speaker_label(self):
        self.assertEqual(lc.normalise("GUS-GUS: Hello, friends"), ["hello", "friends"])
        self.assertEqual(lc.normalise("MR SMITH: Sit down"), ["sit", "down"])
        self.assertEqual(lc.normalise("- GUS-GUS: Hello there"), ["hello", "there"])
        self.assertEqual(lc.normalise("-GUS-GUS: - Hello there"), ["hello", "there"])
        self.assertEqual(lc.normalise("Note: not a label"), ["note", "not", "a", "label"])

    def test_apostrophes_inside_words_only(self):
        self.assertEqual(lc.normalise("Where’s our 'new' guest?"), ["where's", "our", "new", "guest"])
        self.assertEqual(lc.normalise("Goin' home"), ["goin", "home"])

    def test_numbers_spelt_out(self):
        self.assertEqual(lc.normalise("25,000 Rupees"), ["twenty", "five", "thousand", "rupees"])
        self.assertEqual(lc.number_words(0), "zero")
        self.assertEqual(lc.number_words(101), "one hundred one")
        self.assertEqual(lc.number_words(1990), "one thousand nine hundred ninety")
        self.assertEqual(lc.number_words(2000000), "two million")
        self.assertEqual(lc.number_words(3000000000), "three billion")
        self.assertEqual(lc.number_words(40), "forty")


FROZEN = [
    "a", "about", "after", "all", "also", "an", "and", "any", "as", "at", "back", "be", "because", "but", "by",
    "can", "come", "could", "day", "do", "even", "first", "for", "from", "get", "give", "go", "good", "have", "he",
    "her", "him", "his", "how", "i", "if", "in", "into", "it", "its", "just", "know", "like", "look", "make", "me",
    "most", "my", "new", "no", "not", "now", "of", "on", "one", "only", "or", "other", "our", "out", "over",
    "people", "say", "see", "she", "so", "some", "take", "than", "that", "the", "their", "them", "then", "there",
    "these", "they", "think", "this", "time", "to", "two", "up", "us", "use", "want", "way", "we", "well", "what",
    "when", "which", "who", "will", "with", "work", "would", "year", "you", "your",
]


class StopWords(unittest.TestCase):
    def test_frozen_list_of_100(self):
        self.assertEqual(sorted(lc.STOP_WORDS), FROZEN)
        self.assertEqual(len(FROZEN), 100)


class Match(unittest.TestCase):
    def test_two_content_words_branch(self):
        words = ["the", "second", "star", "to", "the", "right"]
        self.assertEqual(lc.match_words(words, ["second", "star", "x"])[1], True)
        self.assertEqual(lc.match_words(words, ["star"])[1], False)  # one word is never enough here
        self.assertEqual(lc.match_words(words, ["second", "star"])[0], ["second", "star"])
        self.assertEqual(lc.match_words(["alpha", "beta", "gamma", "delta"], ["alpha", "beta"])[1], True)
        self.assertEqual(lc.match_words(["alpha", "beta", "gamma", "delta", "eps"], ["alpha", "beta"])[1], False)

    def test_fewer_than_two_content_words_branch(self):
        words = ["you", "to", "here"]# one content word ("here"): half of all three distinct words needed
        self.assertEqual(lc.match_words(words, ["you", "here"])[1], True)
        self.assertEqual(lc.match_words(words, ["here"])[1], False)
        self.assertEqual(lc.match_words([], ["a"])[1], False)

    def test_heard_needs_english_and_probability(self):
        w = ["alpha", "beta", "gamma"]
        t = ["alpha", "beta", "gamma"]
        self.assertTrue(lc.heard_as_english("en", 0.8, w, t)[1])
        self.assertFalse(lc.heard_as_english("en", 0.79, w, t)[1])
        self.assertFalse(lc.heard_as_english("hi", 0.99, w, t)[1])
        self.assertFalse(lc.heard_as_english("en", 0.99, w, ["zzz"])[1])


class Eligibility(unittest.TestCase):
    def test_three_words_and_one_second(self):
        self.assertTrue(lc.is_eligible(["a", "b", "c"], 0, 1000))
        self.assertFalse(lc.is_eligible(["a", "b"], 0, 5000))
        self.assertFalse(lc.is_eligible(["a", "b", "c"], 0, 999))


class Window(unittest.TestCase):
    def test_joins_close_neighbours_up_to_3s_of_clips(self):
        cues = [cue(0, 1000), cue(1500, 2500), cue(2900, 3600), cue(3700, 5000)]
        self.assertEqual(lc.language_window(cues, 1), (0, 2))  # 1.0 + 1.0 + 0.7 s; the 1.3 s one would make 4 s
        self.assertEqual(lc.language_window(cues, 0), (0, 2))

    def test_sum_of_clips_not_span(self):
        # span 0..3300 is over 3 s, but the clips sum to 2.6 s: all three join
        cues = [cue(0, 1000), cue(1900, 2600), cue(2700, 3300)]
        self.assertEqual(lc.language_window(cues, 1), (0, 2))

    def test_never_across_a_gap_over_1s(self):
        cues = [cue(0, 1000), cue(2100, 3000)]
        self.assertEqual(lc.language_window(cues, 0), (0, 0))
        self.assertEqual(lc.language_window(cues, 1), (1, 1))
        self.assertEqual(lc.language_window([cue(0, 1000), cue(2000, 3000)], 0), (0, 1))  # exactly 1 s joins

    def test_long_cue_stays_as_it_is(self):
        self.assertEqual(lc.language_window([cue(0, 5000), cue(5200, 6000)], 0), (0, 0))


class Score(unittest.TestCase):
    def test_score_and_refusal(self):
        self.assertEqual(lc.score_and_refusal(4, 10), (0.4, True))
        self.assertEqual(lc.score_and_refusal(3, 10), (0.3, False))
        self.assertEqual(lc.score_and_refusal(9, 9), (1.0, False))  # fewer than 10 eligible lines: never refused
        self.assertEqual(lc.score_and_refusal(0, 0), (0.0, False))


SRT = "﻿1\r\n00:00:01,500 --> 00:00:03,000\r\n<i>Hello</i>\r\nthere\r\n\r\n2\r\n01:02:03,004 --> 01:02:04.5\r\nBye\r\n"


class Srt(unittest.TestCase):
    def test_parse(self):
        c = lc.parse_srt(SRT)
        self.assertEqual(c[0], {"start_ms": 1500, "end_ms": 3000, "text": "<i>Hello</i>\nthere"})
        self.assertEqual(c[1], {"start_ms": 3723004, "end_ms": 3724500, "text": "Bye"})

    def test_offset_and_order(self):
        c = lc.parse_srt("2\n00:00:05,000 --> 00:00:06,000\nb\n\n1\n00:00:01,000 --> 00:00:02,000\na\n", -500)
        self.assertEqual([x["start_ms"] for x in c], [500, 4500])


class Paths(unittest.TestCase):
    def test_under_accepts_only_absolute_paths_inside_the_root(self):
        self.assertEqual(lc.under("/media/a/b.mkv", "/media/"), "/media/a/b.mkv")
        self.assertIsNone(lc.under("/media/../etc/passwd", "/media/"))
        self.assertIsNone(lc.under("media/a.mkv", "/media/"))
        self.assertIsNone(lc.under("/etc/passwd", "/media/"))
        self.assertIsNone(lc.under("/mediax/a.mkv", "/media/"))

    def test_main_refuses_paths_outside_before_touching_anything(self):
        base = ["--model-dir", "/nonexistent"]
        self.assertEqual(lc.main(["--media", "/etc/passwd", "--srt", "/app/cache/line-check/a.srt"] + base), 2)
        self.assertEqual(lc.main(["--media", "/media/a.mkv", "--srt", "/etc/passwd"] + base), 2)
        self.assertEqual(lc.main(["--media", "/media/a.mkv", "--kcheck-stretches", "/app/cache/line-check/../x"] + base), 2)


class TimeLine(unittest.TestCase):
    def test_parse_times(self):
        self.assertEqual(lc.parse_times("00:00:01,500 --> 00:00:03,000"), (("00", "00", "01", "500"), ("00", "00", "03", "000")))
        self.assertIsNotNone(lc.parse_times("00:00:01.5-->00:00:03.0 X1:10"))
        self.assertIsNone(lc.parse_times("00:00:01,500 -> 00:00:03,000"))
        self.assertIsNone(lc.parse_times("--> 00:00:03,000"))
        self.assertIsNone(lc.parse_times("12 --> 13"))
        self.assertIsNone(lc.parse_times("1" * 50000 + " --> " + "2" * 50000))


class Served(unittest.TestCase):
    def srt(self, a, b):
        return "1\n%s --> %s\nHello there my friend\n" % (a, b)

    def test_cue_clamped_at_zero_becomes_ineligible(self):
        c = lc.parse_srt(self.srt("00:00:01,000", "00:00:02,200"), -2000)
        self.assertEqual((c[0]["start_ms"], c[0]["end_ms"]), (0, 200))
        self.assertFalse(lc.is_eligible(lc.normalise(c[0]["text"]), c[0]["start_ms"], c[0]["end_ms"]))

    def test_cue_over_before_zero_is_dropped(self):
        self.assertEqual(lc.parse_srt(self.srt("00:00:01,000", "00:00:02,000"), -2500), [])
        self.assertEqual(lc.parse_srt(self.srt("00:00:01,000", "00:00:02,000"), -2000), [])  # ends at 0: dropped
        self.assertEqual(lc.shift_cue(500, 500, -500), (0, 1000))  # no duration, ends at 0: shown for 1 s
        self.assertEqual(lc.shift_cue(3000, 3000, 0), (3000, 4000))
        self.assertIsNone(lc.shift_cue(0, 100, -101))


MARIGOLD = [
    (1859108, 1860944, "Where's our new guest?"), (1861361, 1862403, "Which one?"), (1862487, 1863780, "The American"),
    (1864280, 1866366, "I didn't see him at breakfast"), (3666414, 3667957, "My friend..."),
    (3668041, 3670126, "...we can get four for this price anywhere else."),
    (3670209, 3671836, "You're just asking more because it's her..."),
    (3671919, 3674297, "You think because you're with this white woman..."),
    (3674380, 3676299, "...that you've climbed a treetop?"),
    (3676382, 3678676, "You think her white hair is going to fluster me?"), (3678760, 3680970, "Don't talk rubbish!"),
    (3681054, 3682889, "Just because you've caught hold..."), (3682972, 3685349, "...of some old white buffalo..."),
    (3685433, 3687810, "...you think I'm going to give in...?!"), (3702658, 3706079, "Every single word... ...?"),
    (3712460, 3715338, "25,000 Rupees Done."),
]


class Marigold(unittest.TestCase):
    def test_thirteen_of_sixteen_eligible(self):
        flags = [lc.is_eligible(lc.normalise(t), a, b) for a, b, t in MARIGOLD]
        self.assertEqual(len(flags), 16)
        self.assertEqual(sum(flags), 13)
        self.assertEqual([i for i, f in enumerate(flags) if not f], [1, 2, 4])


class StubKit:
    """Records every call; languages and transcripts come from tables keyed by the audio's (start, end)."""

    def __init__(self, langs, transcripts, bad=()):
        self.calls, self.langs, self.transcripts, self.bad = [], langs, transcripts, bad

    def audio(self, s, e):
        self.calls.append(("audio", s, e))
        if (s, e) in self.bad:
            raise RuntimeError("seek failed")
        return [(s, e)]

    def join(self, parts):
        self.calls.append(("join", sum(parts, [])))
        return sum(parts, [])

    def encode(self, a):
        self.calls.append(("encode", a))
        return ("enc", tuple(a))

    def language(self, enc):
        self.calls.append(("language", enc))
        return self.langs[enc[1][0]] if len(enc[1]) == 1 else self.langs["joined"]

    def transcribe(self, enc, lang):
        self.calls.append(("transcribe", enc, lang))
        return self.transcripts[enc[1][0]]


class CheckFile(unittest.TestCase):
    CUES = [cue(0, 1500, "Hello there my friend"), cue(1800, 2400, "No"), cue(10000, 12000, "Nothing to see here")]

    def test_window_encoding_for_language_own_clip_for_transcript(self):
        kit = StubKit({"joined": ("en", 0.95), (10000, 12000): ("en", 0.9)},
                      {(0, 1500): "hello there my friend", (10000, 12000): "nothing to see here"})
        r = lc.check_file(kit, self.CUES, "7")
        first = [x for x in kit.calls if x[0] != "audio"][:4]
        self.assertEqual(first[0], ("encode", [(0, 1500)]))
        self.assertEqual(first[1][0], "join")  # cue 0 joins cue 1 (300 ms gap, 2.1 s of clips)
        self.assertEqual(first[1][1], [(0, 1500), (1800, 2400)])
        self.assertEqual(first[3], ("language", ("enc", ((0, 1500), (1800, 2400)))))
        tr = [x for x in kit.calls if x[0] == "transcribe"][0]
        self.assertEqual(tr, ("transcribe", ("enc", ((0, 1500),)), "en"))
        self.assertEqual((r["id"], r["eligible"], r["heard"], r["errors"]), ("7", 2, 2, 0))
        self.assertEqual(r["lines"][0]["window_ms"], [[0, 1500], [1800, 2400]])
        self.assertEqual(r["lines"][2]["window_ms"], [[10000, 12000]])
        self.assertTrue(r["lines"][0]["heard"])

    def test_ineligible_lines_are_not_scored_or_decoded(self):
        kit = StubKit({"joined": ("en", 0.95), (10000, 12000): ("en", 0.9)},
                      {(0, 1500): "hello there my friend", (10000, 12000): "nothing to see here"})
        r = lc.check_file(kit, self.CUES)
        self.assertFalse(r["lines"][1]["eligible"])
        self.assertIsNone(r["lines"][1]["lang"])
        self.assertEqual([x for x in kit.calls if x[0] == "encode" and x[1] == [(1800, 2400)]], [])

    def test_a_bad_clip_is_recorded_and_the_file_carries_on(self):
        kit = StubKit({"joined": ("en", 0.95), (10000, 12000): ("hi", 0.9)},
                      {(0, 1500): "x", (10000, 12000): "y"}, bad=((0, 1500),))
        r = lc.check_file(kit, self.CUES)
        bad = r["lines"][0]
        self.assertEqual((bad["eligible"], bad["heard"], bad["lang"], bad["error"]), (False, False, None, "seek failed"))
        self.assertEqual((r["eligible"], r["heard"], r["errors"]), (1, 0, 1))
        self.assertEqual(r["lines"][2]["lang"], "hi")

    def test_checked_clip_guard(self):
        full = [0.0] * 24000
        self.assertIs(lc.checked_clip(full, 24000, 0, 1500), full)
        half = full[:12000]
        self.assertIs(lc.checked_clip(half, 24000, 0, 1500), half)  # exactly half is kept
        for short in ([], full[:11999]):
            with self.assertRaisesRegex(RuntimeError, "decoded %d of 24000 samples for 0-1500 ms" % len(short)):
                lc.checked_clip(short, 24000, 0, 1500)

    def test_a_short_clip_becomes_an_error_line(self):
        class Short(StubKit):
            def audio(self, s, e):
                return lc.checked_clip([], 24000, s, e)
        r = lc.check_file(Short({}, {}), [cue(0, 1500, "Hello there my friend")])
        self.assertIn("decoded 0 of 24000", r["lines"][0]["error"])
        self.assertEqual((r["eligible"], r["errors"]), (0, 1))

    def test_every_clip_failing_is_unscored(self):
        kit = StubKit({}, {}, bad=((0, 1500), (10000, 12000)))
        r = lc.check_file(kit, self.CUES)
        self.assertEqual((r["eligible"], r["errors"]), (0, 2))
        self.assertTrue(lc.unscored(r))
        self.assertFalse(lc.unscored({"eligible": 0, "errors": 0}))
        self.assertFalse(lc.unscored({"eligible": 1, "errors": 1}))


if __name__ == "__main__":
    unittest.main()
