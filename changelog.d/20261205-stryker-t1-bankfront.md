### Changed — tests for the bank front that the weekly mutation run found missing

The weekly Stryker run left 197 mutants of `bankFront.js` alive. The front's tests now pin what its callers rely on:
playlist reading, the order and rung of every request, the boundary copy's events, 404 and 410 answers, pauses, retries
and `finish()`, the stopwatch behind the 60 s window, and which copies are still worth fetching. The mutants no input
can tell apart carry a written reason in the source. The tests change no behaviour; a fix found on the way is listed under Fixed.
