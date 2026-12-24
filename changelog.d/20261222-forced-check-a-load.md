### Fixed — the forced check: one run per home, and model A's load

- `run-mac.sh setup`, `kcheck`, `scan` and `confirm` take a lock on the home, so a second run refuses and names the
  first one's PID; a lock left by a run that is gone is taken over. `summary` takes none. Two runs at once failed at
  the A smoke check.
- A loads through a savedir of its own each time, removed afterwards, and copies the model files into it instead of
  linking them.
