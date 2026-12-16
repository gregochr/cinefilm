### Security — the app trusts only requests that came through its own proxy

The Caddy proxy now adds a secret header (`X-CineFilm-Trusted`, from the new `CINEFILM_INGRESS_SECRET` in `~/cinefilm/.env`)
to every request it forwards, and the app treats any request without it as public: nobody can sign in, an old session
counts for nothing, and `/actuator/info` is refused (health stays open). This makes the app safe against a mistaken
publication of port 8090, which the second-viewer plan needs before anything is shared. The `tailscale serve` fallback on
:8443 is retired and replaced by a loopback-only recovery site on `127.0.0.1:8097` (`ssh -L`), which the signed-in curl
runbooks now use. `deploy.sh` and the proxy refuse a missing or malformed secret without printing it, and the post-deploy
smoke sends it on `/actuator/info`. Add the secret to `.env` before the release, then run `sudo tailscale serve --https=8443
off` once it is deployed (`operations.md`, "Trusted ingress").
