### Added — The speech map table, for the subtitle drift check

A new table (`speech_map`) holds the speech map of a film file: one row per file and model, with the file's size so a
replaced file's map stops counting, and a reader that gives a file's current map as stretches. The query that lists the
files still to be mapped (those of editions with a forced OpenSubtitles download, newest first) comes with it. Nothing
writes or reads the table yet.
