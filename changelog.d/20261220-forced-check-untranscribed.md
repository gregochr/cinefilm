### Fixed — the forced-check scan now flags speech that Whisper returned no segment for

`scripts/forcedcheck/forced_check.py` keeps the VAD speech intervals and turns every stretch of speech that no segment covers into a flagged, clip-passed `untranscribed` entry, so K-check (c) can see it; each window also records how many segments it returned and the model's own values. The plan notes the first workhorse run and that three hours a film is a guide. Owner-run tool only; nothing in the app changes.
