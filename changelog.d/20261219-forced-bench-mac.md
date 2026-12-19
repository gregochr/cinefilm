### Added — the forced-check bench for workhorse (macOS), an owner-run tool

`scripts/forcedcheck/bench-mac.sh` reruns the Whisper step of the forced-check cost bench natively on workhorse (Intel Mac, macOS 15, no Docker) after the server failed the gate: a pinned, hash-checked Python and wheel lock, the same pinned models one at a time, 20 of the server's clips at 2 and 4 threads, and a report with a cue-clips-only line and the wall-clock backfill. Everything is written under a configurable `--home` directory. The model pins now live in `bench-models.sh`, shared with `bench.sh`.
