### Added — The subtitle drift check

A nightly check measures each forced OpenSubtitles download against its film's speech map and flags a file that fits the
speech far better one step (23.976 to 25 fps, or back) away. The results and flags are stored. The switch
`cinefilm.subtitles.drift` now defaults to `report`: the speech maps are made and the check runs, and nothing about
playback changes.
