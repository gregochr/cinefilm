### Added — the replay rig logs and charts the buffer curve

The replay driver takes the buffer curve's steps from a page binding, `__cinefilmCurve`, which the player will call
once per 5 s step, and writes them to `curve.jsonl` in the run's folder (no file when none come). `analyse.mjs`
draws `chart.html` from it: film ahead, R, the stretches ahead, the ceiling, the rung, the bank state and the link
growth, in inline SVG with a hover readout. Nothing changes for a run whose player emits no steps.
