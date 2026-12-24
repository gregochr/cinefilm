### Docs — the forced subtitles baseline plan

`docs/engineering/forced-baseline-plan.md` plans how every film's forced English subtitles are settled automatically from the film's own audio (two language models that must agree, Whisper on each line, every candidate file scored and ranked), with a proof on a design set and a held-out set before any build, and a recheck of the whole library before new imports. It supersedes the line-check plan.
