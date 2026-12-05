### Fixed — a finished bank front no longer fetches film for a playlist's retry

`finish()` promises that nothing new is fetched and that only a retry of a failed segment fetch goes ahead while a
subscriber waits. A playlist that had failed with a network error left its retry timer pending, and with a subscriber
waiting on the next position the timer fetched a segment after `finish()`, even before `start()`. `finish()` now drops
the pending retry of anything but a segment fetch, and the retry timer goes ahead while finishing only for a segment's
retry.
