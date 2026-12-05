### Docs — a plan to run the weekly Stryker run in shards

The weekly frontend mutation run has not finished since 11 Nov: it now needs hours, and its one job stops at 80
minutes. Its saved state never helped, because Stryker does not write it when the step times out.
`docs/engineering/stryker-shards-plan.md` splits it into 16 parallel jobs that each test their own files from
scratch, and a score job that adds them up against the 95% floor. The last full score was 89.41%.
