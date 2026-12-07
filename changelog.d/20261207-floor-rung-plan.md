### Docs — a plan for a watchable floor rung at 352 lines

Today's lowest rung, 240 lines from the hardware encoder, is hard to watch. A trial on the server compared five
encoders and the owner chose libx264 veryfast at 352 lines, still 250 kbit/s. `docs/engineering/floor-rung-plan.md`
lands it in six pull requests: the new id first, released alone, then an encoder switch, an owner-run speed kit
built from the server's own commands, the floor itself (merged only once the kit shows the whole ladder still
encodes at four times real time or better), and the replay rig and docs. A setting returns the floor to the
hardware encoder without a release.
