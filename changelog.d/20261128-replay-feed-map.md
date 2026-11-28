### Added — the replay rig gives the player a train to look ahead from

The home replay (`scripts/replay/`) can now run with `--away`, `--positions <file>` and `--map <file>`: the player takes
the run for one away from home, the train's own position feed answers from a list of timed fixes by the replay's clock
(over HTTPS, on a certificate the rig makes for that run and its throwaway Chrome alone trusts), and
`/api/journeys/link-map` answers the map given. Both files may live outside the checkout and are never copied into it;
the summary says only how many feed and map answers the player got. Without the flags nothing changes.
