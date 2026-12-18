### Changed — four new credits detection rules, off by default

The credits detection gains four tuning values for the version 3 sweep: how far a crawl's steps may differ, a guard
against a crawl matching the line below it, a per-frame brightness limit for the motion check, and how many frames a
card fade may spread over. Each defaults to version 2's behaviour, so the product's detection is unchanged; the
replay and explain tools can set them with `--set`.
