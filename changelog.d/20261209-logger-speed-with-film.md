### Added — the train feed logger times the link while a film plays

The speed sample now decides each round from the laptop's own received-bytes counter: every round while the link is quiet, at most every two minutes while the player is fetching (about 17 kbit/s on average). `--no-speed` turns it off, the start event records `speed_mode`, and each sampled round records `link_busy` and `rx_bytes`. The film question is gone; `--film` and `--no-film` are accepted and ignored. The log stays version 3.
