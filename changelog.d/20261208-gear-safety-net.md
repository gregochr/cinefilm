### Added — the gear's safety net, bank off (gearing PR G4a2)

Under the gear (`levelRule: 'gear'`, bank off): the net is entered when the film in hand falls under 45 s and left at
60 s with a feasible plan (never in the last 45 s of the film); with the estimate unusable, Now's branches choose the
rung; each entry is counted (`safetyDrops`) and marked forced or avoidable (`forcedSafety`) from the last plan's own
path (`under45AtS`, `slackS`); and a fragment too slow for the film in hand is abandoned and re-asked at the safety
rung, with no retry delay. Nothing reads these counts yet. The gear is still off by default (`levelRule` is `'caps'`),
so playback is unchanged.
