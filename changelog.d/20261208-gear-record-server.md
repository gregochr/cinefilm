### Added — the playback record can carry the gear's counters and its rate per minute

The playback health record now accepts two more optional totals, `safetyDrops` and `forcedSafety` (the gear's
safety-net entries, and those the plan had predicted), as whole numbers from 0 to 2,000,000,000, and an eighth figure
on each minute row: the minute's last rate estimate in kbit/s. A player that sends none of them is still accepted and
its record is stored as before. Nothing sends them yet; the player follows.
