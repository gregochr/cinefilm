### Fixed — a limit on subtitle extraction, and a viewer's streams end with the sign-in

At most two subtitle extractions run at once, and requests for the same track share one run; one that cannot start
within 70 seconds is answered 503. A viewer's streaming sessions now end when they sign in again, sign out, or their
sign-in is refused. The owner's are not affected.
