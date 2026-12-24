### Docs — the forced subtitles baseline plan moves to workhorse

`docs/engineering/forced-baseline-plan.md` records the workhorse bench (Whisper large-v3 about 20 s a pass, the owner's choice), runs the checker natively on workhorse with its files on the backup disk, and replaces the failed short-clip filter with a whole-film scan in packed 30 s windows whose flagged segments are confirmed by two models.
