### Added — a switch for what encodes the floor rung

The lowest rung of a film's ladder can now be encoded with libx264 (veryfast, film tune, lanczos scaling, a rate cap) instead of the GPU, chosen by `cinefilm.transcode.floor-encoder` (`x264` or `vaapi`). The default is `vaapi`, so nothing changes in VAAPI mode (production) until it is set; in software mode the floor now always uses the new flags. `x264` falls back to `vaapi` with one log line when ffmpeg has no libx264. See operations.md for how to change it.
