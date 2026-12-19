#!/bin/bash
# Runs the forced-check bench's unit tests (scripts/test/forcedcheck/): the pure helpers on plain python3, with no
# faster-whisper, torch or SpeechBrain installed (their imports are lazy).

set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
export PYTHONDONTWRITEBYTECODE=1

python3 -B -m unittest discover -s "$HERE/forcedcheck" -p 'test_*.py' -v
