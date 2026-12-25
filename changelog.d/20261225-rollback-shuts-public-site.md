### Fixed — a rollback never leaves an old release behind the public site

Releases up to v0.15.12 cannot tell a stranger from the owner. Rolling back to one of them now closes the public site
before the app is changed, by putting the proxy back on that release too, or by stopping it (the tailnet address is then
down as well). If neither can be confirmed, the app is not changed and the owner is told to turn Funnel off. Every
deploy now starts the app before the proxy. A plain deploy back to one of these releases is refused when
`.deployed-version` or the proxy container names a release after v0.15.12, or when it cannot tell; use the rollback
script.
