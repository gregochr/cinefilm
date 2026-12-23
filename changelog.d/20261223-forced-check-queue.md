### Added — the forced-check text match and overnight queue

`run-mac.sh queue` takes every film of an export through scan, confirm, a new text match and the lines step, skips what is already done, goes on past a film that fails, and can be stopped and started again. The text match refuses a subtitle file whose words are in the film's own transcript, all moved by about the same amount, so those lines are never heard by the models; `score` shows it as refused. The queue's scan leaves out the clip pass that confirm repeats. Owner-run tool only; nothing in the app changes.
