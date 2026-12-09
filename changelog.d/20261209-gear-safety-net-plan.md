### Docs — the gearing plan's safety-net rules (gearing G4a2)

`docs/engineering/gearing-plan.md` now states the safety net's exit (60 s once the estimate is usable and the search
found a rung), its single counting rule with a known limit, and the abandon rule: a fresh fetch must be quicker, and from
2 s after its first byte a begun fragment's rate is never above its own achieved rate, floored at 1 kbit/s.
