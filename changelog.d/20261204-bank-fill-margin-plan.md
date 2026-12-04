### Docs — a plan for a fill margin in the look-ahead bank

Replays of the 23 Nov journey traced about 150 s of 240p and 360p, shown with the link at 4 Mbit/s, to one moment:
the bank had filled at 480p to exactly what the curve asked for, a dip just before a mapped stretch raised that
requirement, and the curve topped up at the lowest rung. `docs/engineering/bank-fill-margin-plan.md` has the bank
fill 150 s further while it fetches at 480p, so a late dip finds the film already there. Nothing else in the curve
changes; replays prove it before any release.
