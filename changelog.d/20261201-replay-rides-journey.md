### Added — the home replay rides a journey: positions in time with the record, and a session that goes quiet

`scripts/replay/make-positions.mjs` turns a train-feed-logger log into the `--positions` file on the replay record's
clock and prints counts only. `--out-dir` gives a folder outside any checkout for the results of a run that follows a
journey (a run given `--positions` or `--map` must have one, and `scripts/replay/out/` keeps position-free results
only; `analyse.mjs` takes the folder as its second argument). `--session-expiry <minutes>`, with `--encoder`, models
the server's session that is deleted after ten quiet minutes and rebuilt by the next request, which restarts the
encoder and may be answered 503; the summary counts them. `--record` paces a run by a journey's own record (with `--ladder 2026-11-12` or `current`, naming the rungs' rates it was played on: the 240p floor of #123 changed the last) (outside the checkout; its clock is never printed, and the 12 November spells are left out of its analysis). With `--encoder`, a request sent while the link's rate is 0 now reaches the stand-in's server model only when the link is back, and never if the player gave it up (a real train's uplink is dead too): this also corrects 4a-1's encoder model, which counted restarts and 503s that a dead spell did not cause. Nothing else changes without the new options. The rig's manual
says how to run a journey with and without the look-ahead, and `SECURITY.md` rule 6 says the results stay outside.
