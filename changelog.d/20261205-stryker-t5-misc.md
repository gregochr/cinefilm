### Changed — tests for the buffer curve, subtitle timing, Christmas, collections, To do and editions that the weekly mutation run found missing

The weekly Stryker run left about 200 mutants alive in `bufferCurve.js`, `useSubtitleTiming.js`, `useChristmas.js`,
`collections.js`, `useAdminTodo.js` and `editEditions.js`. The tests now pin what their callers rely on: the film ahead
over the next minute rung by rung, the margin a rung above the last ceiling must clear now, what a press with nothing
to send leaves on screen, quiet and loud reads, which rows stay hidden or in error, and which old edition a new one
takes over. The mutants no input can tell apart carry a written reason in the source. Some code was removed as redundant, with behaviour unchanged: the `curveOf` cache in the buffer curve (it only saved
building a curve twice), `index < 0 ? null` in `chooseCurve` (`rungs[-1]` is `undefined`), useSubtitleTiming's
`failedLoads.current.delete(key)` before sending, `displayName`'s length guard, `splitName`'s branch and `groupFilms`'
null check on the collection id.
