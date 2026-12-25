### Fixed

- The runbook's Plan B restores a dump into a new, empty database and swaps it in only if the restore succeeded. The
  old command restored over the live database and failed part way once a later migration had added a table that
  refers to an older one. A test on PostgreSQL runs the runbook's own commands.
