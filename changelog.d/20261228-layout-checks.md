### Added — automatic layout checks

A new CI job, `Layout — Playwright checks`, opens the app in a real browser at the iPhone Duo's screen sizes and at the usual phone and desktop ones. It checks that nothing runs off or under the sides, that the back button stays put, and that folding or turning the phone keeps your place, what you typed and the playing video. It is not a required check yet; that is a repository setting, and a release does not wait for it.

The checks found the back button jumping on a phone on its side: the header there is now 64px tall, like the player's top bar, so the button is in the same place on the film, person and player screens.
