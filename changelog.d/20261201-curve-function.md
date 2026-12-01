### Added — the buffer curve, groundwork

`frontend/src/player/bufferCurve.js` computes the film ahead the player must hold to meet every dead stretch and the highest rung that is safe for the next minute, with whether the bank is needed. Nothing calls it yet, so playback does not change.
