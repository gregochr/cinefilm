### Added — the server finds the bad stretches of the line from past journeys' tracks

From each journey's track points it finds the runs of bad points (one good or unknown point allowed inside a run),
merges runs of different journeys that come within 300 m of each other, and works out for each merged stretch the
seconds of film to hold ahead (the longest any track took through it, times 1.25, plus 60 s). A track that only
crosses a stretch between two points carries it too, at interpolated seconds. Where no track went through the whole
stretch, its length is taken as the sum of its runs' own paths plus 300 m for each run after the first (the runs
were joined by links of at most 300 m), which is never below the stretch's real length. Nothing calls it yet.
