### Added — the replay paces a run's fragments and traces the floor hold

The home replay rig can pace its link second by second from a viewer run's segment log (`--fragments`), so that one slow fragment among fast ones is no longer lost in a minute's median. The rig writes the engine's floor hold events to `holds.jsonl`, and `analyse.mjs` lists every step down from 480p with the hold event just before it.
