### Added — the forced-check proof kit, K1a-1 (owner-run tools)

`scripts/forcedcheck/export.sh` (read-only, on the server) exports the films, sidecar cues and Shrek's K-check stretches; `run-mac.sh` and `forced_check.py` (on workhorse) scan whole films with Whisper large-v3 in faster-whisper's VAD-packed mode, flag segments, run a clip pass on each flagged one and print the K-check gates. The setup shared with the cost bench moved into `mac-lib.sh`; fasttext-predict joined the Mac lock file. Nothing in the app changes.
