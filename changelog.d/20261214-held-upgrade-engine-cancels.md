### Added — an upgrade of held film stops at once when playback needs the link

When the bank is fetching held film again at a better rung, the pass now ends the moment a seek, a stall, a network change, a reconnect, an Admin stop or the end of the session, or the bank leaving its on phase needs the link, and no new pass starts in that same step. A pass that gave way to playback no longer lengthens the wait before the next one; only a pass the link or the server failed does. The option is still off, so playback is unchanged.

A pass also picks film far enough past the guard to still land once its restart and first segment have gone by, and ends before fetching a segment it could no longer land, so a pass no longer dies on its first segment while the buffer fills.
