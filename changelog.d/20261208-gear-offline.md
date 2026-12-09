### Added — the offline gear and a jittery trace (gearing PR G5c)

The replay rig gains `scripts/replay/gear-offline.mjs` (the player's own gear and link estimate run over a journey's
`segments.json`, minute by minute, train rules unless `--home`, with each rung's Long and Mid W and B from its own downloads, refused inside a checkout), `--trace
jitter:<kbit/s>:<spread>` (one seeded figure a minute), and a `rigMs` stamp on each step of `curve.jsonl` from the
stand-in's clock. Replay tooling only; playback is unchanged.

`--film-left-s` is the film's length: the film left to play falls as it is watched, nothing is fetched past it, and the run ends when it has been watched.
