### Fixed — a rollback never leaves an old release behind the public site

Releases up to v0.15.12 cannot tell a stranger from the owner. Rolling back to one of them now closes the public site
before the app is changed, by putting the proxy back on that release too, or by stopping it (the tailnet address is then
down as well). If neither can be confirmed, nothing is changed and the owner is told to turn Funnel off. A deploy away
from such a release starts the new app before the new proxy.
A plain deploy from a newer release back to one of these is refused; use the rollback script.
