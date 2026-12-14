### Changed — the replay rig reads and charts the short player buffer

The home replay rig can now run the app with the short player buffer turned on (`--short-buffer`, built apart from the ordinary build), and its reading of a run shows the record's three short-buffer figures, hls.js's depth over time and a depth panel in the curve chart, saying "not recorded" for a run that has none. A new `bars.mjs` judges a run against a held-upgrade-only run on the proof's bars. Nothing in the app changes.
