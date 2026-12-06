### Changed — tests for the buffer curve, subtitle timing, Christmas, collections, To do and editions that the weekly mutation run found missing

The weekly Stryker run left about 200 mutants alive in `bufferCurve.js`, `useSubtitleTiming.js`, `useChristmas.js`,
`collections.js`, `useAdminTodo.js` and `editEditions.js`. The tests now pin what their callers rely on: the film ahead
over the next minute rung by rung, the margin a rung above the last ceiling must clear now, what a press with nothing
to send leaves on screen, quiet and loud reads, which rows stay hidden or in error, and which old edition a new one
takes over. The mutants no input can tell apart carry a written reason in the source. A few lines no input could reach
are removed (a cache in the buffer curve, guards in `displayName`, `splitName` and `groupFilms`, a redundant check
inside a stretch); behaviour is unchanged.
