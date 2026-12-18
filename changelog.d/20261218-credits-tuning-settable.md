### Changed — credits detection thresholds can be set for a replay

The credits detection's tuning values (the frame classifier, the motion tests and the finder's run limits) now live in
one record whose defaults are exactly version 2's, and the replay and explain tools take `--set NAME=VALUE` (repeatable)
to score a changed value on banked frames. The replay writes the values it used to `tuning.txt`. The product's
detection is unchanged.
