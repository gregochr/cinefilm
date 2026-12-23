"""The forced-check kit's offline scoring, K1b-2 (docs/engineering/forced-baseline-plan.md, "The checker" steps 4 and 6 and
step 2's runs). No model, audio or network: it reads one film's saved results, film-<id>.json (the scan),
film-<id>.confirm.json and, when there are, film-<id>.lines.json and film-<id>.text.json, so it can be run again with other bars.

    forced_score.py score --out-dir O [--film-id N ...] [--bars FILE.json]      writes O/film-<id>.score.json

Without --film-id it takes every film in O that has a confirm result. It gives no verdict on a film: ranking the candidates and
deciding (step 7) are not here. A candidate the text match (step 5) refused is shown as refused, scored or not. A lines or text result older than the scan is ignored. The score JSON holds every window, run, line and candidate verdict with times (keep it
private); the printed lines, each starting `film <id> score`, hold no path, title or subtitle text.

A segment's time is its span where the scan found speech (the VAD's pad taken off), or all of its span when that is nothing:
a segment runs from its first word to its last, over the silences the scan removed. A flagged segment's clip verdict covers
only the 30 s confirm heard; its time after that is doubtful. An unflagged segment is speech the scan took as English: it
counts in no total, and no run bridges it.

The ♪ rule is not applied: the plan scores the audio measure with it off.
"""
import argparse
import bisect
import math
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.append(HERE)

import forced_check as fc  # noqa: E402
import forced_lines as fl  # noqa: E402

BARS = {
    "b_foreign": fc.EN_BAR,      # 1 - p(en) at or over it: foreign by B
    "b_english": fc.EN_BAR,      # p(en) at or over it: English by B
    "a_foreign": fc.EN_BAR,
    "a_english": fc.EN_BAR,
    "misplaced_b": 0.9,          # a line B calls English this surely, whose words don't match
    "run_gap_ms": 1000,          # segments this far apart or closer make one run
    "long_run_ms": 2000,         # foreign runs this long or longer are counted (the plan's R)
    "uncovered_min_ms": 2000,    # an uncovered foreign run this long or longer is listed
    "offset_range_ms": 30000,    # the offset cross-check tries -range to +range
    "offset_step_ms": 100,
    "offset_agree_ms": 1000,     # a best shift this small agrees with the served offset
}
WINDOW_VERDICTS = ("foreign", "english", "doubtful", "too_short")
LINE_VERDICTS = ("foreign", "english", "misplaced", "silent", "doubtful")
PROBABILITY_BARS = ("b_foreign", "b_english", "a_foreign", "a_english", "misplaced_b")  # the others are whole milliseconds
CONFIRM_NAME = re.compile(r"film-([0-9]+)\.confirm\.json")


def load_bars(path=None):
    """The default bars, with the file's over them. A key that is not a bar, or a value that is not a usable number, is refused."""
    bars = dict(BARS)
    if path is None:
        return bars
    try:
        given = fc.read_json(path, "bars")
    except fc.KitError:
        raise fc.KitError("cannot read the bars file as JSON")
    if not isinstance(given, dict):
        raise fc.KitError("the bars file must hold one JSON object")
    unknown = sorted(set(given) - set(BARS))
    if unknown:
        raise fc.KitError("unknown bar(s): %s (the bars are %s)" % (", ".join(unknown), ", ".join(sorted(BARS))))
    for name, value in given.items():
        if name in PROBABILITY_BARS:
            ok = type(value) in (int, float) and math.isfinite(value) and 0 <= value <= 1
        else:
            ok = type(value) is int and value >= 0
        if not ok:
            raise fc.KitError("bar %s is not a usable number (%s)" % (name, "0 to 1" if name in PROBABILITY_BARS else "whole ms, 0 or more"))
    bars.update(given)
    step, reach = bars["offset_step_ms"], bars["offset_range_ms"]
    if step == 0 or (reach and step > reach):  # a range of 0 tries the served offset only
        raise fc.KitError("bar offset_step_ms is not a usable number (above 0 and no larger than offset_range_ms)")
    return bars


def union(intervals):
    """The intervals sorted, with overlapping and touching ones joined, so that no time counts twice."""
    out = []
    for s, e in sorted(intervals):
        if e <= s:
            continue
        if out and s <= out[-1][1]:
            out[-1][1] = max(out[-1][1], e)
        else:
            out.append([s, e])
    return out


def subtract(intervals, taken):
    """The parts of the intervals (a union) that nothing in `taken` covers: the scan's own rule, joining and dropping nothing."""
    return [list(x) for x in fc.uncovered_pieces(intervals, taken, merge_ms=0, min_ms=1, max_ms=sys.maxsize)]


def total(intervals):
    return sum(e - s for s, e in intervals)


def merge_runs(intervals, gap_ms, others):
    """Runs of a verdict from its time (a union): parts at most gap_ms apart join, unless time of another verdict (`others`)
    lies in the gap between them."""
    runs = []
    for s, e in intervals:
        if runs and s - runs[-1][1] <= gap_ms and not (s > runs[-1][1] and any(fc.overlaps(x, y, runs[-1][1], s) for x, y in others)):
            runs[-1][1] = e
        else:
            runs.append([s, e])
    return runs


def is_foreign(a, b, bars):
    """A and B both give 1 - p(en) at or over their bars."""
    return fc.has(a) and fc.has(b) and fc.foreign(a["p_en"], bars["a_foreign"]) and fc.foreign(b["p_en"], bars["b_foreign"])


def at_least(p, bar):
    return round(p, 9) >= bar


def window_verdict(record, bars):
    """One flagged segment from its confirm record. A clip under fc.MIN_CLIP_MS is too short whether or not the record says so
    (results from before that rule hold A's failure on it instead). A failed clip is doubtful."""
    if record.get("too_short") or record["end_ms"] - record["start_ms"] < fc.MIN_CLIP_MS:
        return "too_short"
    a, b = record.get("a"), record.get("b")
    if record.get("error") or (a and "error" in a):
        return "doubtful"
    if is_foreign(a, b, bars):
        return "foreign"
    if fc.has(a) and fc.has(b) and at_least(a["p_en"], bars["a_english"]) and at_least(b["p_en"], bars["b_english"]):
        return "english"
    return "doubtful"


def segment_time(start_ms, end_ms, speech):
    """A segment's time: its span where there is speech (a union), or the whole span when there is none, so that a very short
    word is never lost."""
    span = [[start_ms, end_ms]]
    return subtract(span, subtract(span, speech)) or span


def film_windows(scan, records, bars):
    """(windows with verdicts, the time of each verdict and of the unflagged segments, how many segments have time past what
    confirm heard). Time both foreign and doubtful is foreign."""
    speech = union(fl.unpadded_speech(scan, (scan.get("film") or {}).get("duration_ms") or sys.maxsize))
    windows, times, past = [], {v: [] for v in WINDOW_VERDICTS}, 0
    for r in records:
        if r["kind"] != "segment":
            continue
        verdict = window_verdict(r, bars)
        windows.append({"ref": r["ref"], "start_ms": r["start_ms"], "end_ms": r["end_ms"], "verdict": verdict})
        if verdict == "too_short":
            continue
        heard_to = fc.clip_span(r)[1]
        time = segment_time(r["start_ms"], r["end_ms"], speech)
        times[verdict] += [(s, min(e, heard_to)) for s, e in time if s < heard_to]
        unheard = [(max(s, heard_to), e) for s, e in time if e > heard_to]
        times["doubtful"] += unheard
        past += bool(unheard)
    spans = {v: union(t) for v, t in times.items()}
    spans["doubtful"] = subtract(spans["doubtful"], spans["foreign"])
    spans["unflagged"] = union(x for s in scan["segments"] if not s["flags"] for x in segment_time(s["start_ms"], s["end_ms"], speech))
    return windows, spans, past


def line_verdict(line, bars):
    """An eligible line in the film. Silent comes before everything; a failed line is doubtful."""
    if line["speech_ms"] == 0:
        return "silent"
    a, b = line.get("a"), line.get("b")
    if line.get("error") or (a and "error" in a):
        return "doubtful"
    if is_foreign(a, b, bars):
        return "foreign"
    english = fc.has(b) and b.get("lang") == "en"
    if english and at_least(b["p_en"], bars["b_english"]) and line.get("match") is True:
        return "english"
    if english and at_least(b["p_en"], bars["misplaced_b"]) and line.get("match") is False:
        return "misplaced"
    return "doubtful"


def covered_before(cues):
    """f(t): how much of [0, t) lies under the cues (a union)."""
    starts, sums = [s for s, _ in cues], [0]
    for s, e in cues:
        sums.append(sums[-1] + e - s)

    def before(t):
        i = bisect.bisect_right(starts, t)
        return 0 if i == 0 else sums[i - 1] + min(t, cues[i - 1][1]) - cues[i - 1][0]
    return before


def offset_check(cues, foreign, bars):
    """The shift of the cues (a union), in the search range, that puts the most foreign time under them; ties go to the
    smallest shift, then the negative one. All None without foreign time or cues. When no shift puts any under them there is no
    best shift and nothing to agree with, only coverage 0."""
    if not cues or not foreign:
        return {"best_shift_ms": None, "coverage": None, "coverage_at_zero": None, "agrees": None}
    before = covered_before(cues)

    def under(shift):  # moving the cues by `shift` is moving the foreign time by -shift
        return sum(before(e - shift) - before(s - shift) for s, e in foreign)
    step = bars["offset_step_ms"]
    n = bars["offset_range_ms"] // step
    best = min((k * step for k in range(-n, n + 1)), key=lambda d: (-under(d), abs(d), d))
    found = under(best) > 0
    return {"best_shift_ms": best if found else None, "coverage": under(best) / total(foreign), "coverage_at_zero": under(0) / total(foreign),
            "agrees": abs(best) <= bars["offset_agree_ms"] if found else None}


def score_candidate(candidate, foreign, others, bars):
    """One candidate's line verdicts, counts, shares, coverage, uncovered foreign runs and offset check. `others` is the doubtful,
    English and unflagged time, which an uncovered run never bridges, nor any time a cue covers. Every cue counts for coverage, ineligible
    ones too."""
    lines = []
    for x in candidate["lines"]:
        verdict = None
        if x["eligible"]:
            verdict = "past_end" if x["past_end"] else line_verdict(x, bars)
        lines.append({"start_ms": x["start_ms"], "end_ms": x["end_ms"], "eligible": x["eligible"], "verdict": verdict})
    counts = {v: sum(1 for x in lines if x["verdict"] == v) for v in LINE_VERDICTS}
    n = sum(counts.values())
    cues = union((x["start_ms"], x["end_ms"]) for x in candidate["lines"])
    pieces = subtract(foreign, cues)
    uncovered = [{"start_ms": s, "end_ms": e} for s, e in merge_runs(pieces, bars["run_gap_ms"], others + cues) if e - s >= bars["uncovered_min_ms"]]
    return dict({k: candidate.get(k) for k in ("sidecar_id", "origin")}, lines=lines, counts=counts, eligible=n,
                past_end=sum(1 for x in lines if x["verdict"] == "past_end"),
                shares={v: counts[v] / n if n else None for v in LINE_VERDICTS},
                coverage=(total(foreign) - total(pieces)) / total(foreign) if foreign else None,
                uncovered=uncovered, offset=offset_check(cues, foreign, bars))


def clip_failures(step, result):
    """(clips that failed in A or B, clips tried), each once: a too short confirm clip is none, a lines clip a joined span."""
    if step == "confirm":
        clips = [(r.get("id", i), r) for i, r in enumerate(result["records"]) if not r.get("too_short")]
    else:
        clips = [(str(x["joined_ms"]), x) for c in result["candidates"] for x in c["lines"] if x.get("joined_ms")]
    failed = {key for key, x in clips if x.get("error") or "error" in (x.get("a") or {})}
    return len(failed), len({key for key, _ in clips})


def score_film(fid, scan, confirm, lines, bars, text=None):
    """The score result of one film; lines is None when there is no lines result, and then candidates is None. text is the
    text match's result or None: the candidates it refused are in text_refused."""
    windows, spans, past = film_windows(scan, confirm["records"], bars)
    foreign, doubtful = spans["foreign"], spans["doubtful"]
    calm = spans["english"] + spans["unflagged"]
    foreign_others, doubtful_others = doubtful + calm, foreign + calm
    runs = {name: [{"start_ms": s, "end_ms": e} for s, e in merge_runs(time, bars["run_gap_ms"], others)]
            for name, time, others in (("foreign", foreign, foreign_others), ("doubtful", doubtful, doubtful_others))}
    matched = [] if text is None else text["candidates"]
    refused = [{k: c[k] for k in ("sidecar_id", "origin", "shift_ms")} for c in matched if c["english"]]
    heard = [] if lines is None else [c.get("sidecar_id") for c in lines["candidates"]]
    unheard = [{k: c[k] for k in ("sidecar_id", "origin")} for c in matched if not c["english"] and c["sidecar_id"] not in heard]
    failed = {step: clip_failures(step, x) for step, x in (("confirm", confirm), ("lines", lines)) if x is not None}
    return {"schema": 1, "film": {"media_file_id": fid}, "bars": bars, "windows": windows, "failed_clips": failed,
            "text_refused": refused, "text_unheard": unheard, "text_candidates": None if text is None else len(matched),
            "window_counts": {v: sum(1 for w in windows if w["verdict"] == v) for v in WINDOW_VERDICTS}, "past_clip_segments": past,
            "foreign_runs": runs["foreign"], "doubtful_runs": runs["doubtful"], "foreign_ms": total(foreign), "doubtful_ms": total(doubtful),
            "long_foreign_runs": sum(1 for r in runs["foreign"] if r["end_ms"] - r["start_ms"] >= bars["long_run_ms"]),
            "candidates": None if lines is None else [score_candidate(c, foreign, foreign_others, bars) for c in lines["candidates"]]}


def share_text(x):
    return "none" if x is None else "%.0f%%" % (100 * x)


def refused_text(x):
    return "refused: its words are the film's English, moved by %+.1f s" % (x["shift_ms"] / 1000)


def result_lines(r):
    """What the owner pastes back: no path, title or subtitle text."""
    head, c = "film %d score" % r["film"]["media_file_id"], r["window_counts"]
    out = ["%s windows: %d foreign, %d english, %d doubtful, %d too short; %d run past the 30 s heard (the rest counted doubtful)" % (
               head, c["foreign"], c["english"], c["doubtful"], c["too_short"], r["past_clip_segments"]),
           "%s runs: foreign %.1f s, %d run(s) of %.1f s or more; doubtful %.1f s in %d run(s)" % (
               head, r["foreign_ms"] / 1000, r["long_foreign_runs"], r["bars"]["long_run_ms"] / 1000, r["doubtful_ms"] / 1000, len(r["doubtful_runs"]))]
    out += ["%s: %d of %d %s clips failed (counted doubtful)" % (head, k, m, step) for step, (k, m) in r["failed_clips"].items() if k]
    refused = {x["sidecar_id"]: x for x in r["text_refused"]}
    scored = [x["sidecar_id"] for x in r["candidates"] or []]
    out += ["%s candidate %s (%s): %s" % (head, x["sidecar_id"], x["origin"], refused_text(x)) for x in r["text_refused"] if x["sidecar_id"] not in scored]
    out += ["%s candidate %s (%s): not heard yet (run 'lines --film-id %d')" % (head, x["sidecar_id"], x["origin"], r["film"]["media_file_id"]) for x in r["text_unheard"]]
    if r["candidates"] is None:
        if r["text_candidates"] == 0:
            return out + ["%s: no candidate subtitle to score" % head]
        if r["text_candidates"] is not None:  # each is named above
            return out
        return out + ["%s: no lines result, so no candidate is scored (run 'lines --film-id %d' first)" % (head, r["film"]["media_file_id"])]
    for x in r["candidates"]:
        n, o = x["counts"], x["offset"]
        if o["best_shift_ms"] is not None:
            shift = "%+d ms (coverage %s), %s" % (o["best_shift_ms"], share_text(o["coverage"]), "agrees" if o["agrees"] else "does not agree")
        else:
            shift = "none" if o["coverage"] is None else "none: no shift covers foreign speech"
        also = "; " + refused_text(refused[x["sidecar_id"]]) if x["sidecar_id"] in refused else ""
        out.append("%s candidate %s (%s): %d eligible lines: %s; %d past the end; coverage %s; %d uncovered foreign run(s), longest %.1f s; best shift %s%s" % (
            head, x["sidecar_id"], x["origin"], x["eligible"], ", ".join("%d %s" % (n[v], v) for v in LINE_VERDICTS), x["past_end"],
            share_text(x["coverage"]), len(x["uncovered"]), max([u["end_ms"] - u["start_ms"] for u in x["uncovered"]], default=0) / 1000, shift, also))
    return out


def film_ids(out_dir):
    """The films with a confirm result: only names of the form film-<digits>.confirm.json."""
    names = os.listdir(out_dir) if os.path.isdir(out_dir) else []
    return sorted(int(m.group(1)) for m in map(CONFIRM_NAME.fullmatch, names) if m)


def confirm_covers(scan, confirm):
    """Whether the confirm result has exactly the scan's flagged segments."""
    flagged = [(i, s["start_ms"], s["end_ms"]) for i, s in enumerate(scan["segments"]) if s["flags"]]
    return flagged == [(r["ref"], r["start_ms"], r["end_ms"]) for r in confirm["records"] if r["kind"] == "segment"]


def not_older_than_scan(path, out_dir, fid):
    """Whether the result at path exists and was not written before the film's scan."""
    return os.path.exists(path) and os.stat(path).st_mtime_ns >= os.stat(os.path.join(out_dir, "film-%d.json" % fid)).st_mtime_ns


def load_text(out_dir, fid):
    """The text match's result, or None when there is none or the scan has been redone since."""
    path = os.path.join(out_dir, "film-%d.text.json" % fid)
    if not not_older_than_scan(path, out_dir, fid):
        return None
    try:
        return fc.read_json(path, "text")
    except fc.KitError:
        raise fc.KitError("the text match result is unreadable")


def load_film(out_dir, fid):
    """(scan result, confirm result, lines result or None). The refusals name no path: the owner pastes them into a chat."""
    try:
        scan = fc.complete_scan(out_dir, fid, "scoring")
    except fc.KitError:
        raise fc.KitError("the scan result is missing, unreadable or incomplete")
    try:
        confirm = fc.read_json(os.path.join(out_dir, "film-%d.confirm.json" % fid), "confirm")
    except fc.KitError:
        raise fc.KitError("the confirm result is missing or unreadable")
    if not confirm_covers(scan, confirm):
        raise fc.KitError("the confirm result does not cover the scan's flagged segments: run confirm again")
    path = os.path.join(out_dir, "film-%d.lines.json" % fid)
    if not not_older_than_scan(path, out_dir, fid):
        return scan, confirm, None
    try:
        return scan, confirm, fc.read_json(path, "lines")
    except fc.KitError:
        raise fc.KitError("the lines result is unreadable")


def cmd_score(a):
    bars = load_bars(a.bars)
    ids = a.film_id or film_ids(a.out_dir)
    if not ids:
        print("forced-check: no confirm result to score yet")
    rc = 0
    for fid in ids:
        path = os.path.join(a.out_dir, "film-%d.score.json" % fid)
        try:
            if os.path.exists(path):  # an older score must not be taken for this run's if the film now fails
                os.remove(path)
            loaded = load_film(a.out_dir, fid)
            result = score_film(fid, *loaded, bars, load_text(a.out_dir, fid))
            fc.write_json(path, result)
            for line in result_lines(result):
                print(line)
        except fc.KitError as e:
            print("film %d score: %s" % (fid, e), file=sys.stderr)
            rc = 1
        except (KeyError, TypeError, AttributeError, OSError) as e:  # the type only: the message may hold a path or a text
            print("film %d score: a result cannot be scored or written (%s)" % (fid, type(e).__name__), file=sys.stderr)
            rc = 1
    return rc


def parser():
    ap = argparse.ArgumentParser(description="The forced-check kit's offline scoring (K1b-2).")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("score")
    p.add_argument("--out-dir", required=True)
    p.add_argument("--film-id", type=int, nargs="+", action="extend")
    p.add_argument("--bars")
    return ap


def main(argv=None):
    a = parser().parse_args(argv)
    try:
        return cmd_score(a)
    except fc.KitError as e:
        print("forced-check: %s" % e, file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
