#!/bin/bash
# Runs the speech map maker's unit tests (scripts/test/speechmap/): the pure helpers on plain python3, with no
# faster-whisper installed (its imports are lazy). CI's Docker job proves the real libraries import in the image.

set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
export PYTHONDONTWRITEBYTECODE=1

python3 -B -m unittest discover -s "$HERE/speechmap" -p 'test_*.py' -v
