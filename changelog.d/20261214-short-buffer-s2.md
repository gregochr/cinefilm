### Added — the player can keep a short buffer while the film bank is on, switched off

The player's engine can now keep hls.js's own forward buffer short, 120 seconds, while the film bank holds the film ahead, so upgraded film reaches the screen sooner, and raises it back to full before the bank lets go. It is behind a new engine option that is off by default, so nothing changes until it is turned on. The curve's step and the playback record carry the depth when it is on.
