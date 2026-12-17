#!/bin/bash
# Runs the line check's unit tests (scripts/test/linecheck/): the pure helpers on plain python3, with no
# faster-whisper installed (its imports are lazy).

set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
export PYTHONDONTWRITEBYTECODE=1

python3 -B -m unittest discover -s "$HERE/linecheck" -p 'test_*.py' -v
