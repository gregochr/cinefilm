### Added — The speech map job, for the subtitle drift check

A new background job (`SpeechMapJob`) makes the speech map of each film file whose edition has a forced subtitle
downloaded from OpenSubtitles, newest download first, one file at a time: it runs the map maker in the image at
`nice 19`, stops it whenever playback needs the machine or after three hours, and stores the map in `speech_map`. It
runs only when the new switch `cinefilm.subtitles.drift` is not `off`, and it is `off` by default, so nothing changes
until the owner turns it on. Nothing reads the maps yet.
