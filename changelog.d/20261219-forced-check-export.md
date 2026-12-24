### Added — the forced-check export, and the shared Mac setup (owner-run tools)

`scripts/forcedcheck/export.sh` (read-only, on the server) exports the films, sidecar cues and Shrek's K-check stretches for the proof kit. The setup that `bench-mac.sh` runs on workhorse moved into `mac-lib.sh`, which the kit's checker will share; the fastText language model fetch and its wheel were added. Nothing in the app changes.
