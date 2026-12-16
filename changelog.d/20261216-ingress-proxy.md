### Security — the proxy adds a secret header, and a loopback recovery site

The Caddy proxy now adds `X-CineFilm-Trusted` (from the new `CINEFILM_INGRESS_SECRET` in `~/cinefilm/.env`) to every
request it forwards, refuses any request carrying Funnel's `Tailscale-Funnel-Request` marker, and serves a loopback-only
recovery site on `127.0.0.1:8097` (reached with `ssh -L`) for when the domain fails. `deploy.sh` and the proxy refuse a
missing or malformed secret without printing it, and the post-deploy smoke sends it on `/actuator/info`. The app does not
check the header yet (the next change does). Add the secret to `.env` before this release (`operations.md`, "Trusted
ingress"). CI now runs the built proxy image against a stub upstream and checks the recovery site's refusals, the secret
replacement and the funnel 403 with real requests.
