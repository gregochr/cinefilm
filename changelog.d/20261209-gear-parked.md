### Changed — the gear and the gear-aware re-bank are parked

The gearing plan's proof failed its journey line, so the gear does not become the default level rule in Auto and the
gear-aware re-bank waits past R1. Both plans record the outcome and what would unpark them (a speed map that predicts a
journey better than one flat figure); the merged code stays, unused unless `levelRule: 'gear'` is passed. Playback is
unchanged.
