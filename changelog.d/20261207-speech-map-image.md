### Added — the speech map maker in the production image

The image now carries `scripts/speechmap/speech_map.py`, which writes the `tiny` speech map of one media file as JSON
(Silero speech stretches with the language and no-speech probability of each), in a venv (on a pinned standalone CPython 3.12) of hash-pinned
wheels and the SHA-256-checked `tiny` model, all read-only under `/app/speechmap`. Nothing in the backend calls it yet.
CI's Docker job checks that it runs as the image's user. The image is a few hundred megabytes larger.
