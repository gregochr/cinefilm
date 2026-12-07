### Added — The drift measure, ported from the kit

The measure the subtitle drift check will run is now in the backend as a pure class (`DriftMeasure`): for a file's cue
times, its offset and its film's speech map it gives f at k = 1, 23.976/25 and 25/23.976, which way the file slipped
and whether it is flagged. It is the frozen instrument from the kit, unchanged, and nothing calls it yet: no table,
job or switch comes with it.
