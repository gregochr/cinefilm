### Added — the gear's chart steps and playback record (gearing G5b)

Under the internal `levelRule: 'gear'` the chart's step carries the keep, when the lowest rung's path falls under 45 s,
the slack, the plan's rung or pair and whether the safety net is in force, and the health record sends `safetyDrops`,
`forcedSafety` and an eighth figure per minute (the gear's rate), a minute with no rate staying at seven figures. The replay
analysis lists every safety-net entry and every low-h spell with what the chart logged just before it. `'caps'`, the default,
is unchanged and sends none of it.
