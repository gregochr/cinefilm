"""The forced-check proof kit, K1a-1 (docs/engineering/forced-baseline-plan.md, "The checker" and "Proof"): the whole-film
scan, the flags, B's clip pass and the K-checks' B parts. Run on workhorse by run-mac.sh, in the venv of
bench-mac-requirements.lock (faster-whisper 1.2.1, large-v3, int8, CPU, 2 threads).

    forced_check.py resolve --export D --film-id N --media-root R      the local path of a film, or why it cannot be used
    forced_check.py scan --export D (--film-id N | --sidecar S) --media-root R --model-dir M --lid-model F --out-dir O
                         [--stretches FILE] [--cue-lines] [--no-clips] [--pause-file F]       writes O/film-<id>.json
    forced_check.py report --export D --out-dir O [--require-gates]    cost lines and the K-check gates
    forced_check.py confirm --part b|a|merge --export D (--film-id N | --sidecar S) --out-dir O [...]    K1a-2, below

The confirm step (K1a-2) never rescans: it reads O/film-<id>.json and, for every flagged segment (untranscribed ones included)
and the K-check stretches and lines, decodes the clip once and runs A (VoxLingua107 ECAPA on PyTorch: the whole clip's language)
and B, language only (Whisper large-v3's encoder pass and its one language-detection step; the full transcript only for the
K-check lines, which K1b's transcript match needs). A and B are separate processes in separate venvs (numpy differs), each
writing its part to O/confirm-<id>/: `--part b` (the Whisper venv) decodes the clips and runs B, `--part a` (A's venv) runs A on
the decoded clips, `--part merge` writes O/film-<id>.confirm.json and prints the cost lines and the would-skip projection.
A clip under MIN_CLIP_MS runs neither model: it is recorded `too_short`, is no failure and is left out of the projection.

Reads the export and the film; writes only its JSON. No network. The heavy imports are lazy, so everything but Engine
runs on plain python3 (scripts/test/forcedcheck/test_forced_check.py).

Per-window language. faster-whisper 1.2.1's BatchedInferencePipeline (the VAD-packed mode) with multilingual=True detects
the language of every packed 30 s window, but only to pick that window's decoding language: Segment has no language
field, and TranscriptionInfo holds one language for the whole call. So Engine wraps the ctranslate2 model in a
LangRecorder that keeps each detect_language result the pipeline itself asks for (no extra encoder pass), and
window_spans() rebuilds the pipeline's windows from the VAD clips it reports, to match the Nth result to the Nth window.
If the counts differ the run stops. T, the text language ID, is fastText's lid.176.ftz through fasttext-predict.
"""
import argparse
import json
import math
import os
import shutil
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
for _p in (HERE, os.path.join(HERE, "..", "linecheck"), os.path.join(HERE, "..", "speechmap")):
    if _p not in sys.path:
        sys.path.append(_p)

import bench  # noqa: E402  (Phase, Pauser, peak_rss_kb)
import line_check as lc  # noqa: E402  (K0's normaliser, eligibility, SRT parser, and its Kit decode and Whisper helpers)

SR = 16000
CHUNK_MS = 600000
WINDOW_S = 30
BATCH_SIZE = 4  # packed windows per forward pass: about a minute of wall time at 2 threads, the unit of the ffmpeg wait
THREADS = 2
LOGPROB_BAR = -0.5  # widest guess, for a window's and for a segment's own value; tuned offline from the raw values
EN_BAR = 0.8  # K0's B bar, for the K-check gates
# VAD speech that no segment covers is flagged "untranscribed". faster-whisper pads every VAD clip by speech_pad_ms on each side
# (400 by default; the pipeline's own value is used when it reports one), and a segment with word times runs from its first to
# its last word. So each clip is shrunk by its pad and each segment widened by the segment pad before the subtraction; then
# pieces closer than the merge gap join, pieces under the minimum (K0's eligible-line minimum) are dropped, and pieces over the
# maximum are split equally (a clip pass hears the first 30 s of a clip).
VAD_PAD_MS, UNTRANSCRIBED_SEGMENT_PAD_MS = 400, 250
UNTRANSCRIBED_MERGE_MS, UNTRANSCRIBED_MIN_MS, UNTRANSCRIBED_MAX_MS = 300, 1000, 10000
MODEL = {"name": "large-v3", "repo": "Systran/faster-whisper-large-v3", "revision": "edaa852ec7e145841d8ffdb056a99866b5f0a478"}
TEXT_MODEL = {"name": "lid.176.ftz", "sha256": "8f3472cfe8738a7b6099e8e999c3cbfae0dcd15696aac7d7738a8039db603e83"}
A_MODEL = {"name": "voxlingua107-ecapa", "repo": "speechbrain/lang-id-voxlingua107-ecapa", "revision": "0253049ae131d6a4be1c4f0d8b0ff483a0f8c8e9"}
CONFIRM_CLIP_MS = WINDOW_S * 1000  # both A and B hear the first 30 s of a clip, as the scan's clip pass did
MIN_CLIP_MS = 100  # a shorter clip holds no speech (A's network cannot take 2 to 8 ms): neither model runs on it
SKIP_BARS = (0.9, 0.95, 0.99)  # the would-skip projection: A's p(en) at or over each
TOP_N = 5  # B keeps its top languages
CONFIRM_SETTINGS = {"clip_ms": CONFIRM_CLIP_MS, "skip_bars": list(SKIP_BARS), "b_top": TOP_N, "en_bar": EN_BAR, "threads": THREADS,
                    "b": "language detection on the clip's encoder pass; transcript on K-check lines only", "a": "whole clip, one forward pass"}
SERVER_PREFIX = "/media/"
SHREK_SIDECAR, MARIGOLD_SIDECAR = 144, 199
SETTINGS = {"chunk_ms": CHUNK_MS, "window_s": WINDOW_S, "batch_size": BATCH_SIZE, "threads": THREADS, "compute_type": "int8",
            "logprob_bar": LOGPROB_BAR, "segment_logprob": "mean of ln(word probability)", "en_bar": EN_BAR, "vad": "faster-whisper defaults (max speech 30 s, min silence 160 ms)",
            "vad_pad_ms_default": VAD_PAD_MS, "untranscribed_segment_pad_ms": UNTRANSCRIBED_SEGMENT_PAD_MS,
            "untranscribed_merge_ms": UNTRANSCRIBED_MERGE_MS, "untranscribed_min_ms": UNTRANSCRIBED_MIN_MS, "untranscribed_max_ms": UNTRANSCRIBED_MAX_MS}


class KitError(Exception):
    """A refusal with a message for the owner."""


def read_jsonl(path):
    with open(path, encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def pick(rows, key, value, what):
    for r in rows:
        if r.get(key) == value:
            return r
    raise KitError("%s %s is not in the export" % (what, value))


def map_media_path(server_path, media_root):
    """The server's /media/<path> under media_root (the server's prefix replaced). A path that climbs out is refused."""
    if not server_path.startswith(SERVER_PREFIX):
        raise KitError("the server path %r does not start with %s" % (server_path, SERVER_PREFIX))
    parts = [p for p in server_path[len(SERVER_PREFIX):].split("/") if p not in ("", ".")]
    if not parts or ".." in parts:
        raise KitError("the server path %r is not a file path" % server_path)
    return os.path.join(media_root, *parts)


def resolve_film(row, media_root, isfile=os.path.isfile, getsize=os.path.getsize):
    """The film's local path: it must exist with the exported size. Never another file."""
    local = map_media_path(row["server_path"], media_root)
    if not isfile(local):
        raise KitError("film %s: %s is not a file here (the server's %s under %s); not guessing another file"
                       % (row["media_file_id"], local, row["server_path"], media_root))
    size = getsize(local)
    if row.get("size_bytes") is None or size != row["size_bytes"]:
        raise KitError("film %s: %s is %d bytes, the server has %s; that is not the same file, so it is not used"
                       % (row["media_file_id"], local, size, row.get("size_bytes")))
    return local


def text_language(predict, text):
    """T: {lang, p, p_en} for the text, or None when it has no words. predict(text) is fastText's
    (labels, probs) for the top 5 languages; p_en is 0 when English is not among them."""
    t = " ".join(text.split())
    if not any(c.isalnum() for c in t):
        return None
    labels, probs = predict(t)
    if not labels:
        return None
    langs = [str(x).replace("__label__", "") for x in labels]
    ps = [float(x) for x in probs]
    return {"lang": langs[0], "p": ps[0], "p_en": ps[langs.index("en")] if "en" in langs else 0.0}


def language_summary(rows):
    """(top language, its p, p(en)) of ctranslate2's detect_language rows [("<|en|>", p), ...], best first."""
    return rows[0][0][2:-2], float(rows[0][1]), next((float(p) for t, p in rows if t == "<|en|>"), 0.0)


def mean_word_logprob(probs):
    """A segment's own average log-probability: the mean of ln(p) over its words' probabilities (None without words).
    faster-whisper's avg_logprob and no_speech_prob belong to the whole packed window, copied onto every segment."""
    return sum(math.log(max(p, 1e-6)) for p in probs) / len(probs) if probs else None


def flag_reasons(seg):
    """Why a segment is flagged, at the widest setting: its window's language is not English, its window's average
    log-probability is under the bar, T calls its text not English, its own average log-probability (from its words) is
    under the bar, or it has no words. [] means not flagged. Speech that no segment covers is flagged on its own."""
    if seg.get("untranscribed"):
        return ["untranscribed"]
    out = []
    if seg["window_lang"] != "en":
        out.append("window_language")
    if seg["window_avg_logprob"] is not None and seg["window_avg_logprob"] < LOGPROB_BAR:
        out.append("window_logprob")
    if seg["text_lang"] is not None and seg["text_lang"] != "en":
        out.append("text_language")
    if seg["avg_logprob"] is not None and seg["avg_logprob"] < LOGPROB_BAR:
        out.append("low_logprob")
    if not any(c.isalnum() for c in seg["text"]):
        out.append("empty")
    return out


def window_spans(clips, max_len):
    """The (start, end) of each packed window, from the VAD clips (start, end) in samples: clips join a window in order
    while its summed length stays within max_len (faster-whisper's collect_chunks rule)."""
    spans, cur, total = [], None, 0
    for s, e in clips:
        if cur is not None and total + (e - s) > max_len:
            spans.append(tuple(cur))
            cur, total = None, 0
        cur = [s, e] if cur is None else [cur[0], e]
        total += e - s
    if cur is not None:
        spans.append(tuple(cur))
    return spans


def window_index(spans, t):
    """The window whose half-open span [start, end) holds t (so a window owns its start), else the nearest one."""
    for i, (s, e) in enumerate(spans):
        if s <= t < e:
            return i
    return min(range(len(spans)), key=lambda i: min(abs(t - spans[i][0]), abs(t - spans[i][1])))


def shrink(intervals, pad_ms, lo=None, hi=None):
    """The intervals with the pad actually applied taken off each side; one left with no length is gone. The VAD pads a clip
    by pad_ms only where there is room: a side touching its neighbour (silence under twice the pad is split between the two)
    or at the audio's start (lo) or end (hi) is clamped, so nothing is taken off it."""
    ordered, out = sorted(intervals), []
    for i, (s, e) in enumerate(ordered):
        touch_left = (lo is not None and s <= lo) or (i > 0 and s - ordered[i - 1][1] <= 1)
        touch_right = (hi is not None and e >= hi) or (i + 1 < len(ordered) and ordered[i + 1][0] - e <= 1)
        s2, e2 = s + (0 if touch_left else pad_ms), e - (0 if touch_right else pad_ms)
        if e2 > s2:
            out.append((s2, e2))
    return out


def uncovered_pieces(speech, covered, merge_ms=UNTRANSCRIBED_MERGE_MS, min_ms=UNTRANSCRIBED_MIN_MS, max_ms=UNTRANSCRIBED_MAX_MS, cover_pad_ms=0):
    """The (start, end) pieces of the speech intervals that no covered interval (a segment, widened by cover_pad_ms each
    side) overlaps, in ms: gaps closer than merge_ms join (across intervals too), pieces under min_ms are dropped, pieces
    over max_ms split into equal parts."""
    gaps = []
    covered = [(cs - cover_pad_ms, ce + cover_pad_ms) for cs, ce in covered]
    for s, e in sorted(speech):
        pos = s
        for cs, ce in sorted(covered):
            if ce <= pos or cs >= e:
                continue
            if cs > pos:
                gaps.append([pos, cs])
            pos = max(pos, ce)
        if pos < e:
            gaps.append([pos, e])
    merged = []
    for g in sorted(gaps):
        if merged and g[0] - merged[-1][1] < merge_ms:
            merged[-1][1] = max(merged[-1][1], g[1])
        else:
            merged.append(g)
    out = []
    for s, e in merged:
        if e - s < min_ms:
            continue
        n = -(-(e - s) // max_ms)
        out.extend((s + (e - s) * i // n, s + (e - s) * (i + 1) // n) for i in range(n))
    return out


def overlaps(a0, a1, b0, b1):
    return a0 < b1 and b0 < a1


def count_overlapped(cues, segments):
    """How many cues have a segment overlapping their time."""
    return sum(1 for c in cues if any(overlaps(c["start_ms"], c["end_ms"], s["start_ms"], s["end_ms"]) for s in segments))


def eligible_cues(srt_text, offset_ms):
    """K0's eligible cues of a sidecar's served cues (the offset applied as the server applies it)."""
    return [c for c in lc.parse_srt(srt_text, offset_ms) if lc.is_eligible(lc.normalise(c["text"]), c["start_ms"], c["end_ms"])]


def need_of(total, num, den):
    """ceil(total * num / den)."""
    return -(-total * num // den)


def foreign(p_en, bar=EN_BAR):
    return p_en is not None and round(1 - p_en, 9) >= bar


def gate_a(stretches):
    n, ok = len(stretches), sum(1 for s in stretches if s.get("p_en") is not None and s["p_en"] >= EN_BAR)
    return n == 10 and ok >= 9, "K-check (a): %d of %d Shrek stretches are English by B at p >= 0.8 (need 9 of 10): " % (ok, n)


def gate_b(lines):
    n, nf = len(lines), sum(1 for x in lines if foreign(x.get("p_en")))
    return n > 0 and nf * 5 >= n * 4, "K-check (b): %d of %d eligible Marigold lines are foreign by B (1 - p(en) >= 0.8) = %.0f%% (need 80%%): " % (
        nf, n, 100.0 * nf / n if n else 0.0)


def gate_c(lines, segments):
    n = len(lines)
    need = need_of(n, 10, 13)
    hit = count_overlapped(lines, [s for s in segments if s["flags"]])
    note = "" if n == 13 else "; the plan expects 13 eligible, there are %d" % n
    return n > 0 and hit >= need, "K-check (c): %d of %d eligible Marigold cue times overlap a flagged scan segment (need %d, 10/13 rounded up%s): " % (
        hit, n, need, note)


GATE_NAMES = ("K-check (a)", "K-check (b)", "K-check (c)")


def unavailable(name, film, payload):
    """(verdict, line) when the gate cannot run on this film's result, else "run": an incomplete scan fails it; a result
    without the K-check payload (for example from a plain `scan --film-id`) is not a gate result at all."""
    if film.get("incomplete"):
        return False, "%s: the scan is INCOMPLETE (%d chunk(s) failed): FAIL" % (name, len(film.get("scan_errors") or []))
    if payload not in (film.get("kcheck") or {}):
        return None, "%s: K-check data unavailable, rerun kcheck" % name
    return "run"


def gates(shrek, marigold):
    """[(verdict, line)] of the three K-checks from the two films' result JSON. The verdict is True (PASS), False (FAIL) or
    None (the gate was not run: its K-check data is missing)."""
    out = []
    for name, film, payload, run in ((GATE_NAMES[0], shrek, "stretches", lambda: gate_a(shrek["kcheck"]["stretches"])),
                                     (GATE_NAMES[1], marigold, "lines", lambda: gate_b(marigold["kcheck"]["lines"])),
                                     (GATE_NAMES[2], marigold, "lines", lambda: gate_c(marigold["kcheck"]["lines"], marigold["segments"]))):
        skip = unavailable(name, film, payload)
        if skip != "run":
            out.append(skip)
            continue
        ok, text = run()
        out.append((ok, text + ("PASS" if ok else "FAIL")))
    return out


def costs(meter, n_windows, n_passes, rss_kb):
    scan, clips = meter.scan.as_dict(), meter.clips.as_dict()
    return {"decode": meter.decode.as_dict(), "scan": scan, "clips": clips, "scan_windows": n_windows, "clip_passes": n_passes,
            "scan_wall_per_window": scan["wall_seconds"] / n_windows if n_windows else None,
            "clip_wall_per_pass": clips["wall_seconds"] / n_passes if n_passes else None,
            "peak_rss_kb": rss_kb, "paused_seconds": meter.pauser.paused}


def versions(names, get=None):
    from importlib import metadata
    out = {"python": sys.version.split()[0]}
    for n in names:
        try:
            out[n] = (get or metadata.version)(n)
        except Exception:  # not installed: the entry says so
            out[n] = None
    return out


def cost_line(r):
    c, segs = r["costs"], r["segments"]
    status = "INCOMPLETE (%d scan chunk(s) failed): " % len(r.get("scan_errors") or []) if r.get("incomplete") else ""
    clips = "clip pass not run (confirm does it)" if r.get("clip_pass_skipped") else "clips %.0f s wall, %d passes, %.1f s per pass" % (
        c["clips"]["wall_seconds"], c["clip_passes"], c["clip_wall_per_pass"] or 0)
    return ("film %s: %sscan %.0f s wall (%.0f s cpu), %d windows, %.1f s per window; %s; "
            "decode %.0f s; peak RSS %d MB; %d of %d segments flagged" % (
                r["film"]["media_file_id"], status, c["scan"]["wall_seconds"], c["scan"]["cpu_seconds"], c["scan_windows"], c["scan_wall_per_window"] or 0,
                clips, c["decode"]["wall_seconds"],
                c["peak_rss_kb"] // 1024, sum(1 for s in segs if s["flags"]), len(segs)))


def safe_clip(engine, start_ms, end_ms):
    """B's clip pass, its failure recorded instead of stopping a film."""
    row = {"start_ms": start_ms, "end_ms": end_ms}
    try:
        row.update(engine.clip_pass(start_ms, end_ms))
    except Exception as e:
        row["error"] = str(e) or repr(e)
    return row


def run_film(engine, predict, row, meter, stretches=None, cues=None, log=lambda m: None, clip_flagged=True):
    """Scan the film in 10-minute chunks, flag, then B's clip pass on every flagged segment, on the K-check stretches and
    on the K-check cues' own clips. Without clip_flagged the flagged segments get no clip pass (the confirm step does one of its
    own) and the result says so. The engine is Engine or a stand-in with scan_chunk, clip_pass, duration_ms."""
    dur = row.get("duration_ms") or engine.duration_ms()
    windows, segments, errors, speech = [], [], [], []
    for start in range(0, dur, CHUNK_MS):
        end = min(start + CHUNK_MS, dur)
        if end - start < 1000:
            continue
        try:
            ws, ss, sp = engine.scan_chunk(start, end)
        except Exception as e:
            errors.append({"start_ms": start, "end_ms": end, "error": str(e) or repr(e)})
            log("scan of %d-%d ms failed: %s" % (start, end, e))
            continue
        for s in ss:
            w = ws[s["window"]]
            t = text_language(predict, s["text"])
            seg = dict(s, window=len(windows) + s["window"], window_lang=w["lang"], window_p=w["p"], window_p_en=w["p_en"],
                       window_avg_logprob=w["window_avg_logprob"], window_no_speech_prob=w["window_no_speech_prob"],
                       text_lang=t and t["lang"], text_lang_p=t and t["p"], text_p_en=t and t["p_en"])
            seg["flags"] = flag_reasons(seg)
            segments.append(seg)
        windows.extend(ws)
        speech.extend(sp)
        log("scanned to %d s: %d windows, %d segments, %d ends clamped" % (
            end // 1000, len(windows), len(segments), sum(1 for x in segments if x["clamped_end_ms"] is not None)))
    clips = [dict(safe_clip(engine, s["start_ms"], s["end_ms"]), segment=i) for i, s in enumerate(segments) if clip_flagged and s["flags"]]
    kc = {}
    if stretches is not None:
        kc["stretches"] = [safe_clip(engine, x["start_ms"], x["end_ms"]) for x in stretches]
    if cues is not None:
        kc["lines"] = [dict(safe_clip(engine, c["start_ms"], c["end_ms"]), text=c["text"]) for c in cues]
    n_passes = len(clips) + len(kc.get("stretches", [])) + len(kc.get("lines", []))
    import resource
    rss = bench.peak_rss_kb(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
    skipped = {} if clip_flagged else {"clip_pass_skipped": True}
    return {**skipped, "schema": 1, "film": {k: row.get(k) for k in ("media_file_id", "edition_id", "server_path", "size_bytes", "duration_ms", "files_in_edition")},
            "stream": engine.stream_info(), "model": MODEL, "text_model": TEXT_MODEL, "settings": SETTINGS,
            "versions": versions(["faster-whisper", "ctranslate2", "av", "numpy", "fasttext-predict", "onnxruntime"]),
            "windows": windows, "segments": segments, "speech": speech, "clips": clips,
            "untranscribed_segments": sum(1 for x in segments if x.get("untranscribed")),
            "clamped_segments": sum(1 for x in segments if x["clamped_end_ms"] is not None), "kcheck": kc, "scan_errors": errors, "incomplete": bool(errors),
            "costs": costs(meter, len(windows), n_passes, rss)}


class Meter:
    """The phases' cpu and wall seconds, and the ffmpeg pause (kept out of the phases)."""

    def __init__(self, pauser):
        self.pauser, self.decode, self.scan, self.clips = pauser, bench.Phase(), bench.Phase(), bench.Phase()
        self.transcribe = bench.Phase()  # the confirm step's transcripts, kept out of its language pass's figure


class LangRecorder:
    """Stands in for the ctranslate2 Whisper model and keeps each detect_language result while active (see the top)."""

    def __init__(self, inner):
        self._inner, self.active, self.rows, self.gens = inner, False, [], []

    def __getattr__(self, name):
        return getattr(self._inner, name)

    def generate(self, *args, **kwargs):
        """Also keeps each window's no_speech_prob, average log-probability (faster-whisper's formula) and token count."""
        results = self._inner.generate(*args, **kwargs)
        if self.active:
            try:  # never into the pipeline: a call that cannot be read adds nothing, so the count check leaves "generated" None
                got = []
                for r in results:
                    n = len(r.sequences_ids[0])
                    got.append({"no_speech_prob": r.no_speech_prob, "avg_logprob": r.scores[0] * n / (n + 1) if r.scores else None, "tokens": n})
                self.gens.extend(got)
            except Exception:
                pass
        return results

    def detect_language(self, *args, **kwargs):
        rows = self._inner.detect_language(*args, **kwargs)
        if self.active:
            self.rows.extend(rows)
        return rows


class Engine(lc.Kit):
    """K0's decode and Whisper helpers (seek, decode, encode, transcribe) plus the VAD-packed scan."""

    def __init__(self, media, model_dir, meter, threads=THREADS):
        super().__init__(media, model_dir, cpu_threads=threads)
        from faster_whisper import BatchedInferencePipeline
        self.meter = meter
        self.rec = LangRecorder(self.model.model)
        self.model.model = self.rec
        self.pipe = BatchedInferencePipeline(self.model)

    def duration_ms(self):
        return int(self.c.duration / 1000)

    def stream_info(self):
        s = self.stream
        return {"index": s.index, "language": s.metadata.get("language"), "title": s.metadata.get("title")}

    def scan_chunk(self, start_ms, end_ms):
        """(windows, segments) of [start, end): times absolute in ms; each segment's "window" is local to the call.
        language="en" only stops the call's own whole-chunk detection; multilingual=True replaces the language token of
        every window with that window's own detection."""
        m = self.meter
        m.pauser.wait()
        with m.decode:
            audio = self.audio(start_ms, end_ms)
        self.rec.rows, self.rec.gens, self.rec.active = [], [], True
        raw = []
        try:
            with m.scan:
                segs, info = self.pipe.transcribe(audio, language="en", multilingual=True, vad_filter=True, word_timestamps=True,
                                                  without_timestamps=False, batch_size=BATCH_SIZE)
            it = iter(segs)
            while True:
                m.pauser.wait()
                with m.scan:
                    s = next(it, None)
                if s is None:
                    break
                raw.append(s)
        finally:
            self.rec.active = False
        clips = [(c["start"], c["end"]) for c in info.transcription_options.clip_timestamps]
        spans = window_spans(clips, WINDOW_S * SR)
        if len(spans) != len(self.rec.rows):
            raise RuntimeError("%d packed windows but %d language detections: the pipeline's windows are not the ones rebuilt"
                               % (len(spans), len(self.rec.rows)))
        spans = [(a * 1000 // SR, b * 1000 // SR) for a, b in spans]
        windows = [dict(zip(("lang", "p", "p_en"), language_summary(r)), start_ms=start_ms + a, end_ms=start_ms + b,
                        window_avg_logprob=None, window_no_speech_prob=None, n_segments=0, generated=None)
                   for r, (a, b) in zip(self.rec.rows, spans)]
        # What the model itself returned per window (generate's no_speech_prob, average log-probability, token count), kept
        # even for a window that yielded no segment: faster-whisper's Segment carries these only when there is a segment.
        if len(self.rec.gens) == len(windows):
            for w, g in zip(windows, self.rec.gens):
                w["generated"] = g
        segments = []
        for s in raw:
            a, b = round(s.start * 1000), round(s.end * 1000)
            # By its start: a word can run past its window's packed end, and restore_speech_timestamps then maps its end
            # into the next window's first clip, minutes later. The end is clamped to the window's span; the raw end is kept.
            i = window_index(spans, a)
            end = max(a, min(b, spans[i][1]))
            # faster-whisper copies the window's avg_logprob and no_speech_prob onto every segment of it.
            windows[i]["window_avg_logprob"], windows[i]["window_no_speech_prob"] = s.avg_logprob, s.no_speech_prob
            windows[i]["n_segments"] += 1
            segments.append({"start_ms": start_ms + a, "end_ms": start_ms + end, "clamped_end_ms": start_ms + b if end != b else None,
                             "text": s.text.strip(), "avg_logprob": mean_word_logprob([w.probability for w in (s.words or [])]),
                             "window": i,
                             "words": [[w.word, start_ms + round(w.start * 1000), start_ms + round(w.end * 1000), round(w.probability, 3)]
                                       for w in (s.words or [])]})
        speech = [(start_ms + a * 1000 // SR, start_ms + b * 1000 // SR) for a, b in clips]
        vad = getattr(info, "vad_options", None)
        pad = getattr(vad, "speech_pad_ms", VAD_PAD_MS)
        for a, b in uncovered_pieces(shrink(speech, pad, start_ms, end_ms), [(x["start_ms"], x["end_ms"]) for x in segments],
                                     cover_pad_ms=UNTRANSCRIBED_SEGMENT_PAD_MS):
            segments.append({"start_ms": a, "end_ms": b, "clamped_end_ms": None, "text": "", "avg_logprob": None,
                             "window": window_index(spans, a - start_ms), "words": [], "untranscribed": True})
        return windows, segments, speech

    def clip_pass(self, start_ms, end_ms):
        """B on one clip (its first 30 s): language, probability, p(en) and the transcript."""
        m = self.meter
        m.pauser.wait()
        with m.clips:
            enc = self.encode(self.audio(start_ms, min(end_ms, start_ms + WINDOW_S * 1000)))
            lang, p, p_en = language_summary(self.model.model.detect_language(enc)[0])
            return {"lang": lang, "p": p, "p_en": p_en, "transcript": self.transcribe(enc, lang)}


def load_text_predict(path):
    import fasttext
    model = fasttext.load_model(path)
    return lambda text: model.predict(text, k=5)


def numbered(film):
    """The film's row. Its media_file_id names the result and work files, so only a number may be used."""
    if type(film["media_file_id"]) is not int:
        raise KitError("the export has a media_file_id that is not a number")
    return film


def film_of(a):
    films = read_jsonl(os.path.join(a.export, "films.jsonl"))
    if a.sidecar is not None:
        side = pick(read_jsonl(os.path.join(a.export, "sidecars.jsonl")), "sidecar_id", a.sidecar, "sidecar")
        return numbered(pick(films, "media_file_id", side["media_file_id"], "film")), side
    return numbered(pick(films, "media_file_id", a.film_id, "film")), None


def cmd_resolve(a):
    print(resolve_film(film_of(a)[0], a.media_root))
    return 0


def write_json(path, obj):
    with open(path + ".tmp", "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False)
    os.replace(path + ".tmp", path)


def cmd_scan(a):
    row, side = film_of(a)
    local = resolve_film(row, a.media_root)
    stretches = cues = None
    if a.stretches:
        with open(a.stretches, encoding="utf-8") as f:
            stretches = json.load(f)
    if a.cue_lines:
        if side is None:
            raise KitError("--cue-lines needs --sidecar")
        with open(os.path.join(a.export, "cues", "%s.srt" % side["sidecar_id"]), encoding="utf-8-sig") as f:
            cues = eligible_cues(f.read(), side.get("offset_ms") or 0)
    pause = a.pause_file
    meter = Meter(bench.Pauser(exists=lambda: bool(pause) and os.path.exists(pause)))
    engine = Engine(local, a.model_dir, meter)
    result = run_film(engine, load_text_predict(a.lid_model), row, meter, stretches, cues, log=lambda m: print(m, file=sys.stderr, flush=True),
                      clip_flagged=not a.no_clips)
    os.makedirs(a.out_dir, exist_ok=True)
    write_json(os.path.join(a.out_dir, "film-%s.json" % row["media_file_id"]), result)
    print(cost_line(result))
    return 1 if result["incomplete"] else 0  # the JSON is kept as a diagnostic; run-mac.sh stops on a non-zero exit


def cmd_report(a):
    every = sorted(n for n in os.listdir(a.out_dir) if n.startswith("film-") and n.endswith(".json")) if os.path.isdir(a.out_dir) else []
    names = [n for n in every if not n.endswith((".confirm.json", ".lines.json", ".score.json", ".text.json"))]
    for n in names:
        with open(os.path.join(a.out_dir, n), encoding="utf-8") as f:
            print(cost_line(json.load(f)))
    for n in every:
        if n.endswith(".confirm.json"):
            with open(os.path.join(a.out_dir, n), encoding="utf-8") as f:
                print("\n".join(confirm_lines(json.load(f))))
    if not names:
        print("no results yet in %s" % a.out_dir)
    got, missing = [], []
    for sid in (SHREK_SIDECAR, MARIGOLD_SIDECAR):
        try:
            film = numbered(pick(read_jsonl(os.path.join(a.export, "films.jsonl")), "media_file_id",
                                 pick(read_jsonl(os.path.join(a.export, "sidecars.jsonl")), "sidecar_id", sid, "sidecar")["media_file_id"], "film"))
            with open(os.path.join(a.out_dir, "film-%s.json" % film["media_file_id"]), encoding="utf-8") as f:
                got.append(json.load(f))
        except (OSError, KitError):
            missing.append(sid)
    if missing:
        print("K-check gates: no result yet for sidecar(s) %s" % ", ".join(str(m) for m in missing))
        return 1 if a.require_gates else 0
    verdicts = gates(*got)
    for _, line in verdicts:
        print(line)
    if any(ok is False for ok, _ in verdicts):
        return 1
    return 1 if a.require_gates and any(ok is None for ok, _ in verdicts) else 0


def select_clips(film):
    """The clips the confirm step covers, from a film's scan result: every flagged segment (untranscribed ones included), then
    the K-check stretches, then the K-check lines. Each has an id, its kind, its index (ref) in the scan result, its span, and
    whether B also transcribes it (the lines only)."""
    items = []

    def add(kind, ref, row, transcribe):
        items.append({"id": len(items), "kind": kind, "ref": ref, "start_ms": row["start_ms"], "end_ms": row["end_ms"], "transcribe": transcribe})
    for i, s in enumerate(film["segments"]):
        if s["flags"]:
            add("segment", i, s, False)
    kc = film.get("kcheck") or {}
    for i, x in enumerate(kc.get("stretches") or []):
        add("stretch", i, x, False)
    for i, x in enumerate(kc.get("lines") or []):
        add("line", i, x, True)
    return items


def clip_span(item):
    return item["start_ms"], min(item["end_ms"], item["start_ms"] + CONFIRM_CLIP_MS)


def b_record(rows, transcript=None):
    """B on a clip from ctranslate2's detect_language rows [("<|en|>", p), ...], best first: the top language, its p, p(en)
    (found anywhere in the rows) and the top TOP_N; the transcript only when one was made."""
    lang, p, p_en = language_summary(rows)
    rec = {"lang": lang, "p": p, "p_en": p_en, "top": [[t[2:-2], float(q)] for t, q in rows[:TOP_N]], "pass": "language"}
    if transcript is not None:
        rec.update({"pass": "language+transcript", "transcript": transcript})
    return rec


def a_record(labels, probs):
    """A on a clip from the classifier's label list (index -> 'en: English') and its probabilities: the top language, its p and
    p(en). The label handling is bench.english_label's: exactly one label has the language code 'en'."""
    codes = [str(x).split(":")[0].strip() for x in labels]
    if codes.count("en") != 1:
        raise RuntimeError("expected one English label, found %d" % codes.count("en"))
    best = max(range(len(probs)), key=lambda i: probs[i])
    return {"lang": codes[best], "p": float(probs[best]), "p_en": float(probs[codes.index("en")]), "pass": "language"}


def part_cost(model, phases, passes, rss_kb, **extra):
    """A part's cost: wall and CPU seconds over its model phase, passes, seconds per pass, peak RSS."""
    wall = sum(p.wall for p in phases)
    return dict(extra, model=model, passes=passes, wall_seconds=wall, cpu_seconds=sum(p.cpu for p in phases),
                wall_per_pass=wall / passes if passes else None, peak_rss_kb=rss_kb)


def run_confirm_b(kit, items, clip_dir, meter, log=lambda m: None):
    """B on every item: its first 30 s decoded once and kept in clip_dir for A, one encoder pass, the language rows, and a
    transcript for the items that ask for one. A failure is recorded on the item and the run goes on."""
    os.makedirs(clip_dir, exist_ok=True)
    out = []
    for it in items:
        row = dict(it)
        start, end = clip_span(it)
        if end - start < MIN_CLIP_MS:
            out.append(dict(row, too_short=True))
            continue
        meter.pauser.wait()
        try:
            with meter.decode:
                audio = kit.audio(start, end)
            name = "%04d.f32" % it["id"]
            audio.tofile(os.path.join(clip_dir, name))
            row["file"] = name
            with meter.clips:
                enc = kit.encode(audio)
                rows = kit.languages(enc)
            text = None
            if it["transcribe"]:
                with meter.transcribe:
                    text = kit.transcribe(enc, language_summary(rows)[0])
            row["b"] = b_record(rows, text)
        except Exception as e:
            row["error"] = str(e) or repr(e)
        out.append(row)
        if len(out) % 25 == 0:
            log("B: %d of %d clips" % (len(out), len(items)))
    return out


def b_cost(meter, items):
    """B's cost: the language pass alone (encoder pass and language rows) per pass, and the K-check lines' transcripts as their own
    entry, so the transcripts never lift the language-only figure."""
    done = [x for x in items if "b" in x]
    text = [x for x in done if "transcript" in x["b"]]
    cost = part_cost("large-v3", [meter.clips], len(done), rss_kb(), decode_wall_seconds=meter.decode.wall)
    cost["transcripts"] = {"passes": len(text), "wall_seconds": meter.transcribe.wall, "cpu_seconds": meter.transcribe.cpu,
                           "wall_per_pass": meter.transcribe.wall / len(text) if text else None}
    return cost


def run_confirm_a(classifier, items, clip_dir, load, meter, log=lambda m: None):
    """A on every item B decoded: {str(id): record, or {"error": ...}}. load(path) is the clip's float32 samples."""
    out = {}
    for it in items:
        if "file" not in it:
            continue
        meter.pauser.wait()
        try:
            samples = load(os.path.join(clip_dir, it["file"]))
            with meter.clips:
                probs = classifier.classify(samples)
            out[str(it["id"])] = a_record(classifier.labels, probs)
        except Exception as e:
            out[str(it["id"])] = {"error": str(e) or repr(e)}
        if len(out) % 25 == 0:
            log("A: %d clips" % len(out))
    return out


def has(rec, key="p_en"):
    return rec is not None and rec.get(key) is not None


def projection(film, records, bars=SKIP_BARS):
    """The would-skip projection (nothing is skipped): per bar, how many flagged clips A calls English at p(en) at or over it,
    how many of those B calls not English (1 - p(en) >= 0.8), and, when the film has K-check lines, how many of them lose every
    flagged segment that overlapped them (a line no flagged segment overlapped to begin with is not counted)."""
    segs = [r for r in records if r["kind"] == "segment" and not r.get("too_short")]
    lines = (film.get("kcheck") or {}).get("lines")
    out = []
    for bar in bars:
        skipped = {r["ref"] for r in segs if has(r.get("a")) and round(r["a"]["p_en"], 9) >= bar}
        row = {"bar": bar, "flagged": len(segs), "skipped": len(skipped), "lines": None, "lines_lost": None,
               "b_not_english": sum(1 for r in segs if r["ref"] in skipped and has(r.get("b")) and foreign(r["b"]["p_en"]))}
        if lines is not None:
            def hit(line, rows):
                return any(overlaps(line["start_ms"], line["end_ms"], r["start_ms"], r["end_ms"]) for r in rows)
            kept = [r for r in segs if r["ref"] not in skipped]
            row["lines"], row["lines_lost"] = len(lines), sum(1 for x in lines if hit(x, segs) and not hit(x, kept))
        out.append(row)
    return out


def kcheck_a(records):
    """A on the K-check clips, reported and not gated: Shrek's stretches English at p(en) >= 0.8, Marigold's lines foreign."""
    st = [r for r in records if r["kind"] == "stretch"]
    ln = [r for r in records if r["kind"] == "line"]
    return {"stretches": len(st), "stretches_english": sum(1 for r in st if has(r.get("a")) and r["a"]["p_en"] >= EN_BAR),
            "lines": len(ln), "lines_foreign": sum(1 for r in ln if has(r.get("a")) and foreign(r["a"]["p_en"]))}


def assemble(film, b, a):
    """The confirm result from the scan result and the two parts."""
    got = a["results"]
    records = [{"id": it["id"], "kind": it["kind"], "ref": it["ref"], "start_ms": it["start_ms"], "end_ms": it["end_ms"],
                "flags": film["segments"][it["ref"]]["flags"] if it["kind"] == "segment" else None,
                "b": it.get("b"), "a": got.get(str(it["id"])), "error": it.get("error"), "too_short": bool(it.get("too_short"))}
               for it in b["items"]]
    return {"schema": 1, "film": film["film"], "models": {"A": A_MODEL, "B": MODEL}, "settings": CONFIRM_SETTINGS,
            "versions": {"a": a["versions"], "b": b["versions"]}, "records": records, "projection": projection(film, records),
            "kcheck_a": kcheck_a(records), "costs": {"A": a["cost"], "B": b["cost"]},
            "errors": {"a": sum(1 for r in records if r["a"] is not None and "error" in r["a"]), "b": sum(1 for r in records if r["error"])}}


def confirm_lines(r):
    """The cost lines, the would-skip projection and A's K-check results, for the owner to paste back."""
    fid, a, b = r["film"]["media_file_id"], r["costs"]["A"], r["costs"]["B"]
    out = ["film %s confirm A (VoxLingua107 ECAPA, PyTorch): %.0f s wall (%.0f s cpu), %d passes, %.2f s per pass; peak RSS %d MB" % (
               fid, a["wall_seconds"], a["cpu_seconds"], a["passes"], a["wall_per_pass"] or 0, a["peak_rss_kb"] // 1024),
           "film %s confirm B (large-v3, language only): %.0f s wall (%.0f s cpu), %d passes, %.2f s per pass; "
           "decode %.0f s; peak RSS %d MB" % (fid, b["wall_seconds"], b["cpu_seconds"], b["passes"],
                                              b["wall_per_pass"] or 0, b["decode_wall_seconds"], b["peak_rss_kb"] // 1024)]
    t = b.get("transcripts")
    if t and t["passes"]:
        out.append("film %s confirm B transcripts (K-check lines only, kept out of B's figure above): %.0f s wall (%.0f s cpu), %d passes, %.2f s per pass" % (
            fid, t["wall_seconds"], t["cpu_seconds"], t["passes"], t["wall_per_pass"] or 0))
    for p in r["projection"]:
        text = "film %s would skip at A p(en) >= %.2f: %d of %d flagged clips; B calls %d of them not English" % (
            fid, p["bar"], p["skipped"], p["flagged"], p["b_not_english"])
        out.append(text + ("; %d of %d eligible cue lines lost" % (p["lines_lost"], p["lines"]) if p["lines"] is not None else ""))
    k = r["kcheck_a"]
    if k["stretches"]:
        out.append("film %s K-check A (reported, not gated): %d of %d stretches English at p(en) >= %.1f" % (fid, k["stretches_english"], k["stretches"], EN_BAR))
    if k["lines"]:
        out.append("film %s K-check A (reported, not gated): %d of %d lines foreign (1 - p(en) >= %.1f)" % (fid, k["lines_foreign"], k["lines"], EN_BAR))
    short = sum(1 for x in r["records"] if x.get("too_short"))  # absent from a result written before the rule
    if short:
        out.append("film %s confirm: %d clip(s) too short (under %d ms), neither model run" % (fid, short, MIN_CLIP_MS))
    if r["errors"]["a"] or r["errors"]["b"]:
        out.append("film %s confirm: %d clip(s) failed in B, %d in A" % (fid, r["errors"]["b"], r["errors"]["a"]))
    return out


class ClipKit(lc.Kit):
    """K0's decode and Whisper helpers, plus B's language rows for one encoded clip."""

    def languages(self, enc):
        return self.model.model.detect_language(enc)[0]


def labels_by_index(lab2ind):
    """The label list in index order from the label encoder's label -> index map (which is not in index order); the indexes must
    be exactly 0..n-1, or a probability would be read against the wrong language."""
    by = {i: k for k, i in lab2ind.items()}
    if len(by) != len(lab2ind) or sorted(by) != list(range(len(by))):
        raise RuntimeError("the label indexes are not 0..%d" % (len(lab2ind) - 1))
    return [by[i] for i in range(len(by))]


def posteriors(log_p):
    """Probabilities from classify_batch's log-posteriors (a tensor of one clip, [1, N] or [N]): exponentiated and flattened."""
    return [float(x) for x in log_p.exp().reshape(-1).tolist()]


class Classifier:
    """A: SpeechBrain's VoxLingua107 ECAPA through bench.load_classifier, on CPU."""

    def __init__(self, lid_dir, threads=THREADS):
        self.clf, _, _ = bench.load_classifier(lid_dir, threads)
        self.labels = labels_by_index(self.clf.hparams.label_encoder.lab2ind)

    def classify(self, samples):
        import torch
        with torch.inference_mode():
            return posteriors(self.clf.classify_batch(torch.from_numpy(samples)[None])[0])


def load_clip(path):
    import numpy as np
    return np.fromfile(path, dtype=np.float32)


def read_json(path, what):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError) as e:
        raise KitError("%s: cannot read %s (%s)" % (what, path, e))


def rss_kb():
    import resource
    return bench.peak_rss_kb(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)


def smoke_a(make_classifier, tone, clock=time.time):
    """(top language, seconds) of A loading and classifying a short synthetic tone: proof that the venv runs, in about a minute."""
    t0 = clock()
    c = make_classifier()
    top = a_record(c.labels, c.classify(tone))["lang"]
    return top, clock() - t0


def smoke_b(load_languages, silence, clock=time.time):
    """(top language, seconds) of B loading large-v3 and detecting the language of a short silence."""
    t0 = clock()
    top = language_summary(load_languages()(silence))[0]
    return top, clock() - t0


def load_b_languages(model_dir):
    from faster_whisper import WhisperModel
    from faster_whisper.audio import pad_or_trim
    m = WhisperModel(model_dir, device="cpu", compute_type="int8", cpu_threads=THREADS, num_workers=1)
    return lambda audio: m.model.detect_language(m.encode(pad_or_trim(m.feature_extractor(audio)[:, :3000], 3000)))[0]


def synthetic_audio(kind):
    """Two seconds of 16 kHz float32: a quiet 440 Hz tone for A, silence for B."""
    import numpy as np
    if kind == "tone":
        return (0.1 * np.sin(2 * np.pi * 440 * np.arange(2 * SR) / SR)).astype(np.float32)
    return np.zeros(2 * SR, dtype=np.float32)


def cmd_smoke(a):
    """`smoke --part a|b`: one line, "A smoke: OK (<language>, <seconds> s)", or the error and exit 1."""
    name = a.part.upper()
    if not (a.lid_dir if a.part == "a" else a.model_dir):
        raise KitError("--part %s needs --%s" % (a.part, "lid-dir" if a.part == "a" else "model-dir"))
    try:
        if a.part == "a":
            top, secs = smoke_a(lambda: Classifier(a.lid_dir), synthetic_audio("tone"))
        else:
            top, secs = smoke_b(lambda: load_b_languages(a.model_dir), synthetic_audio("silence"))
    except Exception as e:
        print("%s smoke: FAILED: %s: %s" % (name, type(e).__name__, e), file=sys.stderr)
        return 1
    print("%s smoke: OK (%s, %.1f s)" % (name, top, secs))
    return 0


def complete_scan(out_dir, fid, before):
    """The film's scan result; a missing or incomplete one is refused."""
    film = read_json(os.path.join(out_dir, "film-%s.json" % fid), "no scan result for film %s (run kcheck or scan first)" % fid)
    if film.get("incomplete"):
        raise KitError("the scan of film %s is incomplete: rerun it before %s" % (fid, before))
    return film


def cmd_confirm(a):
    row = film_of(a)[0]
    fid = row["media_file_id"]
    film = complete_scan(a.out_dir, fid, "confirming")
    if a.part == "check":  # run-mac.sh checks every film's scan before the first film's work starts
        return 0
    work = os.path.join(a.out_dir, "confirm-%s" % fid)
    log = lambda m: print(m, file=sys.stderr, flush=True)  # noqa: E731
    pause = a.pause_file
    meter = Meter(bench.Pauser(exists=lambda: bool(pause) and os.path.exists(pause)))
    if a.part == "b":
        if not (a.media_root and a.model_dir):
            raise KitError("--part b needs --media-root and --model-dir")
        kit = ClipKit(resolve_film(row, a.media_root), a.model_dir, cpu_threads=THREADS)
        items = run_confirm_b(kit, select_clips(film), os.path.join(work, "clips"), meter, log)
        cost = b_cost(meter, items)
        done = cost["passes"]
        write_json(os.path.join(work, "b.json"), {"items": items, "cost": cost, "versions": versions(["faster-whisper", "ctranslate2", "av", "numpy"])})
        print("film %s confirm B: %d of %d clips, %.0f s wall" % (fid, done, len(items), cost["wall_seconds"]))
        return 0  # a failed clip is recorded on its item; the merge counts it and exits non-zero
    b = read_json(os.path.join(work, "b.json"), "no B part for film %s (run --part b first)" % fid)
    if a.part == "a":
        if not a.lid_dir:
            raise KitError("--part a needs --lid-dir")
        with meter.scan:
            classifier = Classifier(a.lid_dir)
        results = run_confirm_a(classifier, b["items"], os.path.join(work, "clips"), load_clip, meter, log)
        cost = part_cost("voxlingua107-ecapa", [meter.clips], len(results), rss_kb(), load_wall_seconds=meter.scan.wall)
        write_json(os.path.join(work, "a.json"), {"results": results, "cost": cost, "versions": versions(["torch", "torchaudio", "speechbrain", "numpy"])})
        failed = sum(1 for x in results.values() if "error" in x)
        print("film %s confirm A: %d clips, %d failed, %.0f s wall" % (fid, len(results), failed, cost["wall_seconds"]))
        return 0
    result = assemble(film, b, read_json(os.path.join(work, "a.json"), "no A part for film %s (run --part a first)" % fid))
    write_json(os.path.join(a.out_dir, "film-%s.confirm.json" % fid), result)
    shutil.rmtree(work, ignore_errors=True)  # the decoded clips are the film's audio: gone once the result is written
    for line in confirm_lines(result):
        print(line)
    return 1 if result["errors"]["a"] or result["errors"]["b"] else 0


def parser():
    ap = argparse.ArgumentParser(description="The forced-check proof kit (K1a).")
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("resolve", "scan"):
        p = sub.add_parser(name)
        p.add_argument("--export", required=True)
        p.add_argument("--media-root", required=True)
        p.add_argument("--film-id", type=int)
        p.add_argument("--sidecar", type=int)
    p = sub.choices["scan"]
    p.add_argument("--model-dir", required=True)
    p.add_argument("--lid-model", required=True)
    p.add_argument("--out-dir", required=True)
    p.add_argument("--stretches")
    p.add_argument("--cue-lines", action="store_true")
    p.add_argument("--no-clips", action="store_true")
    p.add_argument("--pause-file")
    p = sub.add_parser("smoke")
    p.add_argument("--part", choices=("a", "b"), required=True)
    p.add_argument("--lid-dir")
    p.add_argument("--model-dir")
    p = sub.add_parser("confirm")
    p.add_argument("--part", choices=("check", "b", "a", "merge"), required=True)
    p.add_argument("--export", required=True)
    p.add_argument("--film-id", type=int)
    p.add_argument("--sidecar", type=int)
    p.add_argument("--out-dir", required=True)
    p.add_argument("--media-root")
    p.add_argument("--model-dir")
    p.add_argument("--lid-dir")
    p.add_argument("--pause-file")
    p = sub.add_parser("report")
    p.add_argument("--export", required=True)
    p.add_argument("--out-dir", required=True)
    p.add_argument("--require-gates", action="store_true")
    return ap


def main(argv=None):
    a = parser().parse_args(argv)
    if a.cmd not in ("report", "smoke") and (a.film_id is None) == (a.sidecar is None):
        print("give exactly one of --film-id and --sidecar", file=sys.stderr)
        return 2
    try:
        return {"resolve": cmd_resolve, "scan": cmd_scan, "confirm": cmd_confirm, "smoke": cmd_smoke, "report": cmd_report}[a.cmd](a)
    except KitError as e:
        print("forced-check: %s" % e, file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
