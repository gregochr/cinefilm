### Fixed — release.sh no longer calls a good deploy failed when GitHub's API errors

During the v0.12.5 release `gh run watch` got an HTTP 500 from GitHub and the script reported the deploy as failed, though
every job had succeeded. A failed watch is now checked against the run's real state: a completed successful run is reported
as deployed, a completed unsuccessful one as failed, and a run that cannot be settled after three watches ends with a pointer
to `gh run view` and no claim either way.
