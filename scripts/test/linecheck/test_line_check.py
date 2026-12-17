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

    def test_speaker_label(self):
        self.assertEqual(lc.normalise("GUS-GUS: Hello, friends"), ["hello", "friends"])
        self.assertEqual(lc.normalise("MR SMITH: Sit down"), ["sit", "down"])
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


class StopWords(unittest.TestCase):
    def test_frozen_list_of_100(self):
        self.assertEqual(len(lc.STOP_WORDS), 100)
        self.assertIn("the", lc.STOP_WORDS)
        self.assertNotIn("rubbish", lc.STOP_WORDS)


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
    def test_widens_over_close_neighbours_up_to_3s(self):
        cues = [cue(0, 1000), cue(1500, 2500), cue(2900, 3600), cue(3700, 5000)]
        self.assertEqual(lc.language_window(cues, 1), (1500, 3600))  # forward first; back to 0 would make 3.6 s
        self.assertEqual(lc.language_window(cues, 0), (0, 2500))  # cue 2 would make 3.6 s

    def test_never_across_a_gap_over_1s(self):
        cues = [cue(0, 1000), cue(2100, 3000)]
        self.assertEqual(lc.language_window(cues, 0), (0, 1000))
        self.assertEqual(lc.language_window(cues, 1), (2100, 3000))

    def test_long_cue_stays_as_it_is(self):
        self.assertEqual(lc.language_window([cue(0, 5000), cue(5200, 6000)], 0), (0, 5000))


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


if __name__ == "__main__":
    unittest.main()
