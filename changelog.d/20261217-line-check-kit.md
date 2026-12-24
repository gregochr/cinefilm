### Added — the line-check kit (K0), the proof's owner-run tool

`scripts/linecheck/run.sh` and `line_check.py` hear each line of a forced subtitle download in the film's own audio (the pinned `small` model, in the existing speech-map venv) and score how many lines are English speech, as the first step of the forced line-check plan. Read-only, run by hand on the server; nothing in the app changes.
