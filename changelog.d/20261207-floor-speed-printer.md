### Added — the floor-speed kit's command printer and reader

The owner-run speed proof for the 352-line floor gains its first two parts. A test-scope printer reads one CSV per film and writes, from the real command builder, a `plans.json` and one argument file per run (today, C and E, whole films and seeks); `scripts/floor-speed/read.mjs` reads the run times back and prints each run's mean speed, slowest 120 s window, first segment after a seek and the gate's verdict. Nothing changes in the server or the player.
