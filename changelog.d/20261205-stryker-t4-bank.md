### Changed — tests for the bank's other files and their mutation survivors

The weekly Stryker run left 167 mutants alive in `useStream.js`, `bankRequests.js`, `bankLoader.js` and
`segmentBank.js`. Tests now pin what callers rely on (the first render, the start position, the notice that ends with
its run, what a gap in the bank keeps and drops, the copies of what hls.js loads itself, edges a millisecond apart,
the speeds kept and forgotten), two redundant guards in the bank loader and one in the decider are removed (no
behaviour change), and the mutants no input can tell apart are ignored with a written reason.
