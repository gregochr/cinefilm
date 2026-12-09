"""Speech map of one film's soundtrack: the drift check's `tiny` map, made inside the production image.

    speech_map.py --media <file> --model-dir <dir>

Writes the map as JSON to stdout, diagnostics to stderr; exit 0 on success, non-zero on failure. It reads only the
file it is given (and the model directory): no network, no writes.

Pipeline (the same as the measurement kit's, unchanged): PyAV decodes the chosen audio stream to mono 16 kHz int16
held in memory (never on disk) -> Silero VAD in 10-minute windows (VadOptions min_silence 250 ms, speech_pad 30 ms)
-> per stretch of 1 s or more: p(en) from the model's language detection on the stretch's first 30 s, and the
no-speech probability from ctranslate2 generate(). Windows have fresh Silero state, so stretches touching a window
edge are merged back (merge_stretches).

Needs faster-whisper==1.2.1, ctranslate2, av and numpy (scripts/speechmap/requirements.lock). The heavy imports are
lazy so the pure helpers are testable on plain python3 (scripts/test/speechmap/).
"""
import argparse
import json
import os
import sys
import time

FRAME = 512
SR = 16000
WINDOW = 18750 * FRAME  # 10 min, a multiple of the Silero frame
MODEL = "tiny"
MIN_STRETCH_MS = 1000
LANGUAGE_AUDIO_MS = 30000
SETTINGS = {"vad": {"min_silence_duration_ms": 250, "speech_pad_ms": 30}, "compute_type": "int8",
            "cpu_threads": 1, "num_workers": 1, "language_audio": "first 30 s of the stretch"}


def choose_stream(streams):
    """streams: [{index, language, title, disposition(int or None)}]. The default-disposition audio stream, else the
    first; commentary / descriptive tracks are skipped by disposition (comment 8, visual impaired 256) or title."""
    def bad(s):
        d = s.get("disposition")
        t = (s.get("title") or "").lower()
        return bool(d is not None and d & (8 | 256)) or any(w in t for w in ("commentary", "descriptive", "audio description"))
    ok = [s for s in streams if not bad(s)] or streams
    dflt = [s for s in ok if s.get("disposition") is not None and s["disposition"] & 1]
    return (dflt or ok)[0]


def merge_stretches(stretches, gap_ms=250):
    """Merge neighbours closer than gap_ms (window seams); vad_p is the frame-weighted mean. Dicts carry 'frames'."""
    out = []
    for s in sorted(stretches, key=lambda x: x["start_ms"]):
        if out and s["start_ms"] - out[-1]["end_ms"] <= gap_ms:
            p = out[-1]
            n = p["frames"] + s["frames"]
            if p["vad_p"] is not None and s["vad_p"] is not None and n:
                p["vad_p"] = (p["vad_p"] * p["frames"] + s["vad_p"] * s["frames"]) / n
            p["end_ms"] = max(p["end_ms"], s["end_ms"])
            p["frames"] = n
        else:
            out.append(dict(s))
    return out


def window_starts(n_samples):
    """First sample of each 10-minute VAD window over n_samples samples."""
    return list(range(0, n_samples, WINDOW))


def stretch_audio_bounds(start_ms, end_ms):
    """(first, last_exclusive) sample of the audio the language probe hears: the stretch's first 30 s."""
    return start_ms * SR // 1000, min(end_ms, start_ms + LANGUAGE_AUDIO_MS) * SR // 1000


def needs_language(start_ms, end_ms):
    """Stretches shorter than 1 s keep a null p_en and no_speech_p."""
    return end_ms - start_ms >= MIN_STRETCH_MS


def assemble_map(stretches, stream, streams, notes, versions, wall_seconds, cpu_seconds, decode_wall_seconds,
                 peak_rss_kb, bytes_decoded):
    """The map's JSON object: the kit's field names, model "tiny"."""
    return {"model": MODEL, "stream": stream, "audio_streams": streams, "stream_index": stream["index"],
            "stream_language": stream.get("language"), "audio_stream": stream, "stretches": stretches,
            "notes": notes, "versions": versions, "settings": SETTINGS, "wall_seconds": wall_seconds,
            "cpu_seconds": cpu_seconds, "decode_wall_seconds": decode_wall_seconds, "peak_rss_kb": peak_rss_kb,
            "bytes_decoded": bytes_decoded}


def decode(path, np):
    import av
    c = av.open(path)
    infos = []
    for s in c.streams.audio:
        d = getattr(s, "disposition", None)
        infos.append({"index": s.index, "language": s.metadata.get("language"), "title": s.metadata.get("title"),
                      "disposition": int(d) if d is not None else None})
    if not infos:
        raise RuntimeError("no audio stream in %s" % path)
    ch = choose_stream(infos)
    rs = av.AudioResampler(format="s16", layout="mono", rate=SR)
    buf = bytearray()

    def take(frames):
        if frames is None:
            return
        for f in frames if isinstance(frames, (list, tuple)) else [frames]:
            buf.extend(f.to_ndarray().tobytes())
    for frame in c.decode(c.streams[ch["index"]]):
        take(rs.resample(frame))
    take(rs.resample(None))
    c.close()
    return np.frombuffer(buf, dtype=np.int16), ch, infos


def vad_pass(pcm, np, notes):
    from faster_whisper.vad import VadOptions, get_speech_timestamps, get_vad_model
    opts = VadOptions(min_silence_duration_ms=250, speech_pad_ms=30)
    model = get_vad_model()
    found = []
    for w0 in window_starts(len(pcm)):
        a = pcm[w0:w0 + WINDOW].astype(np.float32) / 32768.0
        ts = get_speech_timestamps(a, opts, sampling_rate=SR)
        probs = None
        try:
            padded = np.pad(a, (0, (-len(a)) % FRAME))
            probs = np.asarray(model(padded), dtype=np.float32).reshape(-1)
            if abs(len(probs) - len(padded) // FRAME) > 1:
                notes.append("silero frame count %d != %d: vad_p null" % (len(probs), len(padded) // FRAME))
                probs = None
        except Exception as e:  # API differs: record null, say why
            notes.append("silero per-frame probabilities failed (%r): vad_p null" % (e,))
        for t in ts:
            s, e = t["start"] + w0, t["end"] + w0
            fr = None
            vp = None
            if probs is not None:
                seg = probs[t["start"] // FRAME:-(-t["end"] // FRAME)]
                fr = len(seg)
                vp = float(seg.mean()) if fr else None
            found.append({"start_ms": int(s * 1000 // SR), "end_ms": int(e * 1000 // SR), "vad_p": vp,
                          "frames": fr or 0})
    out = merge_stretches(found)
    for s in out:
        s.pop("frames", None)
    return out


class Language:
    def __init__(self, model_dir, np):
        from faster_whisper import WhisperModel
        self.np = np
        self.model = WhisperModel(model_dir, device="cpu", compute_type="int8", cpu_threads=1, num_workers=1)
        try:
            from faster_whisper.audio import pad_or_trim
            self.pad = pad_or_trim
        except Exception:
            self.pad = lambda x, length=3000: np.pad(x[:, :length], ((0, 0), (0, max(0, length - x.shape[1]))))
        self.nsp_ok = True
        self.notes = []

    def analyse(self, a):
        """(p_en, no_speech_p) of one stretch's audio (float32): features once, the encoder ONCE (WhisperModel.encode),
        then ctranslate2 detect_language and generate on that encoder output, as faster-whisper's own
        detect_language and transcribe do. no_speech_p is None (and a note kept) if generate fails."""
        feats = self.model.feature_extractor(a)
        enc = self.model.encode(self.pad(feats[:, :3000], 3000))
        top = self.model.model.detect_language(enc)[0]
        p_en = float(dict((t[2:-2], p) for t, p in top).get("en", 0.0))
        nsp = None
        if self.nsp_ok:
            try:
                sot = self.model.hf_tokenizer.token_to_id("<|startoftranscript|>")
                r = self.model.model.generate(enc, [[sot]], beam_size=1, max_length=2, return_no_speech_prob=True)
                nsp = float(r[0].no_speech_prob)
            except Exception as e:
                self.nsp_ok = False
                self.notes.append("no-speech probability unavailable (%r): recorded null" % (e,))
        return p_en, nsp


def build(media, model_dir):
    import resource
    import numpy as np
    t_wall, t_cpu = time.time(), time.process_time()
    notes = []
    pcm, ch, infos = decode(media, np)
    t_dec = time.time()
    lang = Language(model_dir, np)
    stretches = vad_pass(pcm, np, notes)
    for s in stretches:
        s["p_en"], s["no_speech_p"] = None, None
        if needs_language(s["start_ms"], s["end_ms"]):
            lo, hi = stretch_audio_bounds(s["start_ms"], s["end_ms"])
            s["p_en"], s["no_speech_p"] = lang.analyse(pcm[lo:hi].astype(np.float32) / 32768.0)
    import av
    import ctranslate2
    import faster_whisper
    versions = {"faster_whisper": faster_whisper.__version__, "ctranslate2": ctranslate2.__version__,
                "av": av.__version__, "numpy": np.__version__, "python": sys.version.split()[0]}
    return assemble_map(stretches, ch, infos, notes + lang.notes, versions, time.time() - t_wall,
                        time.process_time() - t_cpu, t_dec - t_wall,
                        resource.getrusage(resource.RUSAGE_SELF).ru_maxrss, int(pcm.nbytes))


def main(argv=None):
    ap = argparse.ArgumentParser(description="Speech map (tiny) of one media file: JSON on stdout.")
    ap.add_argument("--media", required=True, help="the media file to map (read only)")
    ap.add_argument("--model-dir", required=True, help="the faster-whisper tiny model directory")
    a = ap.parse_args(argv)
    try:
        m = build(a.media, a.model_dir)
    except Exception as e:
        print("speech map failed: %r" % (e,), file=sys.stderr)
        return 1
    json.dump(m, sys.stdout)
    sys.stdout.write("\n")
    print("%d stretches, %.0f s CPU, %.0f MB RSS" % (len(m["stretches"]), m["cpu_seconds"], m["peak_rss_kb"] / 1024),
          file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
