### Added — Storage for the subtitle drift check

A new table (`drift_check`) keeps the result of measuring a forced download against its film's speech map, and the
download gets three columns for the flag (`drift_k`, `drift_played_k`, and the owner's `drift` undo). Nothing writes or
reads them yet.
