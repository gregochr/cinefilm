# AGENTS.md — review rules for CineFilm

Reviewers (human, Codex, Claude) check every PR against these.

1. **Spec fidelity.** UI changes match `docs/design/handover/` (screens, copy, the numbered decisions). Flag any
   copy that differs from the handover without a note in the PR.
   - **No accent colour.** White is the only emphasis; `--cf-problem` marks problems only.
   - **Sentence case, no middots, no monospace.**
   - While the Ambient restyle is under way, `docs/engineering/ambient-restyle-plan.md` and `docs/design/ambient/` win
     over the handover. A phase is judged on its own part: what a later phase changes is not a finding.
2. **Accessibility (§7 of the handover).** Real elements with labels; icon-only buttons have `aria-label`;
   segmented controls use `aria-pressed`; player menus use `menuitemradio` + `aria-checked`; the scrubber is a
   `role="slider"` with `aria-valuetext` in words; status messages are `role="status"`; touch targets ≥ 44px; no
   focus outline removed without the focus ring.
3. **Layering.** No JSX or DOM access in `frontend/src/api` or `frontend/src/state`. No business rules (watched
   threshold, resume rewind, theme choice) duplicated between backend and frontend unless the plan says so.
4. **API contract.** Changes to request/response shapes update `docs/engineering/foundation-plan.md` in the same PR.
5. **Tests.** New behaviour has tests and meets `docs/engineering/test-standards.md`; coverage floors only go up. Backend rules and every service have unit tests; endpoints have MockMvc tests including the
   401 and missing-CSRF-header cases.
6. **Security.** No secrets in code, logs or responses. File streaming only serves paths known to the database,
   never a path from the request.
7. **Changelog.** Every PR adds one `changelog.d/YYYYMMDD-<slug>.md` file per change.

Deliberate decisions (don't flag): plain CSS on tokens instead of Tailwind; plain JavaScript in the frontend; H2 for the fast test suite only (migrations target PostgreSQL); two Python scripts: `scripts/train-feed-logger.py` (standard library only, run by hand on the owner's laptop, in no image), with its tests in `scripts/test/`, and the speech map maker, `scripts/speechmap/speech_map.py` (run by the backend as a child process in the production image from D2b on; its dependencies are hash-pinned in `scripts/speechmap/requirements.lock`; its tests, on plain python3 with no faster-whisper, are in `scripts/test/speechmap/`); the line-check kit, `scripts/linecheck/` (`line_check.py`, run by hand on the server in that image's venv), with its tests in `scripts/test/linecheck/`; the forced-check cost bench, `scripts/forcedcheck/bench.py` (run by hand on the server in a `docker run` of that image with SpeechBrain and CPU PyTorch from the hash-pinned `bench-requirements.lock`; and `bench-mac.sh` and the proof kit's `export.sh` (run by hand on the server, read-only SQL) and `run-mac.sh` with `forced_check.py`, `forced_lines.py`, `forced_score.py` and `forced_text.py` (run by hand on workhorse; both Mac scripts share `mac-lib.sh`, a pinned, SHA-checked python-build-standalone CPython 3.12 and the hash-pinned `bench-mac-requirements.lock`, which also holds fasttext-predict; in no image; their tests, on plain python3 and stubs, are in `scripts/test/forcedcheck/` and `scripts/test/forcedcheck-*.test.sh`); the home replay rig, `scripts/replay/` (Node, no dependencies, run by hand on the owner's laptop, in no image; no linter covers it and what needs Chrome is checked by hand), with its tests in `scripts/test/replay/`; the Stryker shard scripts, `scripts/stryker/` (Node, no dependencies, run by the weekly workflow; no linter covers them), with their tests in `scripts/test/stryker/`;
Admin has only the Library scan and Films needing attention panels until the later phases.
