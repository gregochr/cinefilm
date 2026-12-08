### Added — the gear's R, the bank's need and the pinch (G2b, not wired in)

`gear.js` now works out R at the chosen rate: the film in hand needed at each moment to keep the reserve through every
later dead stretch and to reach the end target, worked backwards over the supply ahead, with the pinch (the point that
sets R now). From it come the bank's need with its hysteresis (on above hls.js's depth, off after twelve steps in a
row sixty seconds under it: 480 and 420, or 240 and 180 after a cut) and the front need at the next stretch. Pure
functions; nothing is wired into the player yet.
