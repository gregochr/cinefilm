### Added — the gear in the engine, bank off (gearing PR G4a1-ii)

The engine can now take the level from the gear, behind a new internal `startHlsJs` option `levelRule: 'gear'` that
defaults to `'caps'` (today's rules), so playback is unchanged. Under the gear in Auto the driver (G4a1-i) writes
hls.js's manual level and cap at the manifest, at a step with nothing in flight, at a landing, on a seek and before a
media-error recovery. The step gate, the champagne ceiling, the floor hold and the re-bank are off under it, `fetched`
follows the fragment that loads rather than a bounce, the known stretches (kept through their minute after, in the
playback's memory) are told to the estimate, the gear's flight record ends with a restart, a recovery or another level's
playlist, a waiting video steps it, and the bank is not turned on. A pinned quality is untouched. The link estimate, K and the train flag now belong to the playback
(`useStream` holds them, resets them for another edition or quality and on Play again) and survive an engine rebuild;
`useStream` takes `onTrain`, the place answer.
It also carries the closed-loop settling tests of the driver (`gearDriver.settle200/480.test.js`, `gearLoop.js`): the train case settles to a band of about 255–316 s, and never goes under K.
