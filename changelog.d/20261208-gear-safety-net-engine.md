### Added — the safety net in the engine, bank off (gearing PR G4a2-ii)

`hlsjsEngine.js` gives the gear's driver its abandon (mark the attempt, abort the request, tell hls.js as its own
emergency switch does: IDLE and a tick, no retry), the attempt mark for the abort hls.js makes itself when no playlist is
held, the reconnect's `onRestart`, and `gearSnapshot()`. Under the gear only; the gear is still off by default
(`levelRule` is `'caps'`), so playback is unchanged.
