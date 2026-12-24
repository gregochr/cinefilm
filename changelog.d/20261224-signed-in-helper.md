### Changed — tests sign in through one helper

Backend tests take their signed-in caller from `SignedIn.owner()`, so the sign-in's shape can change in one place.
Tests only.
