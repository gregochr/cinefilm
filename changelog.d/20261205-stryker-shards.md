### Changed — the weekly Stryker run runs in 16 shards

The weekly frontend mutation run could not finish in one job. `stryker.yml` now runs 16 shard jobs, each mutating its
own files (dealt by `scripts/stryker/shard.mjs`) under a stop that saves what it tested, and a score job
(`scripts/stryker/score.mjs`) that adds them up against the 95% floor and names any shard that did not finish. No state
is carried between runs. `fixtureSearchIndex.js`, the dev-only fake API's index, leaves the mutated set.
