"""The forced-check kit's `lines` step, K1b-1 (docs/engineering/forced-baseline-plan.md, "The checker" steps 3 and 5): both
models' raw outputs on every eligible cue of every stored forced candidate of a film, as served. No verdicts, scores or
bars: K1b-2 works those out offline from the JSON. Run on workhorse by run-mac.sh, as confirm is.

    forced_lines.py lines --part b|a|merge --export D (--film-id N | --sidecar S) --out-dir O [...]
    forced_lines.py summary --out-dir O                       the printed lines again, from the saved JSON

A candidate is a row of the export's sidecars.jsonl for the film's media file; its cues are cues/<id>.srt moved by the row's
offset_ms. An eligible cue (K0's rule) gets B's language on the joined clip (the cue's and its neighbours' own clips end to
end, K0's widening), B's transcript of the cue's own clip in that language, and A on the same joined samples. Passes are
shared across candidates: one language pass per identical joined spans, one transcript per identical own span and language.
It reads O/film-<id>.json (a complete scan) for the speech under each cue. `--part b` decodes and runs B, `--part a` (A's
venv) runs A on the joined clips, `--part merge` writes O/film-<id>.lines.json, prints the cost and candidate lines (no
title, path or subtitle text) and removes the decoded clips. The heavy imports are lazy, as in forced_check.py.
"""
import argparse
import os
import shutil
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.append(HERE)

import forced_check as fc  # noqa: E402

lc = fc.lc
META = ("sidecar_id", "offset_ms", "cue_count", "origin", "kind", "presence", "whole_edition", "owner_chosen")


def heard_span(cue):
    """The cue's clip as heard: its own time, at most the first 30 s."""
    return fc.clip_span(cue)


def speech_ms(start_ms, end_ms, speech):
    """How much of [start, end) lies under the speech intervals (their union: they may overlap), in ms."""
    total, pos = 0, start_ms
    for s, e in sorted((a, b) for a, b in speech):
        s, e = max(s, pos), min(e, end_ms)
        if e > s:
            total += e - s
            pos = e
    return total


def candidate_lines(cues, speech):
    """One record per cue, ineligible ones too; an eligible one has the spans of its joined clip (K0's widening)."""
    out = []
    for i, c in enumerate(cues):
        words = lc.normalise(c["text"])
        line = {"start_ms": c["start_ms"], "end_ms": c["end_ms"], "text": c["text"], "words": words,
                "eligible": lc.is_eligible(words, c["start_ms"], c["end_ms"]), "speech_ms": speech_ms(c["start_ms"], c["end_ms"], speech),
                "joined_ms": None, "b": None, "a": None, "matched": [], "match": None, "error": None, "clip": None}
        if line["eligible"]:
            first, last = lc.language_window(cues, i)
            line["joined_ms"] = [list(heard_span(x)) for x in cues[first:last + 1]]
        out.append(line)
    return out


def load_candidates(export, media_file_id, speech):
    """The film's candidates with their export metadata and lines."""
    rows = [r for r in fc.read_jsonl(os.path.join(export, "sidecars.jsonl")) if r.get("media_file_id") == media_file_id]
    if not rows:
        raise fc.KitError("film %s has no candidate subtitle in the export" % media_file_id)
    out = []
    for r in sorted(rows, key=lambda x: x["sidecar_id"]):
        path = os.path.join(export, "cues", "%s.srt" % r["sidecar_id"])
        try:
            with open(path, encoding="utf-8-sig") as f:
                cues = lc.parse_srt(f.read(), r.get("offset_ms") or 0)
        except OSError as e:
            raise fc.KitError("sidecar %s: cannot read its cues (%s)" % (r["sidecar_id"], e))
        out.append(dict({k: r.get(k) for k in META}, lines=candidate_lines(cues, speech)))
    return out


def run_lines_b(kit, candidates, clip_dir, meter, log=lambda m: None):
    """B on every eligible line, filling in the lines. Returns (encoder passes, passes saved by sharing, transcripts). A failed
    clip is recorded on its lines and the run goes on; the joined clip is kept in clip_dir for A."""
    os.makedirs(clip_dir, exist_ok=True)
    groups = {}
    for c in candidates:
        for line in c["lines"]:
            if line["eligible"]:
                groups.setdefault(tuple(tuple(x) for x in line["joined_ms"]), []).append(line)
    passes, saved, texts = 0, 0, {}
    for n, (joined, lines) in enumerate(groups.items()):
        meter.pauser.wait()
        name, enc, rows = None, None, None
        try:
            with meter.decode:
                parts = [kit.audio(*x) for x in joined]
                audio = parts[0] if len(parts) == 1 else kit.join(parts)
            audio.tofile(os.path.join(clip_dir, "%04d.f32" % n))
            name = n
            with meter.clips:
                passes += 1
                enc = kit.encode(audio)
                rows = kit.languages(enc)
        except Exception as e:
            for line in lines:
                line.update(error=str(e) or repr(e), clip=name)
            continue
        saved += len(lines) - 1
        lang = fc.language_summary(rows)[0]
        for line in lines:
            line.update(clip=name, b=fc.b_record(rows))
            own = heard_span(line)
            key = (own, lang)
            try:
                if key not in texts:
                    meter.pauser.wait()
                    own_enc = enc
                    if joined != (own,):
                        with meter.decode:
                            own_audio = kit.audio(*own)
                        with meter.transcribe:
                            passes += 1
                            own_enc = kit.encode(own_audio)
                    with meter.transcribe:
                        texts[key] = kit.transcribe(own_enc, lang)
                elif joined != (own,):
                    saved += 1
                line["b"] = fc.b_record(rows, texts[key])
                line["matched"], line["match"] = lc.match_words(line["words"], lc.normalise(texts[key]))
            except Exception as e:
                line["error"] = str(e) or repr(e)
        if (n + 1) % 25 == 0:
            log("B: %d of %d joined clips" % (n + 1, len(groups)))
    return passes, saved, len(texts)


def run_lines_a(classifier, candidates, clip_dir, load, meter, log=lambda m: None):
    """A once on each joined clip B decoded: {str(clip): record or {"error": ...}}."""
    items = [{"id": n, "file": "%04d.f32" % n} for n in sorted({x["clip"] for c in candidates for x in c["lines"] if x["clip"] is not None})]
    return fc.run_confirm_a(classifier, items, clip_dir, load, meter, log)


def assemble(film, b, a):
    """The lines result from B's part (candidates, filled in) and A's."""
    candidates = []
    for c in b["candidates"]:
        lines = []
        for x in c["lines"]:
            line = {k: v for k, v in x.items() if k != "clip"}
            line["a"] = None if x["clip"] is None else a["results"].get(str(x["clip"]))
            lines.append(line)
        candidates.append(dict(c, lines=lines))
    every = [x for c in candidates for x in c["lines"]]
    errors = {"a": sum(1 for x in every if x["a"] and "error" in x["a"]), "b": sum(1 for x in every if x["error"])}
    used = sum(1 for c in b["candidates"] for x in c["lines"] if x["clip"] is not None)
    return {"schema": 1, "film": film["film"], "models": {"A": fc.A_MODEL, "B": fc.MODEL}, "versions": {"a": a["versions"], "b": b["versions"]},
            "candidates": candidates, "costs": {"A": dict(a["cost"], passes_saved=used - a["cost"]["passes"]), "B": b["cost"]}, "errors": errors}


def result_lines(r):
    """What the owner pastes back: A's and B's cost and each candidate's counts."""
    fid = r["film"]["media_file_id"]
    out = []
    for name, model in (("A", "VoxLingua107 ECAPA, PyTorch"), ("B", "large-v3")):
        c = r["costs"][name]
        text = "film %s lines %s (%s): %.0f s wall (%.0f s cpu), %d passes, %.2f s per pass, %d passes saved" % (
            fid, name, model, c["wall_seconds"], c["cpu_seconds"], c["passes"], c["wall_per_pass"] or 0, c["passes_saved"])
        if name == "B":
            text += "; %d transcripts; decode %.0f s" % (c["transcripts"], c["decode_wall_seconds"])
        out.append(text + "; peak RSS %d MB" % (c["peak_rss_kb"] // 1024))
    for c in r["candidates"]:
        failed = sum(1 for x in c["lines"] if x["error"] or (x["a"] and "error" in x["a"]))
        out.append("film %s lines candidate %s: %d cues, %d eligible, %d failed" % (
            fid, c["sidecar_id"], len(c["lines"]), sum(1 for x in c["lines"] if x["eligible"]), failed))
    return out


def cmd_lines(a):
    row = fc.film_of(a)[0]
    fid = row["media_file_id"]
    film = fc.read_json(os.path.join(a.out_dir, "film-%s.json" % fid), "no scan result for film %s (run kcheck or scan first)" % fid)
    if film.get("incomplete"):
        raise fc.KitError("the scan of film %s is incomplete: rerun it before the lines step" % fid)
    work = os.path.join(a.out_dir, "lines-%s" % fid)
    clip_dir = os.path.join(work, "clips")
    log = lambda m: print(m, file=sys.stderr, flush=True)  # noqa: E731
    pause = a.pause_file
    meter = fc.Meter(fc.bench.Pauser(exists=lambda: bool(pause) and os.path.exists(pause)))
    if a.part == "b":
        if not (a.media_root and a.model_dir):
            raise fc.KitError("--part b needs --media-root and --model-dir")
        candidates = load_candidates(a.export, fid, film["speech"])
        kit = fc.ClipKit(fc.resolve_film(row, a.media_root), a.model_dir, cpu_threads=fc.THREADS)
        passes, saved, transcripts = run_lines_b(kit, candidates, clip_dir, meter, log)
        cost = fc.part_cost("large-v3", [meter.clips, meter.transcribe], passes, fc.rss_kb(), passes_saved=saved,
                            transcripts=transcripts, decode_wall_seconds=meter.decode.wall)
        fc.write_json(os.path.join(work, "b.json"),
                      {"candidates": candidates, "cost": cost, "versions": fc.versions(["faster-whisper", "ctranslate2", "av", "numpy"])})
        print("film %s lines B done: %d passes, %.0f s wall" % (fid, passes, cost["wall_seconds"]))
        return 0  # a failed clip is recorded on its line; the merge counts it and exits non-zero
    b = fc.read_json(os.path.join(work, "b.json"), "no B part for film %s (run --part b first)" % fid)
    if a.part == "a":
        if not a.lid_dir:
            raise fc.KitError("--part a needs --lid-dir")
        with meter.scan:
            classifier = fc.Classifier(a.lid_dir)
        results = run_lines_a(classifier, b["candidates"], clip_dir, fc.load_clip, meter, log)
        cost = fc.part_cost("voxlingua107-ecapa", [meter.clips], len(results), fc.rss_kb(), load_wall_seconds=meter.scan.wall)
        fc.write_json(os.path.join(work, "a.json"),
                      {"results": results, "cost": cost, "versions": fc.versions(["torch", "torchaudio", "speechbrain", "numpy"])})
        failed = sum(1 for x in results.values() if "error" in x)
        print("film %s lines A done: %d clips, %d failed, %.0f s wall" % (fid, len(results), failed, cost["wall_seconds"]))
        return 0
    result = assemble(film, b, fc.read_json(os.path.join(work, "a.json"), "no A part for film %s (run --part a first)" % fid))
    fc.write_json(os.path.join(a.out_dir, "film-%s.lines.json" % fid), result)
    shutil.rmtree(work, ignore_errors=True)  # the decoded clips are the film's audio: gone once the result is written
    for line in result_lines(result):
        print(line)
    return 1 if result["errors"]["a"] or result["errors"]["b"] else 0


def cmd_summary(a):
    names = sorted(n for n in os.listdir(a.out_dir) if n.startswith("film-") and n.endswith(".lines.json")) if os.path.isdir(a.out_dir) else []
    for n in names:
        print("\n".join(result_lines(fc.read_json(os.path.join(a.out_dir, n), "lines result"))))
    return 0


def parser():
    ap = argparse.ArgumentParser(description="The forced-check kit's lines step (K1b-1).")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("lines")
    p.add_argument("--part", choices=("b", "a", "merge"), required=True)
    p.add_argument("--export", required=True)
    p.add_argument("--film-id", type=int)
    p.add_argument("--sidecar", type=int)
    p.add_argument("--out-dir", required=True)
    p.add_argument("--media-root")
    p.add_argument("--model-dir")
    p.add_argument("--lid-dir")
    p.add_argument("--pause-file")
    p = sub.add_parser("summary")
    p.add_argument("--out-dir", required=True)
    return ap


def main(argv=None):
    a = parser().parse_args(argv)
    if a.cmd == "lines" and (a.film_id is None) == (a.sidecar is None):
        print("give exactly one of --film-id and --sidecar", file=sys.stderr)
        return 2
    try:
        return cmd_lines(a) if a.cmd == "lines" else cmd_summary(a)
    except fc.KitError as e:
        print("forced-check: %s" % e, file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
