### Fixed — the train look-ahead retries a failed first ask

Before the first position has arrived, the look-ahead now asks the train's system again every 30 s for ten minutes
from the first ask after playback starts or the network changes, instead of waiting for a network change that may never come. After ten
minutes it stops until the next change, so away from a train it does not loop all film.
