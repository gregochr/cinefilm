### Fixed — a round with no GPS fix imports with no position

A train log round whose GPS has no fix gives the text `-1` for every position field. The import now leaves those
fields off the sample and does not count them as left out, so a journey no longer gains a made-up track at a
place that was never visited. Latitude and longitude are kept only as a pair.
