### Security — limits on a viewer's sign-in

A viewer's sign-in now lasts seven days at most, however much it is used, and is checked on every request: a viewer
who has been disabled or is past their end date is signed out at once. Signing in again ends the viewer's older
sign-in. Spring Boot's unused default user, and the password it logged at start-up, are gone.
