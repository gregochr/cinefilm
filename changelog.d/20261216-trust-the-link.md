### Changed — inside a known bad stretch, the player keeps 480p while the link it measures carries it

When the train is already inside a stretch the link map knows (30 s or more), the player's buffer curve no longer caps Auto below 480p for that stretch if the fetches made there at 480p or above show a good link, a fetch has finished in the last 10 s and none has failed in the last 30 s. The bank's need is unchanged. A failed or stalled fetch gives the cap back at once.
