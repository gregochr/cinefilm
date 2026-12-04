### Changed — the re-bank replaces a low patch with the level hls.js is on

When the bank is full and holds film below the level hls.js is fetching now, from at least five minutes ahead, the player now throws away that film from the first low fragment to the end and fetches it again at that level (480p at most), straight up and not one rung. Better film after the patch is never thrown away. Nothing else about the re-bank, the floor hold or the look-ahead bank changes.
