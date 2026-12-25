### Changed — playback state is kept per user

Watch progress, the watched mark and Continue watching visibility now live in a new table keyed by user and edition
(V44). Everything recorded so far is copied to the owner and nothing changes on screen. The old table is left in place,
so the previous release still starts and works after a rollback. It misses what was watched since, and has stale
positions where editions were joined or edited since. Before deploying forward again, run the step in
`operations.md` ("Roll back"), or what was watched during the rollback is not shown.
