### Added — the gear's R, the bank's need and the pinch (G2b, not wired in)

`gear.js` now works out R at the chosen rate: the film in hand needed at each moment to hold the keep through every
later dead stretch or slow spell and to reach the end target, with the forced loss left out (so a dead stretch and a
slow spell both give the keep plus what the link costs) and one fragment's wall time added as a margin. It is worked
backwards over the supply ahead, with the pinch (the earliest point whose keep or end target sets R now). From it come
the bank's need with its hysteresis (on above hls.js's depth, off after twelve steps in a row sixty seconds under it:
480 and 420, or 240 and 180 after a cut) and the front need at the next stretch. `evaluateRung` now also returns the
keep it used. Pure functions; nothing is wired into the player yet.
