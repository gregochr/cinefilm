### Changed — the quality cap falls one step at a time, and a long known stretch no longer holds it down

When the player's quality cap has to fall, it now drops one step and waits a minute before the next, unless little film is buffered, the film ahead is under what the next dead stretch needs, or the stretch is near, when it drops at once as before. The link figure used for the refill between dead stretches now leaves out fetches made inside a known stretch, so a long stretch no longer keeps the cap at the lowest quality after the link is back.
