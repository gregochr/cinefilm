### Fixed — the weekly Stryker run gets past its dry run

The mutation run's initial test run failed every week: one slow test timed out under Stryker's instrumentation, and
the curve test imported a replay script that the run's sandbox copy of `frontend/` does not hold. The curve step's
shape and reader now live in `frontend/src/player/curveStep.js` (the replay rig imports them from there), and the
Stryker run uses `vitest.stryker.config.js` with longer test, hook and async-wait limits. The normal suite is unchanged.
