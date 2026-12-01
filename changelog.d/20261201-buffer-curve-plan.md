### Docs — a plan to replace the train look-ahead's timers with one buffer curve

A replay of the 26 Nov journey showed the look-ahead holding the picture at 240p for ten minutes on a good link: the
bank stayed in charge on a fixed 20-minute window after the player's own buffer already covered the next bad
stretch. `docs/engineering/buffer-curve-plan.md` replaces the windows and the once-a-minute rung choice with one
rule. Worked backwards from the known stretches, a curve gives the least film the player must hold at each moment.
The player may fetch at any rung that stays above it for the next minute, and the bank runs only when the curve asks
for more than the player's own buffer can hold. Each replay will also draw a chart of film held against that curve.
