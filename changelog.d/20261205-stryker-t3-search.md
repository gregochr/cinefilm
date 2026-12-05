### Changed — tests for the search files that the weekly mutation run found missing

The weekly Stryker run left mutants of `search.js`, `searchIndex.js`, `searchSheet.js` and `useSearchCombobox.js` alive.
The tests now pin the highlight ranges and their order, how a run of separators and a stray combining mark map back
onto the original name, the typo distance and the length of the nearest prefix, which word a tie goes to for a name
starting "The", the tie-breaks of the ranking, what the cached index accepts and drops, and the sheet's URL state. Three
checks in the source that no input can fail were removed (`typeof` before `Number.isFinite`, `typeof` before reading the
index sections, and the first-row guard on the transposition check); the mutants no input can tell apart carry a written
reason. Behaviour is unchanged.
