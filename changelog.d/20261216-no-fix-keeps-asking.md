### Fixed — on a train with no GPS fix the player keeps asking for the position, so a fix that comes back is used

When the train's feed answered but had no GPS fix, the player took it for no answer and stopped asking after ten
minutes, so a fix that came back later was missed. It now keeps asking every 30 seconds while the feed answers, and
still never takes a no-fix answer for a position.
