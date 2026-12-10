### Changed — the drift check plan describes the server image as built

The drift check plan said the speech-map image was Ubuntu noble with apt's Python 3.12. It now says what the `Dockerfile` does: Ubuntu 26.04, with a standalone CPython 3.12 pinned by URL and SHA-256 under `/app/speechmap/python`. A note records what was planned. Nothing changes in the server or the player.
