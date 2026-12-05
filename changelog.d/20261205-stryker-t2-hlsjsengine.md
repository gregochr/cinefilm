### Changed — tests for the hls.js engine's mutation survivors

The weekly Stryker run left 176 mutants alive in `hlsjsEngine.js`. Tests now pin what callers rely on (the first
sample after a new network, the level hls.js is held at, a seek that settles once, a re-bank refused by a straddling
fragment, a release that is no bypass), the dead `candidates` list and two redundant guards in the floor hold are
removed, and the mutants no input can tell apart are ignored with a written reason.
