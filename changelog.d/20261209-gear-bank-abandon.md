### Added — the safety net's abandon with the film bank on (gearing G4b)

Under the internal `levelRule: 'gear'` the safety net's abandon now works while the film bank is on. The front's own
slow fetch is judged (hls.js's fragment when the front has none under way) and restarted once at the safety rung, never
above its own rung (`restartAt`). When hls.js waits on that fetch its wait is aborted and told in the same task, so it asks
again at the safety rung and waits on the new fetch; a held segment is not fetched again (hls.js is answered from the held
copy and the front goes on after the run); a wait on a boundary copy is left to run; and with no playlist held at or below
the safety rung nothing is restarted and only the front's rung is set. `'caps'`, the default, is unchanged.
