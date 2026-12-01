### Added — the home replay rides a journey: positions in time with the record, and a session that goes quiet

`scripts/replay/make-positions.mjs` turns a train-feed-logger log into the `--positions` file on the replay record's
clock and prints counts only. `--out-dir` gives a folder outside any checkout for the results of a run that follows a
journey (a run given `--positions` or `--map` must have one, and `scripts/replay/out/` keeps position-free results
only; `analyse.mjs` takes the folder as its second argument). `--session-expiry <minutes>`, with `--encoder`, models
the server's session that is deleted after ten quiet minutes and rebuilt by the next request, which restarts the
encoder and may be answered 503; the summary counts them. `--record` paces a run by a journey's own record (outside the checkout; its clock is never printed, and the 12 November spells are left out of its analysis). Nothing changes without the new options. The rig's manual
says how to run a journey with and without the look-ahead, and `SECURITY.md` rule 6 says the results stay outside.
