### Fixed — The floor-speed run script cleans up once on a signal, even when bash runs the trap in a child

On bash 3.2 a signal that lands while the loop forks a command substitution or pipeline can run the signal handler in that
child as well as in the main shell, so the folder was removed twice and the signal test failed now and then. The handler and
cleanup now do nothing unless they run in the main shell (its pid, taken once at start, against the parent of a fresh sh).
The test keeps its exact event check and gains a case that calls the real handler in a forked child. The test's wait for
the stub's kill is also 10 s, not 2 s, so a starved stub no longer ends in kill -9.
