### Changed — remembered film choices are kept per user

The edition last played, quality, audio track and subtitle choice now live in a new table keyed by user and film (V45).
Everything chosen so far is copied to the owner and nothing changes on screen. The edition a film opens on stays shared;
a second viewer's choice will not change it. The old columns are left in place, so the previous release still starts
and works after a rollback. Before deploying forward again, run the step in `operations.md` ("Roll back"): it carries
over choices only for films that had none. A change made during the rollback to an existing choice is not shown.
