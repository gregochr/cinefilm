"""The forced-check cost bench: what one film costs the planned checker (forced-baseline-plan.md, Proof step 0).

    bench.py map     --media <file> --lid-dir <dir> --out <json> [--threads N]
    bench.py whisper --media <file> --map <json> --model NAME --model-dir <dir> --out <json> [--threads N]
    bench.py report  --in-dir <dir> --out-dir <dir>
    bench.py mac-report --server-out <dir> --out-dir <dir>

`map` is step A on one whole film: decode, Silero VAD, then the VoxLingua107 classifier on every 2 s window inside
speech. `whisper` is step B for one Whisper model, timed on 20 wide-net clips. `report` joins them with the database
export, projects the cost per film and for the library, and applies the gate. Diagnostics go to stderr; each step
writes one JSON file. `mac-report` is the report of bench-mac.sh (workhorse, native macOS): the server's map and cue numbers
with the Whisper results per model and thread count. The roots the paths must sit under (/media/, /work/) and the pause
file are the container's; BENCH_MEDIA_ROOT, BENCH_WORK_ROOT and BENCH_PAUSE_FILE replace them for a native run. Reads only the files it is given; the only writes are the JSON outputs. No network.

Runs in the deployed image's speech-map venv (faster-whisper, ctranslate2, av, numpy) with SpeechBrain and CPU torch
from bench-requirements.lock on PYTHONPATH. The heavy imports are lazy so the pure helpers are testable on plain python3
(scripts/test/forcedcheck/).
"""
import argparse
import json
import os
import random
import shutil
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
for _p in (HERE, os.path.join(HERE, "..", "linecheck"), os.path.join(HERE, "..", "speechmap"), "/app/speechmap"):
    if _p not in sys.path:
        sys.path.append(_p)

import line_check as lc  # noqa: E402  (the K0 checker: cue normalising, eligibility, decode and the Whisper passes)

SR = lc.SR
CHUNK_SAMPLES = 600 * SR            # 10 minutes of 16 kHz mono
WINDOW_MS = 2000
HOP_MS = 1000
MAX_CLIP_MS = 10000
WIDE_NET_P = 0.9
FALLBACK_P = 0.5
BATCH = 32                          # windows per classifier call
CLIPS = 20
OS_CAP = 3                          # film.os_candidates keeps the top three (and the best per cut tag)
SEED = 20261219
CPU_BUDGET_S = 2 * 3600             # the owner's budget: two hours of niced CPU per film
BACKFILL_MAX_DAYS = 90
MEDIA_ROOT = "/media/"
WORK_ROOT = "/work/"
PAUSE_FILE = "/work/out/.pause"


# ---- pure helpers ---------------------------------------------------------------------------------------------------

def speech_windows(stretches, chunk_ms, window_ms=WINDOW_MS, hop_ms=HOP_MS):
    """Start (ms) of the windows of window_ms over speech stretches [(start_ms, end_ms)] of a chunk chunk_ms long.
    Every stretch gets at least one: windows hop_ms apart wholly inside it, plus a last one ending exactly at its end;
    a stretch shorter than a window gets one centred on it. All are clamped to the chunk, so real audio is sliced."""
    last = max(0, chunk_ms - window_ms)
    out = set()
    for s, e in stretches:
        if e - s < window_ms:
            out.add(min(max(0, (s + e) // 2 - window_ms // 2), last))
            continue
        t = s
        while t + window_ms <= e:
            out.add(t)
            t += hop_ms
        out.add(e - window_ms)
    return sorted(w for w in out if w + window_ms <= chunk_ms)


def merge_windows(starts, window_ms=WINDOW_MS, max_clip_ms=MAX_CLIP_MS):
    """[(start_ms, end_ms)] clips of at most max_clip_ms: windows that overlap or touch are merged while the clip stays
    within the limit; a window that would make it longer starts the next clip."""
    clips = []
    for s in sorted(starts):
        e = s + window_ms
        if clips and s <= clips[-1][1] and e - clips[-1][0] <= max_clip_ms:
            clips[-1][1] = max(clips[-1][1], e)
        else:
            clips.append([s, e])
    return [(a, b) for a, b in clips]


def wide_net(windows, threshold):
    """The clips covering windows whose p(en) is below threshold. windows: [(start_ms, p_en)]."""
    return merge_windows([s for s, p in windows if p < threshold])


def english_label(labels):
    """The one label of the classifier's label encoder whose language code is 'en' ('en: English')."""
    found = [k for k in labels if str(k).split(":")[0].strip() == "en"]
    if len(found) != 1:
        raise RuntimeError("expected one English label, found %r" % (found,))
    return found[0]


def choose_clips(clips, windows, n=CLIPS, seed=SEED):
    """n wide-net clips picked with a fixed seed (all of them if fewer), in film order. A film with fewer than n clips
    is topped up with its least English windows so the cost of a pass is still measured. -> (clips, padded count)."""
    chosen = sorted(random.Random(seed).sample(clips, min(n, len(clips))))
    padded = 0
    if len(chosen) < n:
        for s, p in sorted(windows, key=lambda w: (w[1], w[0])):
            if len(chosen) >= n:
                break
            if all(s + WINDOW_MS <= a or s >= b for a, b in chosen):
                chosen.append((s, s + WINDOW_MS))
                padded += 1
        chosen.sort()
    return chosen, padded


def mean(xs):
    xs = list(xs)
    return sum(xs) / len(xs) if xs else 0.0


def count_eligible(srt_text, offset_ms=0):
    """Eligible cues of one forced file as the checker counts them (K0's normalise and is_eligible; times as served)."""
    n = 0
    for c in lc.parse_srt(srt_text, offset_ms):
        if lc.is_eligible(lc.normalise(c["text"]), c["start_ms"], c["end_ms"]):
            n += 1
    return n


def project(map_cpu_s, wide_clips, mean_cues, mean_os, cpu_per_pass, films):
    """The cost of one film and of the library for one model. passes = wide-net clips + mean eligible cues x
    max(1, mean OpenSubtitles candidates). Gate: at most two hours of CPU per film and a backfill of at most 90 days of
    one process round the clock."""
    passes = wide_clips + mean_cues * max(1.0, mean_os)
    film_s = map_cpu_s + passes * cpu_per_pass
    backfill_h = film_s * films / 3600.0
    days = backfill_h / 24.0
    return {"wide_net_clips": wide_clips, "mean_eligible_cues": mean_cues, "mean_os_candidates": mean_os,
            "passes_per_film": passes, "cpu_seconds_per_pass": cpu_per_pass, "map_cpu_seconds": map_cpu_s,
            "cpu_seconds_per_film": film_s, "cpu_hours_per_film": film_s / 3600.0, "films": films,
            "backfill_cpu_hours": backfill_h, "backfill_days": days,
            "gate": "PASS" if film_s <= CPU_BUDGET_S and days <= BACKFILL_MAX_DAYS else "FAIL"}


def cpu_now():
    """CPU seconds of this process (all threads) and its finished children."""
    import resource
    c = resource.getrusage(resource.RUSAGE_CHILDREN)
    return time.process_time() + c.ru_utime + c.ru_stime


class Phase:
    """Accumulates CPU and wall seconds over the `with` blocks it wraps (the pause waits are kept outside them)."""

    def __init__(self):
        self.cpu = self.wall = 0.0

    def __enter__(self):
        self._c, self._w = cpu_now(), time.time()
        return self

    def __exit__(self, *exc):
        self.cpu += cpu_now() - self._c
        self.wall += time.time() - self._w
        return False

    def as_dict(self):
        return {"cpu_seconds": self.cpu, "wall_seconds": self.wall}


class Pauser:
    """Waits while the driver's watcher has left the pause file (an ffmpeg runs in the app container). The file, the
    sleep and the clock are parameters so the logic is testable."""

    def __init__(self, exists=lambda: os.path.exists(os.environ.get("BENCH_PAUSE_FILE") or PAUSE_FILE), sleep=time.sleep, clock=time.time, poll=10):
        self.exists, self.sleep, self.clock, self.poll = exists, sleep, clock, poll
        self.paused = 0.0

    def wait(self):
        t0 = self.clock()
        while self.exists():
            self.sleep(self.poll)
        self.paused += self.clock() - t0


def cgroup_peak_bytes():
    for p in ("/sys/fs/cgroup/memory.peak", "/sys/fs/cgroup/memory/memory.max_usage_in_bytes"):
        try:
            with open(p) as f:
                return int(f.read().strip())
        except (OSError, ValueError):
            continue
    return None


def peak_rss_kb(ru_maxrss, platform=sys.platform):
    """ru_maxrss is in kilobytes on Linux and in bytes on macOS."""
    return ru_maxrss // 1024 if platform == "darwin" else ru_maxrss


def environment():
    import resource
    env = {"cpu_count": os.cpu_count(), "peak_rss_kb": peak_rss_kb(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss),
           "cgroup_peak_bytes": cgroup_peak_bytes(), "python": sys.version.split()[0]}
    try:
        env["nproc"] = len(os.sched_getaffinity(0))
    except AttributeError:
        env["nproc"] = None
    try:
        with open("/sys/fs/cgroup/cpu.max") as f:
            env["cgroup_cpu_max"] = f.read().strip()
    except OSError:
        env["cgroup_cpu_max"] = None
    return env


# ---- step A: map -----------------------------------------------------------------------------------------------------

def open_audio(media):
    import av
    from speech_map import choose_stream
    c = av.open(media)
    infos = [{"index": s.index, "language": s.metadata.get("language"), "title": s.metadata.get("title"),
              "disposition": int(s.disposition) if getattr(s, "disposition", None) is not None else None}
             for s in c.streams.audio]
    if not infos:
        raise RuntimeError("no audio stream in %s" % media)
    return c, choose_stream(infos)


def iter_chunks(c, ch, np):
    """The chosen stream as mono 16 kHz int16 arrays of at most 10 minutes: the film is never held whole."""
    import av
    rs = av.AudioResampler(format="s16", layout="mono", rate=SR)
    buf = bytearray()
    size = CHUNK_SAMPLES * 2
    for frame in c.decode(c.streams[ch["index"]]):
        out = rs.resample(frame)
        for r in out if isinstance(out, (list, tuple)) else [out]:
            if r is not None:
                buf.extend(r.to_ndarray().tobytes())
        while len(buf) >= size:
            yield np.frombuffer(bytes(buf[:size]), dtype=np.int16)
            del buf[:size]
    tail = rs.resample(None)
    for r in tail if isinstance(tail, (list, tuple)) else [tail]:
        if r is not None:
            buf.extend(r.to_ndarray().tobytes())
    if buf:
        yield np.frombuffer(bytes(buf), dtype=np.int16)


def vad_stretches(a):
    """Speech stretches (start_ms, end_ms) of one float32 chunk: Silero through faster-whisper, as speech_map.py."""
    from faster_whisper.vad import VadOptions, get_speech_timestamps
    ts = get_speech_timestamps(a, VadOptions(min_silence_duration_ms=250, speech_pad_ms=30), sampling_rate=SR)
    return [(int(t["start"] * 1000 // SR), int(t["end"] * 1000 // SR)) for t in ts]


def load_classifier(lid_dir, threads):
    """A, loaded through a savedir of this load's own, removed afterwards. SpeechBrain's fetch() unlinks and then re-creates
    each file there, so two runs linking into one savedir can fail each other with FileExistsError, and it reuses any file it finds.
    COPY, not the default SYMLINK, so the model directory is never linked to. The empty custom.py is for COPY: the model has
    none, and fetch() then raises FileNotFoundError, not the ValueError from_hparams ignores; a file already there is kept."""
    import torch
    from speechbrain.inference.classifiers import EncoderClassifier
    from speechbrain.utils.fetching import LocalStrategy
    torch.set_num_threads(threads)
    savedir = tempfile.mkdtemp(prefix="lid-savedir-", dir=os.path.dirname(lid_dir.rstrip("/")) or ".")
    try:
        with open(os.path.join(savedir, "custom.py"), "w", encoding="utf-8"):
            pass
        clf = EncoderClassifier.from_hparams(
            source=lid_dir, savedir=savedir, overrides={"pretrained_path": lid_dir},
            run_opts={"device": "cpu"}, local_strategy=LocalStrategy.COPY)
    finally:
        shutil.rmtree(savedir, ignore_errors=True)
    label = english_label(clf.hparams.label_encoder.lab2ind)
    return clf, label, clf.hparams.label_encoder.lab2ind[label]


def classify(clf, en_index, np, chunk_f32, starts_ms):
    """p(en) of each 2 s window of the chunk, in batches."""
    import torch
    out = []
    for i in range(0, len(starts_ms), BATCH):
        part = starts_ms[i:i + BATCH]
        wav = torch.from_numpy(np.stack([chunk_f32[s * SR // 1000:s * SR // 1000 + WINDOW_MS * SR // 1000]
                                         for s in part]))
        with torch.inference_mode():
            log_p = clf.classify_batch(wav)[0]
        out.extend(float(x) for x in log_p.exp()[:, en_index].reshape(-1).tolist())
    return out


def run_map(media, lid_dir, threads, pauser):
    import numpy as np
    t_wall, t_cpu = time.time(), cpu_now()
    dec, a_ph, load = Phase(), Phase(), Phase()
    with load:
        clf, label, en_index = load_classifier(lid_dir, threads)
    print("English label: %r (index %d)" % (label, en_index), file=sys.stderr)
    c, ch = open_audio(media)
    it = iter_chunks(c, ch, np)
    windows, stretches_n, speech_ms, chunks = [], 0, 0, 0
    while True:
        pauser.wait()
        with dec:
            chunk = next(it, None)
            if chunk is None:
                break
            f32 = chunk.astype(np.float32) / 32768.0
            stretches = vad_stretches(f32)
        base = chunks * (CHUNK_SAMPLES * 1000 // SR)
        starts = speech_windows(stretches, len(chunk) * 1000 // SR)
        probs = []
        for i in range(0, len(starts), BATCH * 4):
            pauser.wait()
            with a_ph:
                probs.extend(classify(clf, en_index, np, f32, starts[i:i + BATCH * 4]))
        windows.extend([base + s, p] for s, p in zip(starts, probs))
        stretches_n += len(stretches)
        speech_ms += sum(e - s for s, e in stretches)
        chunks += 1
        print("chunk %d: %d stretches, %d windows" % (chunks, len(stretches), len(starts)), file=sys.stderr)
    c.close()
    clips = wide_net(windows, WIDE_NET_P)
    return {"stream": ch, "english_label": label, "english_index": en_index, "threads": threads, "chunks": chunks,
            "vad_stretches": stretches_n, "speech_seconds": speech_ms / 1000.0, "speech_windows": len(windows),
            "windows": windows, "wide_net": {"threshold": WIDE_NET_P, "windows": sum(1 for _, p in windows if p < WIDE_NET_P),
                                             "clips": clips},
            "decode_vad": dec.as_dict(), "lid_load": load.as_dict(), "a": a_ph.as_dict(),
            "total_cpu_seconds": cpu_now() - t_cpu, "total_wall_seconds": time.time() - t_wall - pauser.paused,
            "paused_seconds": pauser.paused, "env": environment()}


# ---- step B: one Whisper model ---------------------------------------------------------------------------------------

def run_whisper(media, map_result, name, model_dir, threads, pauser):
    import numpy  # noqa: F401  (fail early when the venv is wrong)
    clips, padded = choose_clips([tuple(c) for c in map_result["wide_net"]["clips"]],
                                 [tuple(w) for w in map_result["windows"]])
    if not clips:
        raise RuntimeError("the map has no windows to time")
    t_wall = time.time()
    load = Phase()
    with load:
        kit = lc.Kit(media, model_dir, cpu_threads=threads)
    rows = []
    for s, e in clips:
        pauser.wait()
        row = {"start_ms": s, "end_ms": e}
        try:
            d = Phase()
            with d:
                audio = kit.audio(s, e)
            p = Phase()
            with p:
                enc = kit.encode(audio)
                lang, prob = kit.language(enc)
                text = kit.transcribe(enc, lang)
            row.update(lang=lang, p=prob, chars=len(text), decode_cpu_seconds=d.cpu, cpu_seconds=p.cpu,
                       wall_seconds=p.wall, decode_wall_seconds=d.wall)
        except Exception as ex:
            row["error"] = str(ex) or repr(ex)
        rows.append(row)
        print("%d/%d %s" % (len(rows), len(clips), row.get("lang") or row.get("error")), file=sys.stderr)
    good = [r for r in rows if "error" not in r]
    if not good:
        raise RuntimeError("every timed clip failed")
    return {"model": name, "compute_type": "int8", "threads": threads, "load": load.as_dict(),
            "clips": rows, "padded_clips": padded, "errors": len(rows) - len(good),
            "mean_cpu_per_pass": mean(r["cpu_seconds"] for r in good),
            "mean_cpu_per_pass_with_decode": mean(r["cpu_seconds"] + r["decode_cpu_seconds"] for r in good),
            "mean_wall_per_pass_with_decode": mean(r["wall_seconds"] + r.get("decode_wall_seconds", 0.0) for r in good),
            "mean_cpu_per_pass_after_first": mean(r["cpu_seconds"] for r in good[1:]),
            "total_wall_seconds": time.time() - t_wall - pauser.paused, "paused_seconds": pauser.paused,
            "env": environment()}


# ---- report ----------------------------------------------------------------------------------------------------------

def read_jsonl(path):
    with open(path, encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def read_int_lines(path):
    with open(path, encoding="utf-8") as f:
        return [int(line) for line in f if line.strip()]


def corrected_candidates(os_lengths, cap=OS_CAP):
    """Mean candidates per film that has any. The stored list is capped (top three plus the best per cut tag), so a film
    at or over the cap counts as at least twice the cap (the plan's G-cost); the others keep their length."""
    return mean(max(n, 2 * cap) if n >= cap else n for n in os_lengths)


def cue_stats(forced, os_lengths, films):
    """forced: [{offset_ms, cues_text}], os_lengths: array lengths, films: library film count."""
    counts = [count_eligible(r["cues_text"], r.get("offset_ms") or 0) for r in forced]
    return {"forced_files": len(counts), "eligible_total": sum(counts), "mean_eligible_cues": mean(counts),
            "films_with_candidates": len(os_lengths), "films_at_cap": sum(1 for n in os_lengths if n >= OS_CAP),
            "mean_os_candidates_raw": mean(os_lengths), "mean_os_candidates": corrected_candidates(os_lengths),
            "library_films": films}


def projections(map_result, models, cues):
    """{ 'wide_net_0.9': {model: projection}, 'fallback_0.5': {...} }; a model with no result maps to its failure."""
    windows = [tuple(w) for w in map_result["windows"]]
    map_cpu = map_result["decode_vad"]["cpu_seconds"] + map_result["a"]["cpu_seconds"]
    nets = {"wide_net_%g" % WIDE_NET_P: len(map_result["wide_net"]["clips"]),
            "fallback_%g" % FALLBACK_P: len(wide_net(windows, FALLBACK_P))}
    out = {}
    for key, n in nets.items():
        out[key] = {}
        for name, m in models.items():
            if "mean_cpu_per_pass" not in m:
                out[key][name] = {"gate": "NO RESULT", "failure": m}
                continue
            out[key][name] = project(map_cpu, n, cues["mean_eligible_cues"], cues["mean_os_candidates"],
                                     m.get("mean_cpu_per_pass_with_decode", m["mean_cpu_per_pass"]), cues["library_films"])
    return out


def summary_text(result):
    lines = []
    m = result["map"]
    lines.append("Map (Shrek): %d speech windows, %d wide-net windows (p(en) < %g) in %d clips; decode+VAD %.0f CPU s, "
                 "A %.0f CPU s (wall %.0f s, %.0f s paused)" % (
                     m["speech_windows"], m["wide_net"]["windows"], WIDE_NET_P, len(m["wide_net"]["clips"]),
                     m["decode_vad"]["cpu_seconds"], m["a"]["cpu_seconds"],
                     m["decode_vad"]["wall_seconds"] + m["a"]["wall_seconds"], m["paused_seconds"]))
    c = result["cues"]
    lines.append("Cues: %.1f eligible per forced file (%d files), %.2f stored OpenSubtitles candidates per film that has any "
                 "(%d films, %d at the cap of %d), %.2f corrected (capped films counted as at least %d), %d films in the library" % (
                     c["mean_eligible_cues"], c["forced_files"], c["mean_os_candidates_raw"], c["films_with_candidates"],
                     c["films_at_cap"], OS_CAP, c["mean_os_candidates"], 2 * OS_CAP, c["library_films"]))
    for name, w in result["whisper"].items():
        if "mean_cpu_per_pass" in w:
            lines.append("%s: %.1f CPU s per pass with its decode (pass alone %.1f; %d clips, %d errors), load %.0f CPU s, peak RSS %.0f MB, cgroup peak "
                         "%s, nproc %s, threads %d" % (
                             name, w.get("mean_cpu_per_pass_with_decode", w["mean_cpu_per_pass"]), w["mean_cpu_per_pass"], len(w["clips"]), w["errors"], w["load"]["cpu_seconds"],
                             w["env"]["peak_rss_kb"] / 1024.0,
                             "%.0f MB" % (w["env"]["cgroup_peak_bytes"] / 1048576.0)
                             if w["env"]["cgroup_peak_bytes"] else "unknown", w["env"]["nproc"], w["threads"]))
        else:
            lines.append("%s: no result (%s)" % (name, json.dumps(w)))
    for net, by_model in result["projection"].items():
        lines.append("%s:" % net)
        for name, p in by_model.items():
            if p["gate"] == "NO RESULT":
                lines.append("  %-9s NO RESULT" % name)
                continue
            lines.append("  %-9s %s: %.0f passes/film, %.2f CPU h/film (limit 2), backfill %.0f CPU h = %.0f days "
                         "(limit %d)" % (name, p["gate"], p["passes_per_film"], p["cpu_hours_per_film"],
                                         p["backfill_cpu_hours"], p["backfill_days"], BACKFILL_MAX_DAYS))
    return "\n".join(lines)


def run_report(in_dir, out_dir):
    with open(os.path.join(out_dir, "map.json"), encoding="utf-8") as f:
        map_result = json.load(f)
    models = {}
    for name in ("large-v3", "turbo"):
        p = os.path.join(out_dir, "whisper-%s.json" % name)
        failed = os.path.join(out_dir, "whisper-%s.failed" % name)
        if os.path.exists(p):
            with open(p, encoding="utf-8") as f:
                models[name] = json.load(f)
        elif os.path.exists(failed):
            with open(failed, encoding="utf-8") as f:
                models[name] = {"model": name, "failed": f.read().strip()}
    cues = cue_stats(read_jsonl(os.path.join(in_dir, "forced.jsonl")), read_int_lines(os.path.join(in_dir, "os.txt")),
                     read_int_lines(os.path.join(in_dir, "films.txt"))[0])
    result = {"version": 1, "map": map_result, "whisper": models, "cues": cues,
              "projection": projections(map_result, models, cues)}
    with open(os.path.join(out_dir, "bench.json"), "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False)
    print(summary_text(result))
    return 0


# ---- the macOS report (bench-mac.sh on workhorse) ---------------------------------------------------------------------

MAC_MODELS = ("large-v3", "turbo")
MAC_THREADS = (2, 4)
BACKFILL_THREADS = 4


def cue_clips_only(cues, cpu_per_pass, wall_per_pass):
    """The cheapest design: only the cue clips, no wide net and so no map. passes = mean eligible cues per forced file
    x the corrected candidates per film that has any; backfill over the films that have candidates, one process."""
    passes = cues["mean_eligible_cues"] * max(1.0, cues["mean_os_candidates"])
    films = cues["films_with_candidates"]
    return {"passes_per_film": passes, "cpu_hours_per_film": passes * cpu_per_pass / 3600.0,
            "wall_hours_per_film": passes * wall_per_pass / 3600.0, "films": films,
            "backfill_wall_days": passes * wall_per_pass * films / 86400.0}


def mac_rows(map_result, results, cues):
    """One row per (model, threads) in MAC_MODELS x MAC_THREADS order. results: {(model, threads): whisper result, or
    {"failed": text}}. Each row holds the per-pass numbers, the server-map projection and the cue-clips-only one."""
    map_cpu = map_result["decode_vad"]["cpu_seconds"] + map_result["a"]["cpu_seconds"]
    clips = len(map_result["wide_net"]["clips"])
    rows = []
    for name in MAC_MODELS:
        for threads in MAC_THREADS:
            r = results.get((name, threads))
            if r is None or "mean_cpu_per_pass" not in r:
                rows.append({"model": name, "threads": threads, "gate": "NO RESULT", "failure": r})
                continue
            cpu = r.get("mean_cpu_per_pass_with_decode", r["mean_cpu_per_pass"])
            wall = r.get("mean_wall_per_pass_with_decode", 0.0)
            rows.append({"model": name, "threads": threads, "cpu_per_pass": cpu, "wall_per_pass": wall,
                         "peak_rss_mb": r["env"]["peak_rss_kb"] / 1024.0,
                         "wide_net": project(map_cpu, clips, cues["mean_eligible_cues"], cues["mean_os_candidates"],
                                             cpu, cues["library_films"]),
                         "cue_only": cue_clips_only(cues, cpu, wall)})
    return rows


def mac_summary_text(rows, cues):
    lines = ["workhorse (native macOS), Whisper int8, %d clips per run. The map cost is the server's (a cheap whole-film "
             "filter is to be redesigned)." % CLIPS]
    for r in rows:
        head = "%-8s %d threads:" % (r["model"], r["threads"])
        if r.get("gate") == "NO RESULT":
            lines.append("%s NO RESULT (%s)" % (head, json.dumps(r["failure"])))
            continue
        w, c = r["wide_net"], r["cue_only"]
        lines.append("%s %.1f CPU s and %.1f wall s per pass with decode, peak RSS %.0f MB" % (
            head, r["cpu_per_pass"], r["wall_per_pass"], r["peak_rss_mb"]))
        lines.append("    wide net + cues: %s, %.0f passes/film, %.2f CPU h/film (limit 2), backfill %.0f CPU h = %.0f days "
                     "(limit %d)" % (w["gate"], w["passes_per_film"], w["cpu_hours_per_film"], w["backfill_cpu_hours"],
                                     w["backfill_days"], BACKFILL_MAX_DAYS))
        lines.append("    cue clips only: %.1f passes/film, %.2f CPU h and %.2f wall h per film; %d films with candidates, "
                     "one process: %.1f days wall%s" % (
                         c["passes_per_film"], c["cpu_hours_per_film"], c["wall_hours_per_film"], c["films"],
                         c["backfill_wall_days"], " (the 4-thread figure)" if r["threads"] == BACKFILL_THREADS else ""))
    return "\n".join(lines)


def run_mac_report(server_out, out_dir):
    with open(os.path.join(server_out, "map.json"), encoding="utf-8") as f:
        map_result = json.load(f)
    with open(os.path.join(server_out, "bench.json"), encoding="utf-8") as f:
        cues = json.load(f)["cues"]
    results = {}
    for name in MAC_MODELS:
        for threads in MAC_THREADS:
            stem = os.path.join(out_dir, "whisper-%s-t%d" % (name, threads))
            for ext in (".json", ".failed"):
                if os.path.exists(stem + ext):
                    with open(stem + ext, encoding="utf-8") as f:
                        text = f.read()
                    results[(name, threads)] = json.loads(text) if ext == ".json" else {"failed": text.strip()}
                    break
    rows = mac_rows(map_result, results, cues)
    with open(os.path.join(out_dir, "bench-mac.json"), "w", encoding="utf-8") as f:
        json.dump({"version": 1, "rows": rows, "cues": cues}, f, ensure_ascii=False)
    print(mac_summary_text(rows, cues))
    return 0


# ---- main ------------------------------------------------------------------------------------------------------------

def main(argv=None, media_root=MEDIA_ROOT, work_root=WORK_ROOT, pauser=None):
    ap = argparse.ArgumentParser(description="The forced-check cost bench.")
    sub = ap.add_subparsers(dest="cmd", required=True)
    m = sub.add_parser("map")
    m.add_argument("--media", required=True)
    m.add_argument("--lid-dir", required=True)
    m.add_argument("--out", required=True)
    m.add_argument("--threads", type=int, default=2)
    w = sub.add_parser("whisper")
    w.add_argument("--media", required=True)
    w.add_argument("--map", required=True)
    w.add_argument("--model", required=True)
    w.add_argument("--model-dir", required=True)
    w.add_argument("--out", required=True)
    w.add_argument("--threads", type=int, default=2)
    r = sub.add_parser("report")
    r.add_argument("--in-dir", required=True)
    r.add_argument("--out-dir", required=True)
    k = sub.add_parser("mac-report")
    k.add_argument("--server-out", required=True)
    k.add_argument("--out-dir", required=True)
    a = ap.parse_args(argv)
    media_root = os.environ.get("BENCH_MEDIA_ROOT") or media_root
    work_root = os.environ.get("BENCH_WORK_ROOT") or work_root
    pauser = pauser or Pauser()
    try:
        if a.cmd == "report":
            in_dir, out_dir = lc.under(a.in_dir, work_root), lc.under(a.out_dir, work_root)
            if not in_dir or not out_dir:
                raise ValueError("--in-dir and --out-dir must be under %s" % work_root)
            return run_report(in_dir, out_dir)
        if a.cmd == "mac-report":
            so, od = lc.under(a.server_out, work_root), lc.under(a.out_dir, work_root)
            if not so or not od:
                raise ValueError("--server-out and --out-dir must be under %s" % work_root)
            return run_mac_report(so, od)
        media = lc.under(a.media, media_root)
        out = lc.under(a.out, work_root)
        if not media or not out:
            raise ValueError("the media must be under %s and every other path under %s" % (media_root, work_root))
        if a.cmd == "map":
            lid = lc.under(a.lid_dir, work_root)
            if not lid:
                raise ValueError("--lid-dir must be under %s" % work_root)
            result = run_map(media, lid, a.threads, pauser)
        else:
            mp, md = lc.under(a.map, work_root), lc.under(a.model_dir, work_root)
            if not mp or not md:
                raise ValueError("--map and --model-dir must be under %s" % work_root)
            with open(mp, encoding="utf-8") as f:
                result = run_whisper(media, json.load(f), a.model, md, a.threads, pauser)
    except Exception as e:
        print("bench %s failed: %r" % (a.cmd, e), file=sys.stderr)
        return 1
    with open(out, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False)
    print("wrote %s" % out, file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
