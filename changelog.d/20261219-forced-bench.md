### Added — the forced-check cost bench (Proof step 0), an owner-run tool

`scripts/forcedcheck/bench.sh` and `bench.py` measure what one film costs the planned forced-subtitle checker: Shrek's whole soundtrack through VAD and a language classifier, then large-v3 and large-v3-turbo timed one at a time on 20 clips, projected over the library against the two-hour and 90-day limits. Read-only, run by hand on the server in a throwaway container of the deployed image; nothing in the app changes.
