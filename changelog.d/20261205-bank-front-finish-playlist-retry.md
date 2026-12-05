### Fixed — turning the film bank off no longer fetches one more piece of film

Turning the film bank off could still fetch one more piece of film when a playlist request had just failed (a network
error or a server error). It now fetches nothing more: only the retry of a piece of film that was already being
fetched still goes ahead, and only while the player is waiting for it.
