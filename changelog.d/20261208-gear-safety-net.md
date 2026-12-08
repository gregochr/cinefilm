### Added — the gear's safety net, bank off (gearing PR G4a2)

Under the gear (`levelRule: 'gear'`, bank off): the net is entered when the film in hand falls under 45 s and left at
60 s once the estimate is usable and the search found a rung (never in the last 45 s of the film); with the estimate
unusable, Now's branches choose the rung; each entry while planned is counted (`safetyDrops`) and marked forced or
avoidable (`forcedSafety`) from the last plan that stood (`under45AtS`, `slackS`); and a fragment too slow for the film
in hand, when a fresh fetch would be quicker, is abandoned and re-asked at the highest held rung at or below the safety
rung (nothing is aborted when none is held). Nothing reads these counts yet. The gear is still off by default
(`levelRule` is `'caps'`), so playback is unchanged.
