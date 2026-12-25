### Added — a name on the sign-in card, and the app as a second viewer sees it

The sign-in card asks for a name above the password; a blank name is the owner. The app reads who is signed in from
`/api/session`, and anyone who is not the owner (a second viewer, or an answer with no role) sees no Admin and nothing
on other screens that calls it: no Edit editions, no subtitle tools on the film page or in the player, and no import
buttons on an empty library. When somebody else signs in in the same tab, everything held for the person before is
dropped, their position is not written under the new sign-in, and the app starts again from Home. A viewer has a Sign
out button in the header. A request from the old session that fails late no longer brings the sign-in card back.
