### Added — the forced-check scoring step: runs, line verdicts and candidate scores from the saved results

`run-mac.sh score` reads a film's saved scan, confirm and lines results and works out, with no model, audio or network, the foreign and doubtful runs, each line's verdict, and per candidate its counts, coverage, uncovered foreign runs and best offset, and writes `film-<id>.score.json`. The bars can be changed from a file. No verdict on a film yet. Owner-run tool only; nothing in the app changes.
