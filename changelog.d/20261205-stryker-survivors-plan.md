### Docs — a plan to bring the frontend mutation score back to 95%

The first full sharded Stryker run scored 89.07% against the 95% floor, which stays (owner, 2026-12-05).
`docs/engineering/stryker-survivors-plan.md` first marks the 253 mutants no test can reach (module-level tables,
built before Stryker switches a mutant on) as ignored with the reason (owner: "Yes, ignore them"), then adds tests
file by file in six small PRs, each proved by a narrowed Stryker run.
