### Fixed — a limit on subtitle extraction

At most two subtitle extractions run at once, and requests for the same track share one run. One that cannot start
within 70 seconds is answered 503.
