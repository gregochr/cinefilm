### Added — the gear's driver and memory (gearing PR G4a1-i)

`frontend/src/player/gearDriver.js` and `gearMemory.js`: the logic that puts the gear in the engine, without the
engine. Every 5 s the driver searches (`gear.js`) on the link estimate, each landed fragment asks the mix for the next
rung, and the result is written as hls.js's manual level and cap (the cap first, only what differs, never inside a write
of its own). It also reads a rung's cost and fragment length, watches the depth hls.js lowers and writes it back 600 s
after the last change. `gearMemory.js` is the playback's estimate, K and train flag. Nothing calls either yet, so
playback is unchanged; the wiring is G4a1-ii.
