"""Line check of one forced subtitle file: does each line's speech sound like English? (forced-line-check-plan.md)

    line_check.py --media <file> --srt <file> --model-dir <small dir> [--id N] [--offset-ms N]
    line_check.py --media <file> --model-dir <small dir> --kcheck-stretches <json>

Writes one JSON line to stdout, diagnostics to stderr. Reads only the files it is given: no network, no writes.
The measure is frozen (the plan's "The measure"): nothing here is tuned. Needs faster-whisper 1.2.1, av and numpy (the
speech-map venv); the heavy imports are lazy so the pure helpers are testable on plain python3 (scripts/test/linecheck/).
"""
import argparse
import json
import os
import re
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
for _p in (HERE, os.path.join(HERE, "..", "speechmap"), "/app/speechmap"):
    if _p not in sys.path:
        sys.path.append(_p)

SR = 16000
MIN_WORDS = 3
MIN_CUE_MS = 1000
LANG_MIN_P = 0.8
WINDOW_GAP_MS = 1000
WINDOW_MAX_MS = 3000
REFUSE_MIN_LINES = 10
REFUSE_SCORE = 0.4

# The 100 most common English words, frozen.
STOP_WORDS = frozenset("""the be to of and a in that have i it for not on with he as you do at this but his by from they
we say her she or an will my one all would there their what so up out if about who get which go me when make can like
time no just him know take people into year your good some could them see other than then now look only come its over
think also back after use two how our work first well way even new want because any these give day most us""".split())

ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
        "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"]
TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]
SCALES = [(10 ** 9, "billion"), (10 ** 6, "million"), (1000, "thousand")]


def number_words(n):
    """25000 -> 'twenty five thousand' (no hyphen, no 'and')."""
    if n < 20:
        return ONES[n]
    if n < 100:
        return TENS[n // 10] + ("" if n % 10 == 0 else " " + ONES[n % 10])
    if n < 1000:
        return ONES[n // 100] + " hundred" + ("" if n % 100 == 0 else " " + number_words(n % 100))
    for size, name in SCALES:
        if n >= size:
            rest = n % size
            return number_words(n // size) + " " + name + ("" if rest == 0 else " " + number_words(rest))
    return str(n)


LABEL = re.compile(r"^\s*[A-Z][A-Z0-9'.\-]*(?:\s+[A-Z][A-Z0-9'.\-]*)?\s*:\s*")


def normalise(text):
    """The cue's words, in order: 'The measure' step 6."""
    text = re.sub(r"\[[^\]]*\]|\([^)]*\)", " ", re.sub(r"<[^>]*>", "", text))
    lines = []
    for line in text.split("\n"):
        line = re.sub(r"^[\s\-\u2010-\u2015]+", "", line)
        line = LABEL.sub("", line)
        lines.append(re.sub(r"^[\s\-\u2010-\u2015]+", "", line))
    t = " ".join(lines).lower().replace("\u2019", "'").replace("\u2018", "'")
    t = t.replace("\u266a", " ").replace("\u266b", " ")
    t = re.sub(r"(?<=\d),(?=\d{3}\b)", "", t)
    t = re.sub(r"\d+", lambda m: " " + number_words(int(m.group())) + " ", t)
    t = re.sub(r"[^a-z0-9' ]", " ", t)
    t = re.sub(r"(?<![a-z])'|'(?![a-z])", " ", t)
    return t.split()


def is_eligible(words, start_ms, end_ms):
    return len(words) >= MIN_WORDS and end_ms - start_ms >= MIN_CUE_MS


def match_words(words, transcript_words):
    """(matched words, whether they match). With 2 or more distinct non-stop-words: at least 2 of them, and at least
    half, are in the transcript. Otherwise: at least half of all the distinct words are."""
    spoken = set(transcript_words)
    distinct = list(dict.fromkeys(words))
    content = [w for w in distinct if w not in STOP_WORDS]
    if len(content) >= 2:
        hit = [w for w in content if w in spoken]
        return hit, len(hit) >= 2 and len(hit) * 2 >= len(content)
    hit = [w for w in distinct if w in spoken]
    return hit, bool(distinct) and len(hit) * 2 >= len(distinct)


def heard_as_english(lang, p, words, transcript_words):
    hit, ok = match_words(words, transcript_words)
    return hit, bool(lang == "en" and p >= LANG_MIN_P and ok)


def language_window(cues, i):
    """(first, last) cue indexes joined for the language: cue i, widened only over the file's neighbouring cues. A
    neighbour joins when it starts no more than 1 s after the last joined cue's end (forward), or ends no more than
    1 s before the first joined cue's start (back), and the summed length of the joined clips stays within 3 s. The
    audio is those cues' own clips end to end, so no audio between cues is ever included."""
    a = b = i
    total = cues[i]["end_ms"] - cues[i]["start_ms"]
    grew = True
    while grew:
        grew = False
        if b + 1 < len(cues):
            n = cues[b + 1]
            d = n["end_ms"] - n["start_ms"]
            if n["start_ms"] - cues[b]["end_ms"] <= WINDOW_GAP_MS and total + d <= WINDOW_MAX_MS:
                b, total, grew = b + 1, total + d, True
        if a > 0:
            p = cues[a - 1]
            d = p["end_ms"] - p["start_ms"]
            if cues[a]["start_ms"] - p["end_ms"] <= WINDOW_GAP_MS and total + d <= WINDOW_MAX_MS:
                a, total, grew = a - 1, total + d, True
    return a, b


def score_and_refusal(heard, eligible):
    score = heard / eligible if eligible else 0.0
    return score, eligible >= REFUSE_MIN_LINES and score >= REFUSE_SCORE


STAMP = re.compile(r"(\d+):(\d\d):(\d\d)[,.](\d{1,3})")


def parse_times(line):
    """((start groups), (end groups)) of a 'a --> b' line, or None. String operations, no backtracking regex: the
    token before and the token after the arrow are each matched whole."""
    left, arrow, right = line.partition("-->")
    if not arrow or not left.split() or not right.split():
        return None
    a, b = STAMP.fullmatch(left.split()[-1]), STAMP.fullmatch(right.split()[0])
    return (a.groups(), b.groups()) if a and b else None


def _ms(h, m, s, f):
    return ((int(h) * 60 + int(m)) * 60 + int(s)) * 1000 + int(f.ljust(3, "0"))


MIN_DISPLAY_MS = 1000


def shift_cue(start, end, offset_ms):
    """VttWriter.shift for one cue: (start, end) as served, or None when it is dropped. A cue over before 0 is dropped
    (end < 0, or end == 0 with a duration), a start before 0 becomes 0, and a cue left with no duration lasts 1 s."""
    e = end + offset_ms
    if e < 0 or (e == 0 and end > start):
        return None
    st = max(0, start + offset_ms)
    return st, (st + MIN_DISPLAY_MS if e <= st else e)


def parse_srt(text, offset_ms=0):
    """[{start_ms, end_ms, text}] as served, sorted by start; text lines joined with a newline. offset_ms is applied as
    the server applies it (shift_cue)."""
    cues = []
    for block in re.split(r"\n\s*\n", text.lstrip("﻿").replace("\r\n", "\n").replace("\r", "\n")):
        lines = block.strip().split("\n")
        for k, ln in enumerate(lines[:2]):
            times = parse_times(ln)
            if times:
                served = shift_cue(_ms(*times[0]), _ms(*times[1]), offset_ms)
                if served:
                    cues.append({"start_ms": served[0], "end_ms": served[1], "text": "\n".join(lines[k + 1:]).strip()})
                break
    return sorted(cues, key=lambda c: c["start_ms"])


class Kit:
    """The decode and the model: one container, one WhisperModel (imports are lazy)."""

    def __init__(self, media, model_dir, cpu_threads=1):
        import av
        import numpy as np
        from faster_whisper import WhisperModel
        from faster_whisper.audio import pad_or_trim
        from speech_map import choose_stream
        self.np, self.av, self.pad = np, av, pad_or_trim
        self.c = av.open(media)
        infos = [{"index": s.index, "language": s.metadata.get("language"), "title": s.metadata.get("title"),
                  "disposition": int(s.disposition) if getattr(s, "disposition", None) is not None else None}
                 for s in self.c.streams.audio]
        if not infos:
            raise RuntimeError("no audio stream in %s" % media)
        self.stream = self.c.streams[choose_stream(infos)["index"]]
        self.model = WhisperModel(model_dir, device="cpu", compute_type="int8", cpu_threads=cpu_threads,
                                  num_workers=1)
        tok = self.model.hf_tokenizer
        self.sot, self.eot = tok.token_to_id("<|startoftranscript|>"), tok.token_to_id("<|endoftext|>")
        self.task, self.nots = tok.token_to_id("<|transcribe|>"), tok.token_to_id("<|notimestamps|>")

    def audio(self, start_ms, end_ms):
        """Mono 16 kHz float32 of [start, end): seeks to the window and decodes only it, never the whole film."""
        np, s = self.np, self.stream
        self.c.seek(int(max(0, start_ms) * 1000), backward=True, any_frame=False)  # AV_TIME_BASE us: the video cues index
        rs = self.av.AudioResampler(format="s16", layout="mono", rate=SR)
        buf, t0 = bytearray(), None
        for f in self.c.decode(s):
            t = float(f.pts * s.time_base) if f.pts is not None else None
            if t is not None and t * 1000 >= end_ms:
                break
            if t0 is None:
                t0 = t if t is not None else start_ms / 1000
            for r in rs.resample(f) or []:
                buf.extend(r.to_ndarray().tobytes())
        pcm = np.frombuffer(bytes(buf), dtype=np.int16).astype(np.float32) / 32768.0
        skip = int(max(0.0, start_ms / 1000 - (t0 or 0.0)) * SR)
        want = (end_ms - start_ms) * SR // 1000
        return checked_clip(pcm[skip:skip + want], want, start_ms, end_ms)

    def encode(self, a):
        feats = self.model.feature_extractor(a)
        return self.model.encode(self.pad(feats[:, :3000], 3000))

    def language(self, enc):
        t, p = self.model.model.detect_language(enc)[0][0]
        return t[2:-2], float(p)

    def transcribe(self, enc, lang):
        tok = self.model.hf_tokenizer
        prompt = [self.sot, tok.token_to_id("<|%s|>" % lang), self.task, self.nots]
        r = self.model.model.generate(enc, [prompt], beam_size=5, max_length=448, suppress_blank=True)
        return tok.decode([t for t in r[0].sequences_ids[0] if t < self.eot]).strip()

    def join(self, parts):
        return self.np.concatenate(parts)


def checked_clip(clip, want, start_ms, end_ms):
    """The decoded clip, or an error when it is empty or shorter than half of the `want` samples requested."""
    if len(clip) == 0 or len(clip) < want // 2:
        raise RuntimeError("decoded %d of %d samples for %d-%d ms" % (len(clip), want, start_ms, end_ms))
    return clip


def clip(kit, own, joined):
    """(lang, p, transcript) of a cue: the language from the joined cues' clips, the transcript from its own clip.
    own: (start_ms, end_ms); joined: [(start_ms, end_ms)] including the cue itself."""
    enc = kit.encode(kit.audio(*own))
    wenc = enc if joined == [own] else kit.encode(kit.join([kit.audio(s, e) for s, e in joined]))
    lang, p = kit.language(wenc)
    return lang, p, kit.transcribe(enc, lang)


def check_file(kit, cues, file_id=None):
    t_wall, t_cpu = time.time(), time.process_time()
    out = []
    for i, c in enumerate(cues):
        words = normalise(c["text"])
        row = {"start_ms": c["start_ms"], "end_ms": c["end_ms"], "text": c["text"], "words": words,
               "eligible": is_eligible(words, c["start_ms"], c["end_ms"]), "lang": None, "lang_p": None,
               "window_ms": None, "transcript": None, "matched": [], "heard": False}
        if row["eligible"]:
            try:
                a, b = language_window(cues, i)
                joined = [(x["start_ms"], x["end_ms"]) for x in cues[a:b + 1]]
                lang, p, tr = clip(kit, (c["start_ms"], c["end_ms"]), joined)
                hit, heard = heard_as_english(lang, p, words, normalise(tr))
                row.update(lang=lang, lang_p=p, window_ms=[list(j) for j in joined], transcript=tr, matched=hit,
                           heard=heard)
                print("%d/%d %s %.2f heard=%s" % (i + 1, len(cues), lang, p, heard), file=sys.stderr)
            except Exception as e:
                row.update(eligible=False, error=str(e) or repr(e))
                print("%d/%d error: %r" % (i + 1, len(cues), e), file=sys.stderr)
        out.append(row)
    eligible = sum(r["eligible"] for r in out)
    heard = sum(r["heard"] for r in out)
    score, refused = score_and_refusal(heard, eligible)
    return {"id": file_id, "eligible": eligible, "heard": heard, "score": score, "refused": refused,
            "errors": sum("error" in r for r in out), "cpu_seconds": time.process_time() - t_cpu,
            "wall_seconds": time.time() - t_wall, "lines": out}


def unscored(result):
    return result.get("errors", 0) > 0 and result.get("eligible", 0) == 0


def kcheck_stretches(kit, stretches):
    res = []
    for s in stretches:
        lang, p = kit.language(kit.encode(kit.audio(s["start_ms"], s["end_ms"])))
        res.append({"start_ms": s["start_ms"], "end_ms": s["end_ms"], "lang": lang, "p": p})
    return res


MEDIA_ROOT = "/media/"
WORK_ROOT = "/app/cache/line-check/"


def under(path, root):
    """The real path of `path` when it is absolute and inside `root`, else None."""
    if not os.path.isabs(path):
        return None
    real = os.path.realpath(path)
    return real if real.startswith(root) else None


def main(argv=None, media_root=MEDIA_ROOT, work_root=WORK_ROOT):
    ap = argparse.ArgumentParser(description="Line check of one forced subtitle file: one JSON line on stdout.")
    ap.add_argument("--media", required=True)
    ap.add_argument("--model-dir", required=True)
    ap.add_argument("--srt", help="SRT text, times as served")
    ap.add_argument("--id")
    ap.add_argument("--offset-ms", type=int, default=0, help="added to every SRT time (the driver passes the row's)")
    ap.add_argument("--kcheck-stretches", help="JSON file: [{start_ms, end_ms}]; prints each one's language")
    a = ap.parse_args(argv)
    if not a.kcheck_stretches and not a.srt:
        ap.error("--srt is required without --kcheck-stretches")
    media = under(a.media, media_root)
    side = under(a.kcheck_stretches or a.srt, work_root)
    if not media or not side:
        print("line check refused: the media must be under %s and the SRT or stretches file under %s"
              % (media_root, work_root), file=sys.stderr)
        return 2
    try:
        kit = Kit(media, a.model_dir)
        if a.kcheck_stretches:
            with open(side, encoding="utf-8") as f:
                result = {"stretches": kcheck_stretches(kit, json.load(f))}
        else:
            with open(side, encoding="utf-8-sig") as f:
                result = check_file(kit, parse_srt(f.read(), a.offset_ms), a.id)
    except Exception as e:
        print("line check failed: %r" % (e,), file=sys.stderr)
        return 1
    if unscored(result):  # every eligible clip failed: not a result, so the driver records nothing
        json.dump(result, sys.stderr, ensure_ascii=False)
        sys.stderr.write("\nline check failed: every eligible line errored\n")
        return 1
    json.dump(result, sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
