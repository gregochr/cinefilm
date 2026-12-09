### Added — the gear's driver and memory (gearing PR G4a1-i)

`frontend/src/player/gearDriver.js` and `gearMemory.js`: the logic that puts the gear in the engine, without the
engine. Every 5 s the driver searches (`gear.js`) on the link estimate, each landed fragment asks the mix for the next
rung, and the result is written as hls.js's manual level and cap (the cap first, only what differs, never inside a write
of its own). It also reads a rung's cost and fragment length, watches the depth hls.js lowers and writes it back 600 s
after the last change. `gearMemory.js` is the playback's estimate, K and train flag. Nothing calls either yet, so
playback is unchanged; the wiring is G4a1-ii.

Also in `gear.js`, the search is about 25 times cheaper (a binary search for the lowest path, the lowest rung simulated
once, 10 bisections of the share instead of 24; the plans are unchanged): one step on the train rig went from a median
of 16 ms to under 1 ms. A landing after 5 s searches too, so a stalled video does not play on a stale plan.
The closed-loop settling tests and their rig (`gearLoop.js`) come with the wiring (G4a1-ii), to keep this PR small.
