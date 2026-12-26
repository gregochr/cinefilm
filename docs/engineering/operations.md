# Operations: CineFilm on dockermacmini

How CineFilm runs in production, the one-time host setup, how to release and how to roll back. Background:
`foundation-plan.md` (Deployment topology) and `ci-test-deploy-plan.md` (phases 7 and 8; the names and ports table that
avoids goldenhour's). Backups, backup verification and the daily health workflow are phase 9 and are **not** set up yet.

## What runs where

| Thing | Value |
|---|---|
| Host | dockermacmini (Ubuntu), shared with goldenhour production |
| Image | `ghcr.io/gregochr/cinefilm:vX.Y.Z` (also `:latest`), one image: Spring Boot serves the SPA |
| Speech map maker | In the app image at `/app/speechmap` (root-owned, read-only): a pinned standalone CPython 3.12 (python-build-standalone, SHA-256 checked; the base image's own python is newer) and a venv of hash-pinned wheels (`scripts/speechmap/requirements.lock`), the `tiny` model at a pinned Hugging Face revision (SHA-256 checked at build) and `speech_map.py`. The backend runs it as a child process (from D2b on); it needs no network at run time. A few hundred MiB larger image (CI prints the size) |
| Proxy image | `ghcr.io/gregochr/cinefilm-caddy:vX.Y.Z` (same tag as the app): Caddy 2.11.8 + `caddy-dns/cloudflare` v0.2.4, built from `deploy/caddy/` |
| Containers | `cinefilm-db` (postgres:17, no published port), `cinefilm` (`127.0.0.1:8090` to 8080; 8086 is used by vbgone on dockermacmini), `cinefilm-proxy` (Caddy, host network, binds only the two tailnet addresses on 443, `127.0.0.1:8097`, the recovery site, and `127.0.0.1:8750`, the public site) |
| Compose | `~/cinefilm/docker-compose.yml` (copied from `deploy/` by every deploy), project `cinefilm`, secrets in `~/cinefilm/.env` |
| Data | `/home/gregochr/cinefilm-data/{postgres,logs,cache,artwork,caddy}` (`caddy` holds the proxy certificates; owned by uid 1001, except `postgres`, which Postgres owns); `cache` is the container's `/app/cache`, the application's default `CINEFILM_CACHE_DIR` (generated WebVTT subtitles, and resized artwork under `cache/art/`, at most 128 MiB), kept in step by `scripts/test/config-agreement.test.sh`; `artwork` is the container's `/app/artwork` (`CINEFILM_ARTWORK_DIR`, posters imported from Plex): **persistent data, not a cache, backed up with the database** (phase 9 must include it) |
| Pre-release dumps | `/home/gregochr/cinefilm-backups/pre-release/` (10 newest kept) |
| Media | workhorse share `Movies`, mounted read-only at `/mnt/workhorse-films`, seen in the container as `/media` |
| Remote access | **https://cinefilm.chrisjgregory.dev** (Caddy `cinefilm-proxy`, tailnet only; "Custom domain" below). When the domain fails: the recovery site, `ssh -L 18097:127.0.0.1:8097 dockermacmini` then http://localhost:18097 ("When the domain fails" below). The old `tailscale serve` on :8443 is retired. A viewer comes in through Tailscale Funnel on port 10000 once it is turned on ("The public way in" below) |
| Runner | second GitHub runner `~/actions-runner-cinefilm`, label `cinefilm-prod`, service |
| State files | `~/cinefilm/.deployed-version`, `~/cinefilm/.previous-version` (written by the deploy scripts) |

RAM is 15 GiB and the root disk is 98 G with 29 G free, 69% used (2026-12-19, after pruning). Host ports in use: 22 53 80 5050 5432
5433 8081-8087 9000 (8086 is vbgone's frontend, hence CineFilm on 8090). Port 80 belongs to goldenhour: nothing of CineFilm's ever binds it
(Caddy has no redirect listener and uses the DNS challenge). 443 on the tailnet addresses is Caddy's; `tailscale serve` was moved to 8443 once and is now retired
(Custom domain, "Trusted ingress"). RAM is not a constraint: the container is capped at `mem_limit: 2g` with the heap pinned
at `-Xmx512m` in `deploy/docker-compose.yml` (ffmpeg children live outside the heap). Disk is: see the
warning in the host setup below.

## One-time host setup (owner, on dockermacmini unless stated)

> **WARNING: free disk space before the first deploy.** The root disk was 94% full (5.8 G free) before the
> 2026-12-19 pruning (29 G free, 69% used) and the image pull plus Postgres need room. Free space first with `docker image prune -a` and `docker builder prune`. Do **not**
> run `docker volume prune`: it could delete other projects' data (goldenhour's volumes).

### 1. Check what Tailscale already serves, and the Docker group

```bash
tailscale status | head -3
tailscale serve status        # is port 443 already used (goldenhour)?
groups                        # must include docker
```

### 2. Directories

```bash
sudo mkdir -p /home/gregochr/cinefilm-data/{postgres,logs,cache,artwork,caddy/data,caddy/config} /home/gregochr/cinefilm-backups/pre-release
sudo chown -R 1001:1001 /home/gregochr/cinefilm-data/logs /home/gregochr/cinefilm-data/cache /home/gregochr/cinefilm-data/artwork
sudo chown gregochr:gregochr /home/gregochr/cinefilm-backups /home/gregochr/cinefilm-backups/pre-release
mkdir -p ~/cinefilm
```

(`postgres` stays as created; the Postgres container takes ownership on first start.)

### 3. `~/cinefilm/.env`

```bash
cd ~/cinefilm
# Get deploy/.env.example from the repo (browser: raw file on GitHub, or copy it over from your Mac with scp).
# ~/cinefilm/.env may already exist (it holds PLEX_TOKEN): NEVER overwrite it with `cp .env.example .env`.
# Append only the keys that are missing and keep what is there.
touch .env && chmod 600 .env
DBPW="$(openssl rand -hex 24)"; PW="$(openssl rand -base64 24 | tr -d '\n')"
grep -q '^CINEFILM_DB_PASSWORD=' .env || echo "CINEFILM_DB_PASSWORD=${DBPW}" >> .env
grep -q '^CINEFILM_PASSWORD=' .env || { echo "CINEFILM_PASSWORD=${PW}" >> .env; echo "Sign-in password: ${PW}"; }   # note it in your password manager, then clear the terminal
grep -q '^TMDB_READ_TOKEN=' .env || echo "TMDB_READ_TOKEN=" >> .env
grep -q '^OMDB_API_KEY=' .env || echo "OMDB_API_KEY=" >> .env
grep -q '^OPENSUBTITLES_API_KEY=' .env || echo "OPENSUBTITLES_API_KEY=" >> .env
grep -q '^OPENSUBTITLES_USERNAME=' .env || echo "OPENSUBTITLES_USERNAME=" >> .env
grep -q '^OPENSUBTITLES_PASSWORD=' .env || echo "OPENSUBTITLES_PASSWORD=" >> .env
```

Compare the result with `deploy/.env.example` for any other keys it lists.

`TMDB_READ_TOKEN` stays empty until the TMDB phase. Never commit `.env`; never paste it anywhere.

**OpenSubtitles downloads** (the check of the forced `.srt` files beside the films) are off while `OPENSUBTITLES_API_KEY`,
`OPENSUBTITLES_USERNAME` or `OPENSUBTITLES_PASSWORD` is blank; the search needs only the key. Edit the lines in
`~/cinefilm/.env`; do not paste them into chat or a commit. The downloads a day are the account's own
allowance, read from the login reply (20 on a free account, 1000 on VIP; 20 until it is known), counted per UTC day in
`opensubtitles_budget`; `cinefilm.opensubtitles.daily-download-limit` (default 1000) only caps it. The run stops for the day when OpenSubtitles says its limit is
reached. Each file is downloaded once and kept (`opensubtitles_reference`). Checks run after each search run and scan,
at start-up and daily at 06:30 (London).

**IMDb and Rotten Tomatoes ratings** come from OMDb and are off while `OMDB_API_KEY` is blank (Admin then says
*Ratings need an OMDb API key*). Get a free key at https://www.omdbapi.com/apikey.aspx (1,000 requests a day) and put
it in `~/cinefilm/.env` by editing the `OMDB_API_KEY=` line; do not paste it into chat or a commit. OMDb takes the key
in the request URL, so CineFilm never logs that URL. The app asks for at most 900 films a day (`cinefilm.omdb.daily-limit`,
counted per UTC day in the `ratings_budget` table, so a restart does not grant a fresh allowance) and stops for the day when OMDb says its limit is reached. A film's ratings are refetched when
they are over 30 days old, after each library scan and Plex import, and daily at 05:30 (London). The first run also
fetches each existing film's IMDb id from TMDB (`/3/movie/{id}/external_ids`), so a large library fills in over a few
days. **Refresh ratings** in Admin (Library scan card) refetches every film, oldest first, within the same daily
budget.

**TMDB keywords** (the Christmas films screen reads them) are fetched once per film with a TMDB id, after each scan, Plex
import and Fix match and at start-up, and refetched when they are over 30 days old (`cinefilm.keywords.refresh-days`),
unfetched films first and then the stalest. A nightly pass at 03:30 London starts the same run (`cinefilm.keywords.refresh-cron`,
Spring cron, default `0 30 3 * * *`). `cinefilm.keywords.refresh-enabled=false` stops the 30-day refetch
everywhere (the nightly pass is not scheduled and no scan, import or start-up run looks up stale films), while films never
fetched are still fetched; `cinefilm.scan.schedule=false` only stops the nightly pass. `cinefilm.keywords.refresh-days`
must be at least 1 (the app refuses to start otherwise). A refetch replaces a film's keywords and stamp together; a film whose fetch fails keeps
its old keywords and stamp and is tried again next run, and a TMDB outage stops the run. A refetch that gets a TMDB 404 (the film is gone from TMDB) stores an empty list, which wipes
the tags already known for it. Needs `TMDB_READ_TOKEN`.

**Plex import settings** (all in `~/cinefilm/.env`; the import is off while `PLEX_URL` or `PLEX_TOKEN` is blank):

```bash
grep -q '^PLEX_URL=' .env || echo 'PLEX_URL=http://100.92.70.50:32400' >> .env   # over Tailscale; WireGuard encrypts the hop
grep -q '^PLEX_PATH_PREFIX=' .env || echo 'PLEX_PATH_PREFIX=/Volumes/Media Library/Movies/' >> .env   # where Plex sees the library
```

`PLEX_TOKEN` is already there. **Keep Plex Media Server running on workhorse until the import report is right**; then it can be uninstalled. After the first deploy and a completed scan: Admin, **Import from Plex**, read the report (*In Plex, not on disk*, *On disk, not in Plex*, failures). The importer only GETs from `PLEX_URL`, never writes to Plex, and can be run again safely.

### 4. The second GitHub runner

On the GitHub website: repo `gregochr/cinefilm`, Settings, Actions, Runners, New self-hosted runner, Linux / X64. It
shows a download URL, a version and a one-hour registration token; use them below. Do **not** touch goldenhour's
runner in `~/actions-runner` (or wherever it lives).

```bash
mkdir -p ~/actions-runner-cinefilm && cd ~/actions-runner-cinefilm
# paste the "Download" and "Extract" commands from the GitHub page here, then:
./config.sh --url https://github.com/gregochr/cinefilm --token <TOKEN-FROM-GITHUB> \
  --name dockermacmini-cinefilm --labels cinefilm-prod --unattended
sudo ./svc.sh install gregochr
sudo ./svc.sh start
sudo ./svc.sh status
```

It must appear as Idle on the Runners page with the `cinefilm-prod` label. Check it restarts after a reboot
(`systemctl list-units 'actions.runner.*'` shows `actions.runner.gregochr-cinefilm.*`).

### 5. The film share on workhorse (macOS, on workhorse)

> **WARNING: share ONLY the `Movies` folder.** The disk `/Volumes/Media Library` also holds personal documents (tax
> returns, CVs, bank folders) and the irreplaceable `Pictures` folder. **Never share the whole `Media Library`
> volume, and never share `Pictures`.** `MediaBackup` and `TV Shows` are out of scope for CineFilm. A share of the
> whole disk would put all of that on the network (and inside a container) for the sake of a few films.

1. Create a dedicated **Sharing Only** user: System Settings, Users & Groups, Add User, type Sharing Only, name
   `cinefilm`. No admin rights.
2. System Settings, General, Sharing, turn on File Sharing, then (i) Options: tick SMB. Leave your own admin account
   **unticked** under "Windows File Sharing". macOS often leaves Sharing Only users out of that list, so enable the
   NTLM hash Linux needs from Terminal instead, **then** set the password (the hash is only made when a password is
   set): `sudo pwpolicy -u cinefilm -sethashtypes SMB-NT on`, then Users & Groups, (i) on `cinefilm`, Reset, a long
   random password (it goes in the credentials file below). Check: `sudo pwpolicy -u cinefilm -gethashtypes` lists
   `SMB-NT`.
3. Under Shared Folders click `+` and add **`/Volumes/Media Library/Movies`** (just that folder). Its share name is
   `Movies`. Remove any other shared folder (for example your Public folder).
4. With Movies selected: `cinefilm` **Read Only**, **Everyone** **No Access** (the Everyone row cannot be removed, only
   set to No Access).
5. **Make the share itself read-only and guest-free.** The `Media Library` disk has "Ignore ownership on this volume"
   on (`diskutil info "/Volumes/Media Library" | grep Owners` says `Disabled`). With ownership ignored, every SMB user
   is treated as the owner, so the folder permissions in step 4 do **not** stop writes. Only the share-level flag does:

   ```bash
   sudo sharing -e Movies -R 1 -g 000   # read-only for every SMB login, guest access off
   sudo sharing -l                      # Movies must show: read-only: 1, guest access: 0, and be the only share point
   ```

   Then turn File Sharing off and on. Leave ownership ignored on the disk: turning it back on can lock you and Plex
   out of files written by older Macs.
6. **Fix the folder's owner bits if step 4 stripped them.** Setting Everyone to No Access can leave the folder as
   `d---------`, which locks your own account and Plex out. `ls -led "/Volumes/Media Library/Movies"` must start
   `drwx------+`; if not, `sudo chmod u+rwx "/Volumes/Media Library/Movies"`.
7. **Test from another Mac as `cinefilm`** (eject any earlier connection first; Finder reuses an admin login
   silently, and an admin login shows the whole disk, which is not what CineFilm sees):

   ```bash
   # Finder, Cmd-K: smb://cinefilm@<workhorse-ip>/Movies   (do not save the password in the keychain)
   mount | grep '<workhorse-ip>'        # must show //cinefilm@<workhorse-ip>/Movies
   touch /Volumes/Movies/.cinefilm-write-test && echo "WRITABLE: stop and fix step 5" || echo "refused: good"
   ```

   If Finder asks for *your laptop's* password to copy a file, that is the refusal: click Cancel.

The films are flat files: `/Volumes/Media Library/Movies/<Title>.m4v`. Workhorse's hostname is `Study`
(`Study.local`); its LAN address was `192.168.0.101` when this was set up, and its Tailscale name is `study`.

**Surviving a power cut while nobody is home.** Workhorse has no automatic login (keep it that way) and FileVault
is off, so after a power cut it boots to the login window. To make the films come back without a login:

- System Settings, Energy: **Prevent automatic sleeping** on, **Start up automatically after a power failure** on,
  **Put hard disks to sleep** off.
- Mount USB disks at boot without a login:
  `sudo defaults write /Library/Preferences/SystemConfiguration/autodiskmount AutomountDisksWithoutUserLogin -bool true`
  (check with `sudo defaults read /Library/Preferences/SystemConfiguration/autodiskmount`).

File sharing then serves `Movies` from the login window. Plex and the Tailscale app run only after a login, so
until someone logs in workhorse is reachable from dockermacmini over the LAN but not remotely over Tailscale.

### 6. Mount it on dockermacmini, read-only

```bash
sudo apt-get install -y cifs-utils
sudo mkdir -p /mnt/workhorse-films
sudo install -m 600 /dev/null /root/.smb-workhorse
sudo tee /root/.smb-workhorse >/dev/null <<'EOF'
username=cinefilm
password=<THE-PASSWORD-YOU-SET-ON-WORKHORSE>
EOF
echo '//192.168.0.101/Movies /mnt/workhorse-films cifs ro,credentials=/root/.smb-workhorse,vers=3.0,uid=1001,gid=1001,_netdev,nofail,x-systemd.automount 0 0' | sudo tee -a /etc/fstab
sudo systemctl daemon-reload
ls /mnt/workhorse-films
```

`Study.local` does not resolve on dockermacmini, so the fstab line uses workhorse's LAN IP `192.168.0.101`. It is the LAN
address on purpose: it keeps working when workhorse's Tailscale app is logged out after a power cut.

The `touch` check below only proves the Linux mount is `ro`. The share's own read-only flag is proved by step 5's
`sharing -l` and step 7's test from a Mac; both layers must hold.

**Verify (do not skip):**

```bash
ls /mnt/workhorse-films            # must list ONLY .m4v film files: no Pictures, no documents, no folders you don't expect
touch /mnt/workhorse-films/x       # must FAIL with "Read-only file system"
findmnt /mnt/workhorse-films       # options must include ro
```

If `ls` shows anything that is not a film, **stop**: `sudo umount /mnt/workhorse-films` and fix the share on workhorse
(steps 3 to 5). Nothing in CineFilm's scripts writes under `/mnt/workhorse-films`; the deploy only does a read-only `ls` and
a `mountpoint` check, and warns (never fails) when it is not mounted.

### 7. Tailscale HTTPS (retired)

Enable MagicDNS and HTTPS certificates in the Tailscale admin console (DNS page) if they are not already on; the
custom domain needs both. **Do not run `tailscale serve` for CineFilm any more:** a `tailscale serve` to
`127.0.0.1:8090` reaches the app without Caddy, so the app counts every such request as public (no sign-in; trusted
ingress, "Trusted ingress" below). The way in is "Custom domain" below; when it fails, "When the domain fails".
The one use of `tailscale funnel` is "The public way in" below; never open a router port (`SECURITY.md` rule 6).

## Custom domain: https://cinefilm.chrisjgregory.dev (owner, one time)

The app is served at `https://cinefilm.chrisjgregory.dev` by `cinefilm-proxy`, a Caddy container (`deploy/caddy/`)
that is deployed with every release. It binds **only** the host's two tailnet addresses on 443, gets its certificate
from Let's Encrypt with the **DNS challenge** through the Cloudflare API (so it never needs port 80, which is
goldenhour's), and proxies to the app on `127.0.0.1:8090`. Do these steps **in order, before the first release that
includes the proxy**; `scripts/deploy.sh` stops with exit 4 before touching anything if one of the three `.env` keys
is missing.

**1. Cloudflare DNS records (dashboard, zone `chrisjgregory.dev`, DNS, Records).** Add two records, both with the
proxy status **DNS only (grey cloud)**:

| Type | Name | Content | Proxy status |
|---|---|---|---|
| A | `cinefilm` | `100.76.73.16` | DNS only |
| AAAA | `cinefilm` | `fd7a:115c:a1e0::6501:49b3` | DNS only |

It must be grey cloud: an orange-cloud (proxied) record would publish Cloudflare's addresses instead of the tailnet
ones, send the traffic to Cloudflare (a public path that cannot reach a tailnet-only host, and exactly the exposure
this setup avoids), and break the certificate flow. Do not use a Cloudflare Tunnel either.

**2. A scoped API token (Cloudflare dashboard, My Profile, API Tokens, Create Token, Custom token).** Name it
`cinefilm-caddy-dns`. Permissions: **Zone, DNS, Edit** and **Zone, Zone, Read** (the module looks the zone up by name,
so it needs the read permission too; the two together are the module's documented "single token"). Zone Resources:
Include, Specific zone, `chrisjgregory.dev`, nothing wider. No other permissions. Copy the token once; it is shown
only once. Never paste it into chat, an issue or the repo.

**3. Put the token and the tailnet addresses in `~/cinefilm/.env` (on dockermacmini).** The snippet reads the token
without echoing it, appends only keys that are missing (never overwrites the file) and keeps mode 600. The token
never appears in the shell history or the terminal:

```bash
cd ~/cinefilm
touch .env && chmod 600 .env
[ -z "$(tail -c1 .env)" ] || echo >> .env                    # make sure the last line ends in a newline
read -rsp 'Cloudflare API token (input hidden): ' CF_TOKEN; echo
grep -q '^CLOUDFLARE_API_TOKEN=' .env || printf 'CLOUDFLARE_API_TOKEN=%s\n' "$CF_TOKEN" >> .env
unset CF_TOKEN
grep -q '^CINEFILM_TAILNET_IPV4=' .env || echo "CINEFILM_TAILNET_IPV4=$(tailscale ip -4)" >> .env
grep -q '^CINEFILM_TAILNET_IPV6=' .env || echo "CINEFILM_TAILNET_IPV6=$(tailscale ip -6)" >> .env
ls -l .env                                                   # -rw------- (600)
cut -d= -f1 .env | grep -E 'CLOUDFLARE|TAILNET'              # the key names only, never the values
tailscale ip -4; tailscale ip -6                             # should be 100.76.73.16 and fd7a:115c:a1e0::6501:49b3
```

(`CINEFILM_DOMAIN` is optional; it defaults to `cinefilm.chrisjgregory.dev`.) If a key already exists with a wrong
value, edit the file by hand; the snippet leaves existing keys alone.

**4. The Caddy data directory.** Certificates and the ACME account live here, so a redeploy never re-issues them
(Let's Encrypt rate limits). Created by step 2 of the host setup; on an existing host:

```bash
sudo mkdir -p /home/gregochr/cinefilm-data/caddy/data /home/gregochr/cinefilm-data/caddy/config
```

**5. Move `tailscale serve` off 443** (Caddy needs 443 on the tailnet addresses). Turn the old 443 config off, then check
(an 8443 fallback used to be added here; it is retired, see "Trusted ingress"):

```bash
sudo tailscale serve --https=443 off                          # the old config: https://dockermacmini.tail0c74fa.ts.net
tailscale serve status                                        # nothing for CineFilm is listed
```

Never `tailscale funnel` this (the only Funnel command for CineFilm is in "The public way in").

**6. Release** (`scripts/release.sh`, below). The deploy pulls both images, starts `cinefilm-proxy`, and the smoke
also probes `https://cinefilm.chrisjgregory.dev/` and `/api/home` through it (up to about two minutes, because the
first start has to obtain the certificate). If only the proxy probes fail, the smoke exits 3 (inconclusive): the
release is **not** rolled back, because an image rollback cannot fix DNS, a token or a certificate.

**7. Verify** (the host, then a tailnet device, then a device that is off the tailnet):

```bash
cd ~/cinefilm && export CINEFILM_VERSION=$(cat .deployed-version)
docker compose ps                                                   # cinefilm-proxy Up (healthy)
docker logs --tail 40 cinefilm-proxy                                # "certificate obtained successfully", no errors
dig +short cinefilm.chrisjgregory.dev @1.1.1.1                      # 100.76.73.16 (and AAAA: fd7a:...)
curl -sSI https://cinefilm.chrisjgregory.dev/ | head -3             # HTTP/2 200, valid certificate
ss -ltn | grep -E ':(80|443) '                                      # 443 only on 100.76.73.16 and [fd7a:...], never *:443 or 0.0.0.0; :80 is goldenhour's, unchanged
```

Then open https://cinefilm.chrisjgregory.dev on the Mac and the iPhone (on the tailnet), sign in and play a film. With
Tailscale off on the phone the site must **not** load (the address is not routable).

**Things to know.**

- **Certificate Transparency.** Every Let's Encrypt certificate is published in public Certificate Transparency logs,
  so the name `cinefilm.chrisjgregory.dev` is public knowledge. That is accepted: it reveals only that a name exists.
- **The public A record exposes only an unroutable tailnet address.** `100.76.73.16` is in the CGNAT range (and the
  AAAA is a tailnet ULA): not reachable from the internet, and reachable on the tailnet only by devices the tailnet
  admits. The access control is Tailscale, not the name.
- **Renewal** is automatic (Caddy renews about 30 days before expiry, over the same DNS challenge). Rotating the
  token: create a new one, edit the `CLOUDFLARE_API_TOKEN` line in `.env` by hand, `docker compose up -d cinefilm-proxy`
  (compose recreates it with the new value), then delete the old token in Cloudflare.
- **A malformed token is refused before Caddy starts.** Caddy's Cloudflare module would name a malformed token in its
  start-up error, which would persist the credential in `docker logs cinefilm-proxy`. So the proxy image's entrypoint
  (and `deploy.sh`, exit 4, before anything changes) only accept 40 to 200 characters of `A-Z a-z 0-9 _ -`: no spaces,
  newline, quotes or braces. The error is "CLOUDFLARE_API_TOKEN is malformed" and never shows the value, its length or
  any character. Paste the token exactly as Cloudflare gave it, unquoted. If a token was ever logged anyway (an older
  release, a shared terminal), rotate it in Cloudflare and do not share that log.
- **Boot order.** If `tailscale0` comes up after Docker, Caddy cannot bind, exits, and Docker restarts it until the
  address exists. If the proxy is not up after a reboot, check `tailscale status` first.
- Port 80 is never bound: there is no HTTP redirect, so `http://cinefilm.chrisjgregory.dev` simply does not answer.

### Trusted ingress: the secret (owner, one time, before the release that carries it)

The proxy adds `X-CineFilm-Trusted: <secret>` to every request it forwards to the app, and the app treats a request
without it as **public**: the owner cannot sign in, an owner session is dead, `/actuator/info` is refused (only
`/actuator/health` answers). So the app is only usable through the proxy (the tailnet site or the recovery site
below). `CINEFILM_INGRESS_SECRET` (32 or more of `A-Z a-z 0-9`) goes in `~/cinefilm/.env`; compose hands it to both
containers, the proxy's entrypoint and `deploy.sh` (exit 4, before anything is pulled) refuse a missing or malformed
one without printing it, and the app refuses to start in `prod` below 32 characters. **Before tagging the release that
carries it**, on dockermacmini, first check
that nothing already listens on 8097 (a taken port stops the whole proxy, tailnet site included):

```bash
ss -ltnH 'sport = :8097'                                       # must print nothing
cd ~/cinefilm && touch .env && chmod 600 .env
[ -z "$(tail -c1 .env)" ] || echo >> .env                    # the last line ends in a newline
grep -q '^CINEFILM_INGRESS_SECRET=' .env || echo "CINEFILM_INGRESS_SECRET=$(LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c 48)" >> .env
cut -d= -f1 .env | grep INGRESS                                # the key name only, never the value
```

Then, **once that release is deployed** (the 8443 fallback reaches the app without Caddy, so the app now counts it as
public; it is retired):

```bash
sudo tailscale serve --https=8443 off
tailscale serve status                                         # nothing for CineFilm is listed
```

Check: `curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8090/actuator/info` prints `401` (the loopback port
is public to the app by design), `curl -sS http://127.0.0.1:8090/actuator/health` is `UP`, and the site on the
domain still signs in.

**Rotating the secret:** edit the `CINEFILM_INGRESS_SECRET` line, then recreate both containers together so they carry
the same value (requests are public, so 401, between the two restarts):

```bash
cd ~/cinefilm && export CINEFILM_VERSION=$(cat .deployed-version)
docker compose up -d cinefilm cinefilm-proxy
```

Never print it, paste it in a chat or commit it. Every access log deletes the header.

### When the domain fails (the recovery way in)

If DNS is down, the certificate cannot be renewed or the Cloudflare token was revoked or expired, the domain does not
load. The proxy also serves a plain-HTTP **recovery site on `127.0.0.1:8097`** (loopback only, no certificate) that
adds the secret for you. From the Mac:

```bash
ssh -L 18097:127.0.0.1:8097 dockermacmini        # leave it open, then browse http://localhost:18097
```

It answers only a plain browser: the `Host` must be `localhost` or `127.0.0.1` (any port) and the request must carry no
`X-Forwarded-*`, `Forwarded` or `Tailscale-*` header, else 403. **Never `tailscale serve` or `tailscale funnel` the proxy's
tailnet 443, 8097 or 8090, in any mode** (including `--tcp` and `--tls-terminated-tcp`; Funnel's one target is 8750,
"The public way in" below): a TCP-mode Funnel passes a client's
headers through untouched and adds no marker header, and nothing may serve them at all. It does not help when Caddy
itself is down (a malformed token or a failed tailnet bind stops the whole container): then read `docker logs cinefilm-proxy`
over ssh and fix `.env`, as before. On the host itself the same site answers `curl http://127.0.0.1:8097/...`, which is what the
signed-in curl runbooks below use (port 8090 is public to the app, so a sign-in there is refused).

### The public way in (owner; a viewer from the internet)

**Step 3 (publishing) needs the release that has Admin → People**: without it there is no viewer to let in.

A viewer who is not on the tailnet comes in through **Tailscale Funnel**, which ends TLS and hands each request to the
proxy's **public site**, plain HTTP on `127.0.0.1:8750`. That site never adds the trusted secret, so the app treats
every request there as public: the owner cannot sign in through it, and a viewer gets only a viewer's pages
(`SECURITY.md` rules 1 and 6). The address is `https://<host>.<tailnet>.ts.net:10000` (below, `<name>` is the part
between `https://` and `:10000`). Nothing is published until the Funnel command in step 3 is run.

**Never point Funnel (or `tailscale serve`) at anything else**: not 8090 (the app without the proxy's refusals), not
8097 (it adds the secret), not 443. And only with `--https`: the `--tcp` and `--tls-terminated-tcp` modes pass a
client's headers through untouched, so anyone could write their own `X-Forwarded-For` and dodge the wait after wrong
passwords.

**1. Before the release that carries the public site**, check that nothing listens on 8750 (a taken port stops the
whole proxy, tailnet site included):

```bash
ss -ltnH 'sport = :8750'                                       # must print nothing
tailscale serve status                                         # nothing listed on port 10000
```

**2. Name the site and deploy.** Without this line the public site refuses everything. The name is lower case, with no
`https://`, port, quotes or trailing dot; `deploy.sh` stops with exit 4 if it is not. Keep the line plain: no `export`
in front and no comment after it. `deploy.sh` and Docker Compose do not read those alike.

```bash
cd ~/cinefilm && touch .env && chmod 600 .env
[ -z "$(tail -c1 .env)" ] || echo >> .env
sed -i '/^CINEFILM_PUBLIC_HOST=/d' .env
echo "CINEFILM_PUBLIC_HOST=$(tailscale status --json | jq -r '.Self.DNSName // empty' | sed 's/\.$//')" >> .env
grep '^CINEFILM_PUBLIC_HOST=' .env                             # ....ts.net (nothing after the =: Tailscale gave no name)
```

The next deploy picks it up. If that release is already running:

```bash
cd ~/cinefilm && export CINEFILM_VERSION=$(cat .deployed-version) && docker compose up -d cinefilm-proxy
```

Check on the host before publishing:

```bash
curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8750/               # 200 (403: the name did not arrive)
curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8750/actuator/info  # 404
curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8750/api/home       # 401
ss -ltn | grep ':8750 '                                                        # 127.0.0.1:8750 only
```

**3. Publish it.**

```bash
sudo tailscale funnel --bg --https=10000 http://127.0.0.1:8750
tailscale funnel status                                        # port 10000, Funnel on, proxying 127.0.0.1:8750 and nothing else
```

`--bg` keeps it across reboots. The first request may take a minute while the certificate is made.

**4. Check from outside**: a laptop off the home Wi-Fi with Tailscale quit (a phone's hotspot will do). On the tailnet
the same address does not go through Funnel, so it proves nothing.

```bash
U=https://<name>:10000
curl -sS -o /dev/null -w '%{http_code}\n' $U/                   # 200, the sign-in card
curl -sS -o /dev/null -w '%{http_code}\n' $U/films/1            # 200, a deep link loads the app
curl -sS -D - -o /dev/null $U/ | grep -iE 'x-robots|strict-transport'   # noindex ONLY: no strict-transport line
curl -sS $U/robots.txt                                          # Disallow: /
curl -sS -o /dev/null -w '%{http_code}\n' $U/actuator/info      # 404
curl -sS -o /dev/null -w '%{http_code}\n' $U/api/admin/summary  # 401
# Eight wrong passwords, each claiming another address: 401s, then at least one 429.
for i in 1 2 3 4 5 6 7 8; do curl -sS -o /dev/null -w '%{http_code} ' -H "X-Forwarded-For: 192.0.2.$i" \
  -H 'X-CineFilm: 1' -H 'Content-Type: application/json' -d '{"name":"nobody","password":"wrong"}' $U/api/session; done; echo
```

That slows your own address for a few seconds. There must be no HSTS: it would cover the whole host name, every
port, so a browser that had visited here would refuse for a year the other projects this host serves over plain HTTP.

Then on the tailnet site, Admin → People, open **Other refused tries** (name `nobody` matches no viewer): the tries are
there with that laptop's real public address, the one your network shows the world, and none of the `192.0.2.x` it
claimed. A `127.0.0.1` or `172.x` address there means the client's address is not reaching the app: turn the way in
off. (Refused tries made while a source waits are not logged, so there are fewer rows than tries.)

Then at the sign-in card: the owner's password with a blank name is
refused, and a viewer signs in and plays a film. On the host, an owner session counts for nothing on the public site:
sign in on the recovery site as in "Credits classifier" step 2 (cookie jar `~/cf-jar`), then

```bash
curl -sS -o /dev/null -w '%{http_code}\n' -b ~/cf-jar http://127.0.0.1:8750/api/session   # 401
curl -sS -b ~/cf-jar -H 'X-CineFilm: 1' -X DELETE http://127.0.0.1:8097/api/session; rm -f ~/cf-jar   # sign out
```

**Turn it off** (one command; the tailnet site is not touched):

```bash
sudo tailscale funnel --https=10000 off                        # then: tailscale funnel status lists nothing on 10000
```

**Turn it off before rolling the app back** to an older release ("Roll back" below says why), and check
again after. To shut the site as well, blank the line (`CINEFILM_PUBLIC_HOST=`) and recreate the proxy as in step 2
("If that release is already running").

**Add a viewer:** on the tailnet site, Admin → People, under "Add a viewer" type their name (and, if you want one, the
last day of access) and press "Add viewer". The password is made by the server and shown once. Send the viewer the address `https://<name>:10000`, the name exactly as you typed it and the password, the
password by another route than the address if you can. Tell them: nothing to install; the sign-in lasts seven days;
signing in on a second device signs the first one out.

**If something looks wrong** (tries you do not recognise, a viewer's password gone astray):

1. Turn the way in off (above) if in doubt.
2. Admin → People: "Sign out and disable" the viewer, or "New password…" (which also signs them out).
3. Read the lists there before removing anybody, because "Remove…" deletes the viewer's list with their progress and
   history. Each viewer's "Sign-ins" shows when and from which address they signed in or were refused; "Other refused
   tries" holds what matches no viewer, and every time a source was made to wait, whoever's name it tried.
4. `docker logs --since 24h cinefilm-proxy 2>&1 | grep Tailscale-Funnel-Request` shows what came through Funnel, with
   the client's address in `X-Forwarded-For` (the log keeps only the last 30 MB, and video fills it quickly).

**Roll back to `tailscale serve` on 443 (and remove the proxy).** Stop the proxy first (it frees 443), then give the
port back to `tailscale serve`:

```bash
cd ~/cinefilm && export CINEFILM_VERSION=$(cat .deployed-version)
docker compose stop cinefilm-proxy && docker compose rm -f cinefilm-proxy
sudo tailscale serve --bg --https=443 http://127.0.0.1:8090
tailscale serve status                                         # https://dockermacmini.tail0c74fa.ts.net on 443 again
```

**This is no longer a working rollback** since trusted ingress (U1a-0): the app counts a `tailscale serve` request as
public and refuses to sign anyone in. To go back before that release, roll the app image back ("Roll back" below).

The proxy comes back at the next deploy unless the compose file is changed (revert the PR that added it);
`scripts/deploy.sh` also requires the three `.env` keys until then. The Cloudflare records and token can be deleted in
the dashboard once the proxy is gone.

### 8. GitHub repository variable (optional, after the first release)

Settings, Secrets and variables, Actions, Variables: `SMOKE_ENFORCE`. Leave it unset (report-only) for the first
release; set it to `true` once a release has deployed cleanly, so a broken release rolls back automatically.
`GITHUB_TOKEN` already has package read for the deploy job, so there is no PAT to create. After the first release,
if the GHCR package is private (the default) nothing more is needed: the deploy job logs the host's Docker in.

## Release

The owner runs this; sessions never tag.

```bash
git checkout main
scripts/release.sh v0.1.0      # or without an argument for a 1/2/3 patch/minor/major menu
```

It checks you are on a clean `main`, fast-forwards it if it is only behind `origin/main` (no `git pull` needed), and
refuses a `main` that is ahead of or diverged from `origin/main`. Then it tags, pushes the tag and watches the **Deploy** workflow:
CI (reused, includes `Docker — image builds`), build and push to GHCR, then on dockermacmini `scripts/deploy.sh`:

1. guards (never to v0.15.12 or older while a release after it is recorded or its proxy is there, or when it cannot tell: "Roll back" below; a database must exist at `$CINEFILM_DATA_DIR/postgres`, default `/home/gregochr/cinefilm-data`, once something was deployed before);
2. `pg_dump` (starting `cinefilm-db` first if it is stopped on an existing deployment; skipped only on a genuine first deploy) of the live database into `cinefilm-backups/pre-release/<version>-<timestamp>.dump` (a failed dump stops the deploy);
3. pull the app and proxy images, `docker compose up -d` (the app first, the proxy and the rest only if it started), wait for the app container to be healthy;
4. smoke on `http://127.0.0.1:8090`: `/actuator/health` 200 UP, `/` serves the SPA, `/api/home` is 401 JSON, `/actuator/info` reports the tagged commit (sent with `X-CineFilm-Trusted`, from `CINEFILM_INGRESS_SECRET`, which `deploy.sh` reads from `.env` and never prints: the app refuses `/actuator/info` to any request without it); then `/` and `/api/home` again through `https://cinefilm.chrisjgregory.dev` (exit 3, never a rollback, if only those fail);
5. smoke failed and `SMOKE_ENFORCE=true`: automatic image-only rollback (below). Otherwise the job just fails and says so.

Changelog promotion (`changelog.d/` into `CHANGELOG.md`) is not automated yet.

## Roll back

**Turn Funnel off first**, before any rollback or restore done by hand:

```bash
sudo tailscale funnel --https=10000 off                        # then: tailscale funnel status lists nothing on 10000
```

**v0.15.12 and every release before it cannot tell a stranger from the owner**: behind Funnel, anyone on the internet
could try the owner's password there and, with it, sign in as the owner. `auto-rollback.sh` (Plan A and the manual image
rollback) therefore closes the public site before it starts one of those releases:

- It puts `cinefilm-proxy` back on that release too, which has no public site. The tailnet site keeps working, but the
  recovery site on 8097 is gone until a newer release is deployed (that release has none).
- If it cannot confirm that, it stops the proxy. The public site is then closed, but **the tailnet address and the
  recovery site on 8097 are down too** until a newer release is deployed.
- If it cannot confirm that either, it leaves the app as it is and exits 2, and will again until the proxy can be stopped.
  Turn Funnel off, run `docker stop cinefilm-proxy`, check that `docker ps -a` shows it as Exited, then roll back again.

While one of those releases runs, with or without its proxy, `ssh -L 18090:127.0.0.1:8090 dockermacmini` and then
http://localhost:18090 reaches the app: it does not ask for the proxy's secret.

It cannot turn Funnel off itself (that needs `sudo`), so do that after an automatic rollback as well. The next deploy of a
newer release opens the public site again, new app first. Rolling back to a release after v0.15.12 leaves the proxy alone.

**Never go back by deploying an old release**: no "Re-run jobs" on an old tag's Deploy run on GitHub, and no
`deploy.sh <old version>` from an old checkout. Those run the old scripts, which know nothing of the public site. The
current `deploy.sh` refuses v0.15.12 or older when `.deployed-version` or the `cinefilm-proxy` container names a
release after v0.15.12, or when it cannot tell.

While one of those releases runs, Admin's playback list shows the viewers' films among the owner's: that release knows
only one person.

**Automatic (Plan A).** With `SMOKE_ENFORCE=true`, a release whose smoke fails is replaced by the previous tag
(`~/cinefilm/.previous-version`), the container is recreated and re-smoked. The deploy job still fails: a rolled-back
release is a failed release. **The database is never restored automatically**: migrations are expand-then-contract
(`dev-and-testing.md`) so the previous image runs on the new schema.

**A new enum value breaks an older image.** `film.match_status` is stored as text and the previous image fails to load
a row holding a value it does not know, which takes down Home, Library and the Christmas films screen with 500s; the
smoke test (`/api/home` answers 401) does not notice, so an automatic rollback would report success on a broken site.
Before rolling back past **#268** (`LEFT_UNMATCHED`), run on the database, then roll back:

```sql
update film set match_status = 'NEEDS_MATCH' where match_status = 'LEFT_UNMATCHED';
```

(The films reappear in To do under "Need a match".) Any later release that adds an enum value adds its line here.

**Watch progress: after rolling back past V44 (`user_playback_state`), copy it over before deploying forward again.**
Only when the image rolled back to is from before V44, the automatic rollback included. That image reads and writes the
old table `playback_state`, and V44 copied it once: without this step, what was watched during the rollback is not
shown by the next release. (The rolled-back image also shows old positions on editions joined or edited since V44.)
Stop the app, run the statement, then release the fix:

```bash
cd ~/cinefilm && export CINEFILM_VERSION=$(cat .deployed-version) &&
docker compose stop cinefilm &&
docker exec -i cinefilm-db psql -U cinefilm -d cinefilm -v ON_ERROR_STOP=1 <<'SQL'
INSERT INTO user_playback_state (user_id, edition_id, position_ms, watched, watched_at, last_played_at,
    hidden_from_continue_watching, hidden_at)
SELECT 1, edition_id, position_ms, watched, watched_at, last_played_at, hidden_from_continue_watching, hidden_at
FROM playback_state
WHERE GREATEST(last_played_at, watched_at, hidden_at)
    > (SELECT installed_on AT TIME ZONE 'Europe/London' FROM flyway_schema_history WHERE version = '44')
ON CONFLICT (user_id, edition_id) DO UPDATE SET position_ms = EXCLUDED.position_ms, watched = EXCLUDED.watched,
    watched_at = EXCLUDED.watched_at, last_played_at = EXCLUDED.last_played_at,
    hidden_from_continue_watching = EXCLUDED.hidden_from_continue_watching, hidden_at = EXCLUDED.hidden_at
WHERE GREATEST(EXCLUDED.last_played_at, EXCLUDED.watched_at, EXCLUDED.hidden_at)
    > COALESCE(GREATEST(user_playback_state.last_played_at, user_playback_state.watched_at,
        user_playback_state.hidden_at), '-infinity');
SQL
```

Each edition keeps whichever row changed last. Rows not touched since V44 are left out. A film unwatched or un-hidden on
the new release can come back as it was if it was played during the rollback, or after a second rollback past V44:
correct it by hand. Unwatching or un-hiding during the rollback leaves no newer time, so those are not carried over.

**Film choices: after rolling back past V45 (`user_film_choice`), copy the new ones over before deploying forward
again.** Only when the image rolled back to is from before V45, the automatic rollback included. That image reads and
writes the old choice columns of `film_preference` (edition last played, quality, audio, subtitles), which V45 copied
once. Stop the app, run the statement, then release the fix:

```bash
cd ~/cinefilm && export CINEFILM_VERSION=$(cat .deployed-version) &&
docker compose stop cinefilm &&
docker exec -i cinefilm-db psql -U cinefilm -d cinefilm -v ON_ERROR_STOP=1 <<'SQL'
INSERT INTO user_film_choice (user_id, film_id, last_edition_id, quality, audio_stream_id, subtitle)
SELECT 1, film_id, last_edition_id, quality, audio_stream_id, subtitle
FROM film_preference
WHERE last_edition_id IS NOT NULL OR quality IS NOT NULL OR audio_stream_id IS NOT NULL OR subtitle IS NOT NULL
ON CONFLICT (user_id, film_id) DO NOTHING;
SQL
```

This carries over only the films that had no choice yet. Where a film already had one, it stays, and a change made
during the rollback is **lost**: these rows have no times, so nothing can tell that change from the value V45 copied,
and copying it would undo newer choices. Choose again on the film.

**Subtitle retime: restore the cues before rolling back the image.** With `cinefilm.subtitles.retime` on, the retime job
rewrites downloaded subtitles' stored cues onto the film's timeline (`docs/engineering/subtitle-frame-rate-plan.md`).
**An image rollback alone leaves the rewritten cues in place**, and the older image does not know they were rewritten.
The rollback is the `restore` mode, in this order:

1. Set `cinefilm.subtitles.retime` to `restore` (`CINEFILM_SUBTITLES_RETIME=restore` in `~/cinefilm/.env`: delete the
   old line first, as for `CINEFILM_CREDITS_AUTO_ENABLED` above).
2. **Restart the app**, because the mode is read once, at startup:
   `export CINEFILM_VERSION=$(cat .deployed-version) && docker compose up -d --force-recreate cinefilm`.
3. **Wait for the run to end.** The run starts at startup and puts every retimed download back, then fits and checks
   the touched editions again. It has ended when the log shows the line
   `Subtitle retime (RESTORE) finished: ... restored ...`, which is written last, after that re-check:

   ```bash
   docker logs cinefilm 2>&1 | grep 'Subtitle retime (RESTORE) finished' | tail -1
   ```

   The run restores stored references first, then downloads, and the line counts both. It must say `0 left for the
   next run (library busy)` **twice** (once for downloads, once after `references:`), `0 failed`, and it must **not**
   end with `DOWNLOADS NOT VISITED` (that means a busy library stopped the run at the references, so no download was
   looked at). A run that failed as a whole (a database error while listing the rows, logged as `Subtitle retime
   failed`) counts as `1 failed`, so the `0 failed` rule rules it out too. If any of those is wrong (a scan or an Admin edit held the library, or a row could not be restored),
   restart again with `restore` still set, wait for the next line and read it again. Only when all are right do the
   next step.
4. Roll back the image (above).

The switch is `on` by default (since the release that finished phase 4 of the frame-rate plan). That release is made
on its own, after the phases that taught the app retimed rows (2a, 2b), so a rollback of it, including the automatic
one when smoke fails, lands on an image that understands retimed rows. To turn retime off without a rollback, set
`CINEFILM_SUBTITLES_RETIME=off` in `~/cinefilm/.env` (the app container reads that file through `env_file`) and restart
as in step 2. To roll the release back, use `restore` first, as above.

`off` restores nothing: it stops the job and leaves the rewritten cues as they are, which is right while the image
stays.

**Manual image rollback.** Funnel off first (above). On dockermacmini:

```bash
cd ~/cinefilm
cat .deployed-version .previous-version
S=~/actions-runner-cinefilm/_work/cinefilm/cinefilm/scripts/auto-rollback.sh   # the runner's checkout: the release deployed last
if grep -q shut_public_site "$S"; then "$S" <failed-version>; else echo "TOO OLD OR MISSING, nothing done: use a newer checkout"; fi
```

The script lives in the repo. Run it from a checkout of the **failed** release or of current `main` (`git clone`/`git
archive`), **never from the release you are going back to**: the script in v0.15.12 and older changes only the app and
leaves the public site open in front of it, which is what the `grep` is for. It needs only `docker` and the files in
`~/cinefilm`.

**Plan B: restore data (only if a migration or the app damaged data).** Restore a dump into a new, empty database, swap
it in only if the whole restore succeeded, then start the previous version. Do not restore over the live database
(`pg_restore --clean`): it drops only what the dump knows, so a table added since (`user_playback_state`) stops the old
ones being dropped and the restore is left half done. Nothing may be deploying at the same time.

**Funnel off first** (top of "Roll back"), and off until step 3: these commands start the app and the proxy without the
rollback script's checks, and the dump brings old viewers and old passwords back.

**1. Pick the dump, and the version to start with it** (nothing stops yet). Each dump's `.txt` says which version was
`running:` when it was taken. Pick one taken before the damaging release went out, with a `running:` version older than
it: if v2 did the damage that is `v2-*.dump` (`running: v1`), not the newest dump, even if a hotfix has followed. **Note
what `.deployed-version` says now.** The disk needs room for two copies of the database:

```bash
cd ~/cinefilm && export CINEFILM_VERSION=$(cat .deployed-version) &&
docker exec cinefilm-db sh -c 'psql -U "$POSTGRES_USER" -d cinefilm -Atc "SELECT pg_size_pretty(pg_database_size(current_database()))"' ; df -h /home/gregochr
head .deployed-version .previous-version
ls -lt /home/gregochr/cinefilm-backups/pre-release/
cat /home/gregochr/cinefilm-backups/pre-release/<file>.txt
```

Then set the version to start, from that `running:` line: `echo vX.Y.Z > .previous-version`.

**2. Restore and swap.** This **discards everything written since that dump** (watch history included): a human
decision. The first line stops it before anything happens if `.previous-version` holds no version:

```bash
grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$' .previous-version &&
docker compose stop cinefilm &&
docker exec cinefilm-db sh -c 'createdb -U "$POSTGRES_USER" cinefilm_restore' &&
docker exec -i cinefilm-db sh -c 'pg_restore -U "$POSTGRES_USER" -d cinefilm_restore --exit-on-error' \
  < /home/gregochr/cinefilm-backups/pre-release/<file>.dump &&
docker exec cinefilm-db sh -c 'psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 -1 \
  -c "ALTER DATABASE cinefilm RENAME TO cinefilm_damaged" -c "ALTER DATABASE cinefilm_restore RENAME TO cinefilm"' &&
export CINEFILM_VERSION=$(cat .previous-version) && docker compose up -d &&
cp .previous-version .deployed-version
```

The last line makes `.deployed-version` name the version now running, as the rollback script does. If only the start
fails (the swap is done), run the last two lines again.

**If it stops before the swap**, `cinefilm` is untouched and the app, if it was stopped, stays stopped. A failed rename
changes nothing either: `database "cinefilm" is being accessed by other users` means something is still connected (close
any `psql`). Drop the new database, then run step 2 again:

```bash
docker exec cinefilm-db sh -c 'dropdb -U "$POSTGRES_USER" --if-exists cinefilm_restore'
```

To give up and start the app on the untouched database instead:
`export CINEFILM_VERSION=$(cat .deployed-version) && docker compose up -d`.

**If the restored data is wrong**, swap back. `cinefilm_damaged` is the only copy of what was live: dropping it is
permanent and is not how to retry.

```bash
cd ~/cinefilm && export CINEFILM_VERSION=$(cat .deployed-version) &&
docker compose stop cinefilm &&
docker exec cinefilm-db sh -c 'psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 -1 \
  -c "ALTER DATABASE cinefilm RENAME TO cinefilm_restore" -c "ALTER DATABASE cinefilm_damaged RENAME TO cinefilm"'
```

Then put the version you noted back (`echo vX.Y.Z > .deployed-version`): it is the one this database belongs to. After
that, either drop `cinefilm_restore` (the command above) and run steps 1 and 2 again with another dump, or run the
give-up line above.

**3. Before Funnel goes back on, put the viewers right.** The dump holds the people as they were when it was taken: a
viewer removed or disabled since is back and can sign in, and a password replaced since works again. On the tailnet
site, Admin → People: remove or disable everyone who should not be there, then press "New password…" for **every**
viewer who stays and send them the new one. That also signs out any device the dump would let back in. A release
without Admin → People cannot do this: leave Funnel off until a newer one is running.

**4. Once happy**, and only then, drop the old copy. Until then it takes disk space, no backup includes it (the
pre-release dump takes only `cinefilm`), and a second Plan B cannot swap while a `cinefilm_damaged` exists:

```bash
docker exec cinefilm-db sh -c 'dropdb -U "$POSTGRES_USER" cinefilm_damaged'
```

After restoring a dump from before V44, do not run the watch progress statement above: V44 runs again with the next
release and copies the rows itself.

## Everyday commands

Logs need nothing set up: `docker logs` reads a container by name and never parses the compose file.

```bash
docker logs -f cinefilm
docker logs --tail 40 cinefilm-proxy
docker logs --since 2026-11-09T21:45:00 --until 2026-11-09T22:05:00 cinefilm 2>&1 | grep -iE "error|exception"
```

Every `docker compose` command parses the compose file, which refuses to load without `CINEFILM_VERSION` ("required
variable CINEFILM_VERSION is missing a value"), so export it first in the same shell:

```bash
cd ~/cinefilm && export CINEFILM_VERSION=$(cat .deployed-version)
docker compose ps
docker compose restart cinefilm
curl -s http://127.0.0.1:8090/actuator/health
curl -sI https://cinefilm.chrisjgregory.dev/ | head -1
```

The browse URL is https://cinefilm.chrisjgregory.dev. A tab still open on the old
`https://dockermacmini.tail0c74fa.ts.net/` (port 443) now reaches Caddy under a name it does not serve, so every API
call fails and pages show "The projector jammed": reopen it on the domain (or the recovery way in, "When the domain fails").

## Credits classifier: the 10-film dataset trial (on dockermacmini)

Before the full dataset run, read about 10 films and measure them (`credits-classifier-plan.md`, "Frames: the dataset
job" and "Measuring (L2b-2)"). Needs the released image that holds `DatasetMeasureMain`. **The owner runs the steps
that sign in** (2 to 4): they use the owner's password, which the planner never types or handles. The planner runs the
read-only checks.

1. **Switch the job on.** It is off by default. The server reads `~/cinefilm/.env` (the compose `env_file`), and Spring
   binds `cinefilm.credits.dataset.enabled` from `CINEFILM_CREDITS_DATASET_ENABLED`. Do this when nothing is playing:
   recreating the container drops a playing film.

   ```bash
   cd ~/cinefilm
   [ -z "$(tail -c1 .env)" ] || echo >> .env                          # make sure the last line ends in a newline
   sed -i '/^CINEFILM_CREDITS_DATASET_ENABLED=/d' .env                # drop any old value, so a stale =false cannot win
   echo 'CINEFILM_CREDITS_DATASET_ENABLED=true' >> .env
   grep -c '^CINEFILM_CREDITS_DATASET_ENABLED=true' .env              # prints 1; never print the whole .env
   export CINEFILM_VERSION=$(cat .deployed-version) && docker compose up -d cinefilm   # recreates it with the new .env
   ```

   The directories `cache/credits-dataset` and `cache/credits-dataset-out` are made by the server (uid 1001) at the
   job's first start. The other settings (`CINEFILM_CREDITS_DATASET_NICE`, `CINEFILM_CREDITS_DATASET_MIN_FREE_GB`)
   keep their defaults: niceness 19 and stop below 15 GB free.
2. **Sign in (owner).** The `/api` routes need the session cookie and every `POST` needs `X-CineFilm: 1`. The body
   `{"password": ...}` is built from the typed password and goes in on stdin, so it never reaches the history, the
   process list or the terminal (`printf` is a shell builtin). Needs `jq`. Paste this line **on its own** (not together
   with the next steps), press Enter if no prompt appears, and type the password **only** at the
   `CineFilm password (input hidden):` prompt. An empty answer prints *Nothing sent*, and `{"authenticated":false}`
   (a wrong password) means run it again. It runs in a subshell, so the variable and the `umask` vanish with it, and
   it starts by removing any old cookie jar:

   ```bash
   ( umask 077; rm -f ~/cf-jar; IFS= read -rsp 'CineFilm password (input hidden): ' CF_PW; echo; if [ -n "$CF_PW" ]; then printf '%s' "$CF_PW" | jq -cRs '{password: .}' | curl -sS -c ~/cf-jar -H 'Content-Type: application/json' -H 'X-CineFilm: 1' --data-binary @- http://127.0.0.1:8097/api/session; echo; else echo 'Nothing sent: run it again.'; fi )
   ```

   It prints `{"authenticated":true,"name":"owner","role":"OWNER"}` when signed in, `{"authenticated":false}` on a wrong password.
3. **Check it is on, then start it (owner).** The status must say `"enabled":true` and `refresherDue` 0 first:

   ```bash
   curl -sS -b ~/cf-jar http://127.0.0.1:8097/api/admin/credits/dataset
   curl -sS -b ~/cf-jar -H 'X-CineFilm: 1' -X POST http://127.0.0.1:8097/api/admin/credits/dataset/start
   ```
4. **Watch it, and stop it when about 10 development films are `complete` (owner).** The job yields to playback and to
   the credits refresher, so it may sit in `WAITING`. **It reads films in media-file-id order, whatever their split, so
   the first 10 `complete` may include test films.** So the status call's `currentMediaFileId` shows the media id of
   the film being read, test films included, and the log names a film only when its read fails ("Could not read the
   frames of file …"): ids only (they are already in the split file), no pictures and no results. The measuring tool skips those films (step 5), so the trial may need to
   run past 10 `complete` to reach about 10 development films: watch the `skipped` counts in the tool's `summary.json`,
   or the row count of `films.csv`, and stop when that gives about 10.

   ```bash
   curl -sS -b ~/cf-jar http://127.0.0.1:8097/api/admin/credits/dataset      # state, complete, failed, freeBytes
   curl -sS -b ~/cf-jar -H 'X-CineFilm: 1' -X POST http://127.0.0.1:8097/api/admin/credits/dataset/stop   # also removes the `running` marker
   ```

   **Sign out when you finish, early stops included** (this ends the session, then removes the cookie jar):

   ```bash
   curl -sS -b ~/cf-jar -H 'X-CineFilm: 1' -X DELETE http://127.0.0.1:8097/api/session; rm -f ~/cf-jar
   ```

   **Without a login (the planner),** count the finished films, and read the log for progress and waits:

   ```bash
   find ~/cinefilm-data/cache/credits-dataset/frames -name complete.json | wc -l
   docker logs --since 1h cinefilm 2>&1 | grep -iE "dataset|frames of file|running marker"
   ```
5. **Measure.** The tool reads the dataset read-only. **It measures development films only:** `--labels` is L1's
   `labels-<date>.json` (use the newest one in `~/cinefilm-labels/`; the line below names the 2026-11-13 file), and a
   film directory is opened only when that file lists the film on the development side with no exclusion. Test,
   excluded and unlabelled directories are counted in `summary.json` (`skipped`) and never opened. Use the image tag
   that is deployed:

   ```bash
   docker run --rm --network none --cpus 1 --cpu-shares 2 --memory 3g --entrypoint nice \
     -v ~/cinefilm-data/cache/credits-dataset:/data:ro -v ~/cinefilm-labels:/labels:ro \
     -v ~/cinefilm-data/cache/credits-dataset-out:/out \
     ghcr.io/gregochr/cinefilm:$(cat ~/cinefilm/.deployed-version) -n 19 java -Xmx2g \
     -Dloader.main=gregochr.cinefilm.credits.learn.DatasetMeasureMain \
     -cp /app/app.jar org.springframework.boot.loader.launch.PropertiesLauncher \
     --data /data --labels /labels/labels-2026-11-13.json --out /out --stills
   ```

   The tool has no option to include test films, and `summary.json` holds counts of the skipped directories only,
   never their ids. It writes a directory of its own, `/out/measure-<UTC time>/`, and refuses to reuse one. It prints
   the paths it wrote and exits 0 even if a film is damaged; read `films.csv` (`status`, `missing`, `corrupt`, `duplicates`) and
   `summary.json` (`skipped`, `projectedBytes`, `meanReadSeconds`). Exit 2 means no film directory yet.
6. **Copy that run's directory** (the stills under `stills/<mediaFileId>/` are for looking at, with `sheet.png`
   first):

   ```bash
   cp -r ~/cinefilm-data/cache/credits-dataset-out/measure-<stamp> ~/cinefilm-labels/
   ```

Switch the job off again if the full run is not starting straight away (when nothing is playing; this also recreates
the container):

```bash
cd ~/cinefilm
sed -i '/^CINEFILM_CREDITS_DATASET_ENABLED=/d' .env
grep -c '^CINEFILM_CREDITS_DATASET_ENABLED=' .env                  # prints 0
export CINEFILM_VERSION=$(cat .deployed-version) && docker compose up -d cinefilm
```

## Credits AUTO (3c, on dockermacmini)

Version 2's detections as `AUTO` end-credits markers, for editions with no usable Plex marker
(`credits-3c-auto-plan.md`). Off until the owner switches it on at G2. Everything here that is library data (the deny
file, the candidates list, the query results) stays on the server or the planner's Mac, **never in the repository**.

### The deny file

The planner writes it. Since 2026-12-17 (the test split's hold lifted, `credits-3c-auto-plan.md` decisions) it holds
only the editions a stills look left unclear, by `edition` and `file` entries; before that it was written from the
manifest and L1's labels (the plan's "The test split"). The owner puts it on the
server and **recreates the container after every replacement** with `--force-recreate` (the file is read only by a
pass, a start-up pass runs on every recreate, and a plain `up -d` does not recreate when only the file's contents
changed).

- **Where:** `${CINEFILM_DATA_DIR:-/home/gregochr/cinefilm-data}/credits-auto/deny.txt`, mounted read-only into the
  container at `/credits-auto` (`deploy/docker-compose.yml`). The container's user (uid 1001) must be able to read it.
- **The keys** in `~/cinefilm/.env` (Spring binds them to `cinefilm.credits.auto.*`):

  | Key | Value | Default |
  |---|---|---|
  | `CINEFILM_CREDITS_AUTO_DENYLIST` | `/credits-auto/deny.txt` | empty (no deny list: the app boots, `AUTO` stays off) |
  | `CINEFILM_CREDITS_AUTO_ENABLED` | `true` to switch `AUTO` on | `false` |
  | `CINEFILM_CREDITS_AUTO_CARDS` | `false` to turn card results off (G1 may say so) | `true` |

- **Put it in place (once), and after every new file:**

  ```bash
  sudo mkdir -p /home/gregochr/cinefilm-data/credits-auto
  sudo chmod 755 /home/gregochr/cinefilm-data/credits-auto
  # copy the file the planner gave you to /home/gregochr/cinefilm-data/credits-auto/deny.txt (scp from the Mac), then:
  sudo chmod 644 /home/gregochr/cinefilm-data/credits-auto/deny.txt
  cd ~/cinefilm
  [ -z "$(tail -c1 .env)" ] || echo >> .env                            # make sure the last line ends in a newline
  sed -i '/^CINEFILM_CREDITS_AUTO_DENYLIST=/d' .env
  echo 'CINEFILM_CREDITS_AUTO_DENYLIST=/credits-auto/deny.txt' >> .env
  grep -c '^CINEFILM_CREDITS_AUTO_DENYLIST=' .env                      # prints 1; never print the whole .env
  export CINEFILM_VERSION=$(cat .deployed-version) && docker compose up -d --force-recreate cinefilm   # recreates it even when only the file changed; do it when nothing is playing
  ```
- **Check it was read.** The start-up pass logs the header's date and count, never an entry:

  ```bash
  docker logs cinefilm 2>&1 | grep 'Credits deny file' | tail -3
  ```

  Expect `Credits deny file: read (manifest <date>, <n> entries)`, with the date and count the planner gave. Two other
  lines mean it was not read: `could not be read and no earlier copy exists` (the file is missing, not readable by
  uid 1001, or malformed: no deny list is in force) and `could not be read, so the copy read earlier stays in force`
  (a later pass could not read it; the old copy is used, in full).

### G0: the edition query (read-only)

The planner gives a list of film ids; this answers `edition id` and `media_file_id` pairs for those films' editions
and their original parts, so the deny file can name every edition and file. It returns no title and no path. Replace
the `VALUES` rows with the film ids and paste the whole thing:

```bash
docker exec -i cinefilm-db psql -U cinefilm -d cinefilm -v ON_ERROR_STOP=1 -q -A -t -F ',' <<'SQL' > g0-ids.csv
SELECT e.id AS edition_id, m.id AS media_file_id
FROM (VALUES (1001), (1002)) AS f(film_id)
JOIN edition e ON e.film_id = f.film_id
LEFT JOIN media_file m ON m.edition_id = e.id AND m.kind = 'ORIGINAL'
ORDER BY e.id, m.id;
SQL
```

`-A -t -F ','` prints plain `edition_id,media_file_id` lines with no header. An edition with no original file
(should one exist) still prints, as `edition_id,` with no file id, so the deny
file names every edition. The file lands on the host. Send it to
the planner; it holds ids only.

### Fetching the candidates (G1, G2)

`GET /api/admin/credits/auto-candidates` answers the editions step 3 would mark `AUTO`, computed as if the switch were
on and as if no owner's marker were set (those are flagged `"owner": true`), from the deny list the latest pass kept in
force. It needs the owner's signed-in session, so **the owner runs it**: sign in with the command in "Credits
classifier: the 10-film dataset trial", step 2 (the password is typed only at the hidden prompt), then:

```bash
curl -sS -b ~/cf-jar http://127.0.0.1:8097/api/admin/credits/auto-candidates > ~/auto-candidates.json
curl -sS -b ~/cf-jar -H 'X-CineFilm: 1' -X DELETE http://127.0.0.1:8097/api/session; rm -f ~/cf-jar   # sign out
```

It answers 409 `{"error":"No deny list"}` until a pass has read a readable deny file (the log line above). A `GET`
needs no `X-CineFilm` header. Each item is `{editionId, filmId, mediaFileId, path, offsetMs, kind, startMs, markerMs,
owner}`: `path` is relative to `/media`, `offsetMs` is where the credits start inside the last part's file (file
time), `kind` is `CRAWL` or `CARD`, and `startMs` and `markerMs` are edition time (`markerMs` is the start plus 20 s,
capped 60 s before the end). The file holds library paths: keep it off the repository.

### The follow-up query (read-only; after G2)

Lists version 2's `FOUND` rows that sit more than 15 s before Plex's marker for the same file, joined on the
`media_file_id`s the planner gives (the development films' labelled files that no deny rule holds for). Ids and times
only. Replace the `VALUES` rows:

```bash
docker exec -i cinefilm-db psql -U cinefilm -d cinefilm -v ON_ERROR_STOP=1 -q -A -t -F ',' <<'SQL' > followup.csv
SELECT m.id AS media_file_id, m.edition_id, d.offset_ms AS v2_start_file_ms, p.start_ms AS plex_start_file_ms,
       p.start_ms - d.offset_ms AS v2_early_by_ms
FROM (VALUES (2001), (2002)) AS f(media_file_id)
JOIN media_file m ON m.id = f.media_file_id
JOIN credits_detection d ON d.media_file_id = m.id
JOIN plex_credits_marker p ON p.media_file_id = m.id
WHERE d.verdict = 'FOUND' AND d.analysis_version = 2 AND d.offset_ms IS NOT NULL
  AND d.fingerprint = p.fingerprint
  AND p.start_ms - d.offset_ms > 15000
ORDER BY v2_early_by_ms DESC;
SQL
```

Both times are **file time** inside the same file: `credits_detection.offset_ms` is where version 2 saw the credits
start in the last original part, and `plex_credits_marker.start_ms` is Plex's marker moved into that same file
(`V24`). Same file, same clock, so they compare directly with no edition-time conversion; they differ from edition
time only for a multi-part edition's earlier parts, which have no detection rows. The query requires the two rows'
fingerprints to be equal (both describe the same copy of the file). Columns: `media_file_id` and `edition_id` (the
file and the edition it belongs to), `v2_start_file_ms` (version 2's start), `plex_start_file_ms` (Plex's start),
`v2_early_by_ms` (Plex's minus version 2's, always above 15,000). No test-side id may be in the list; the query
produces rows only for the ids it is given.

### Credits replay

`credits.learn.CreditsReplayMain` runs the real analysis (`CreditsAnalysis.run`, the code path of
`CreditsDetectionService.detect`; cue starts come from `--cues` when given and are off otherwise) on **banked**
frames (see "Credits frame bank" below) and scores
the verdicts against labels, so a rule change can be measured on a few hundred films in seconds. It runs **on the
Mac** from the built jar: no Docker, no database, no network, no ffmpeg, no film files. Build the jar from the repository root, copy the bank directory off the server, and make the truth file, a CSV with the
header `media_file_id,first_credit_ms` (`first_credit_ms` is where the credits really start, to the nearest 20 seconds;
**empty means the film has no credits**). Keep both outside the repository.

```bash
(cd backend && ./mvnw clean package -DskipTests)
java -Xmx1g -Dloader.main=gregochr.cinefilm.credits.learn.CreditsReplayMain \
  -cp backend/target/cinefilm-0.1.0-SNAPSHOT.jar org.springframework.boot.loader.launch.PropertiesLauncher \
  --bank ~/credits-bank/bank-<UTC> --truth ~/credits-bank/truth.csv --out ~/credits-bank/out \
  --cues ~/credits-bank/cues.jsonl
```

**Cue starts.** The product hands the analysis the cue starts of the film's English subtitle track (read once and
cached in the database, `embedded_cue_starts`); when dialogue runs on past the start it turns a `FOUND` into
`UNSURE`. The bank tool has no database, so export them on the host and copy the file over (the rows are the ones
the server holds now; the product uses a row only while the file's fingerprint still matches):

```bash
docker exec -i cinefilm-db psql -U cinefilm -d cinefilm -At -c "SELECT json_build_object('media_file_id', e.media_file_id, 'starts_text', e.starts_text) FROM embedded_cue_starts e WHERE e.status = 'USABLE' AND e.media_file_id IN (101,102,103)" > ~/cues.jsonl
```

Without `--cues` the dialogue check is off and the summary says so.

- **A found result is scored as the product would apply it:** a crawl always; a card result only with `--cards`
  (the product's switch); and only when `CreditsApply`'s own step 3 accepts it (the marker is at least 60% into the
  film and 60 s before its end). One that is refused scores as not found and its `reason` starts with `gated:`. The
  deny list is not applied, and every film is treated as a single file.
- **`--only`** (optional) is the media file ids to replay, comma separated, in the order given, none twice; each needs
  a truth row and a bank. Without it, every banked film with a truth row is replayed, in id order. **`--explain`** (optional) also
  writes the explain tool's JSON per film, `<media_file_id>.json`.
- **`--set NAME=VALUE`** (optional, repeatable, each name once) runs the analysis with one tuning value changed from the
  product's (`CRAWL_MATCH_MAX_ERROR=0.3`, `MIN_RUN_MS=90000`: the constant names of `CreditsRules`). An unknown name or a
  bad number exits 1 with the usage line. The run writes `tuning.txt` (every value in force, one `NAME=VALUE` per line)
  beside `replay.csv` and its summary prints the values that differ from the product's, or `tuning: defaults`.
- **Each film** gets one outcome: `ON_TIME` (found, from 20 s before the truth to 30 s after it), `LATE` (found more than
  30 s after), `IN_STORY` (found more than 20 s before the truth, or found on a film with no credits), `MISSED` (not
  found, on a film that has credits), `NONE_OK` (not found, no credits), `NOT_BANKED` (the analysis asked for dense
  frames outside the bank's dense run, which starts 10 s before the coarse window unless the export said otherwise) and
  `ERROR` (the bank could not be read). A verdict of `UNSURE` counts as not found.
- **It writes** `<out>/replay-<UTC time>/replay.csv` (`media_file_id,verdict,offset_ms,truth_ms,outcome,delta_ms,kind,reason`;
  `delta_ms` is the start minus the truth, for a film scored as found and with credits; `kind` is `CRAWL` or `CARD`) and prints a line per film, then the count of
  each outcome and the ids found in the story. Exit 0 when it ran; 1 on a bad flag (with a usage line), an unreadable
  or malformed file, or a run directory that exists.
- **Truth is yours:** keep the truth file and the output out of the repository, like the banks.

### Credits frame bank

Tuning a detection rule means running the real analysis on a few hundred labelled films, and decoding a film's frames
on the server takes about two minutes. `credits.learn.CreditsBankMain` decodes them **once** into a bank per film;
copy the banks to the Mac and replay the analysis on them in seconds. It is a throwaway container like the explain
tool below (no database, no network, media read-only) and changes nothing. The export is the explain tool's (one JSON
line per file: `media_file_id`, `path`, `duration_ms`, the **production** duration) plus an optional `bank_from_ms`,
where the dense run starts when it should start later than the default (10 seconds before the coarse window, the
earliest a candidate's range can start):

```bash
docker exec -i cinefilm-db psql -U cinefilm -d cinefilm -At -c "SELECT json_build_object('media_file_id', m.id, 'path', m.path, 'duration_ms', coalesce(nullif(m.video_duration_ms,0), m.duration_ms)) FROM media_file m WHERE m.id IN (101,102,103)" > ~/bank-files.jsonl
```

Make the output directory once (the image runs as uid 1001):

```bash
sudo mkdir -p ~/cinefilm-data/cache/credits-bank-out && sudo chown 1001:1001 ~/cinefilm-data/cache/credits-bank-out
```

```bash
export CINEFILM_VERSION=$(cat ~/cinefilm/.deployed-version)
docker run --rm --network none --cpus 1 --cpu-shares 2 --memory 1g --entrypoint nice \
  -v /mnt/workhorse-films:/media:ro -v ~/bank-files.jsonl:/in/bank-files.jsonl:ro \
  -v ~/cinefilm-data/cache/credits-bank-out:/out \
  ghcr.io/gregochr/cinefilm:${CINEFILM_VERSION} -n 19 java -Xmx512m \
  -Dloader.main=gregochr.cinefilm.credits.learn.CreditsBankMain \
  -cp /app/app.jar org.springframework.boot.loader.launch.PropertiesLauncher \
  --export /in/bank-files.jsonl --only 101,102,103 --out /out
```

- **`--only`** (required) is the media file ids to bank, comma separated; every id must be in the export.
  `--media` defaults to `/media`.
- **It writes** one directory of its own, `/out/bank-<UTC time>/`, never reusing one, with `<media_file_id>.bank.gz`
  per film: the five active-area frames, the coarse frames with their offsets, and dense frames at two a second from
  the dense run's start to the end of the file, each with its offset. They are the frames the production reader
  decodes (480 pixels wide, 8-bit grey), the dense ones from consecutive 5 minute decodes through the reader's own
  dense code path, so a candidate's range is answered with the offsets production gives it. A film that cannot be
  read gets `<media_file_id>.error.json` (`{"media_file_id":..,"error":"<type>: <message>"}`, no media file named)
  and the run goes on.
- **It prints** `[i/n] <id> <frames> <MB> <seconds> s` per film and `done, N banked, F failed`. Exit 0 when it ran;
  1 on a bad flag (with a usage line), an unreadable export, an id the export lacks or a run directory that exists.
- **The banks are library data** (frames of the films themselves): copy them to the Mac and keep them out of the
  repository.

### Credits explain tool

A microscope for the detector: `credits.learn.CreditsExplainMain` runs the detector's own steps (the code path of
`CreditsDetectionService.detect`, with no cue starts) on chosen files and writes every measurement they make, so the
rules can be tuned from real films. It changes nothing: no database, no network, nothing under `/media` is written.
It needs an export file of JSON lines, one per file, with at least `media_file_id`, `path` (the stored
`media_file.path`, relative to the media root) and `duration_ms`; other fields are ignored. Make it on the host from
the live database, with the **production** duration (`MediaFile.timelineDurationMs()`, which is what the detection pass
hands the detector: the video stream's duration when it is above 0, otherwise the container's):

```bash
docker exec -i cinefilm-db psql -U cinefilm -d cinefilm -At -c "SELECT json_build_object('media_file_id', m.id, 'path', m.path, 'duration_ms', coalesce(nullif(m.video_duration_ms,0), m.duration_ms)) FROM media_file m WHERE m.id IN (101,102,103)" > ~/explain-files.jsonl
```

Make the output directory once (the image runs as uid 1001):

```bash
sudo mkdir -p ~/cinefilm-data/cache/credits-explain-out && sudo chown 1001:1001 ~/cinefilm-data/cache/credits-explain-out
```

```bash
export CINEFILM_VERSION=$(cat ~/cinefilm/.deployed-version)
docker run --rm --network none --cpus 1 --cpu-shares 2 --memory 1g --entrypoint nice \
  -v /mnt/workhorse-films:/media:ro -v ~/explain-files.jsonl:/in/explain-files.jsonl:ro \
  -v ~/cinefilm-data/cache/credits-explain-out:/out \
  ghcr.io/gregochr/cinefilm:${CINEFILM_VERSION} -n 19 java -Xmx512m \
  -Dloader.main=gregochr.cinefilm.credits.learn.CreditsExplainMain \
  -cp /app/app.jar org.springframework.boot.loader.launch.PropertiesLauncher \
  --export /in/explain-files.jsonl --only 101,102,103 --out /out
```

- **`--only`** (required) is the media file ids to explain, comma separated; every id must be in the export.
  `--media` defaults to `/media`.
- **`--set NAME=VALUE`** (optional, repeatable, each name once) explains the file under one tuning value changed from
  the product's, as in "Credits replay" (the names are the constants of `CreditsRules`). It needs a released image
  that holds it; an unknown name or a bad number exits 1 with the usage line.
- **It writes** one directory of its own, `/out/explain-<UTC time>/`, never reusing one, with `<media_file_id>.json`
  per file: the verdict, offset and reasons; the active area and peak; every coarse sample (offset, class, dark
  and bright share, text-like and the sub-measures it was decided from); the finder's candidate (the last
  credits-like sample, the run's first sample before and after leading cards are dropped, span, text time, outcome);
  and the refinement (every dense frame's measures, the first text frame, each motion window tried with its crawl and
  cards measures, the chosen start and the leading-black step). A file that cannot be read gets
  `{"media_file_id":..,"error":"<type>: <message>"}` and the run goes on.
- **It prints** `[i/n] <id> <verdict> <seconds> s` per file and `done, N explained, F failed`. Exit 0 when it ran;
  1 on a bad flag (with a usage line), an unreadable export, an id the export lacks or a run directory that exists.
- **The output is library data** (measures only, no title; an error line never names a media file; at most it
  names the tool's own temporary frame directory): copy it to the Mac and keep it out of the repository.

### The sheet tool's command

G1's contact sheets, one per candidate: `credits.learn.CreditsAutoCheckMain` is a plain class run as a throwaway
container from the released image (needs the release that holds 3c-2). It reads the candidates file ("Fetching the
candidates") and the film files read-only, with no network, and writes one directory of its own,
`/out/auto-check-<UTC time>/`, never reusing one. Make the output directory once (the image runs as uid 1001):

```bash
sudo mkdir -p ~/cinefilm-data/cache/credits-auto-check-out && sudo chown 1001:1001 ~/cinefilm-data/cache/credits-auto-check-out
```

**The sheets** (all candidates):

```bash
export CINEFILM_VERSION=$(cat ~/cinefilm/.deployed-version)
docker run --rm --network none --cpus 1 --cpu-shares 2 --memory 1g --entrypoint nice \
  -v /mnt/workhorse-films:/media:ro -v ~/auto-candidates.json:/in/auto-candidates.json:ro \
  -v ~/cinefilm-data/cache/credits-auto-check-out:/out \
  ghcr.io/gregochr/cinefilm:${CINEFILM_VERSION} -n 19 java -Xmx512m \
  -Dloader.main=gregochr.cinefilm.credits.learn.CreditsAutoCheckMain \
  -cp /app/app.jar org.springframework.boot.loader.launch.PropertiesLauncher \
  --candidates /in/auto-candidates.json --out /out
```

**One full-size still** (edition id, then tile 1 to 9; a colour PNG at the file's own resolution, not the 480-pixel tile; only a non-square pixel aspect is corrected):

```bash
export CINEFILM_VERSION=$(cat ~/cinefilm/.deployed-version)
docker run --rm --network none --cpus 1 --cpu-shares 2 --memory 1g --entrypoint nice \
  -v /mnt/workhorse-films:/media:ro -v ~/auto-candidates.json:/in/auto-candidates.json:ro \
  -v ~/cinefilm-data/cache/credits-auto-check-out:/out \
  ghcr.io/gregochr/cinefilm:${CINEFILM_VERSION} -n 19 java -Xmx512m \
  -Dloader.main=gregochr.cinefilm.credits.learn.CreditsAutoCheckMain \
  -cp /app/app.jar org.springframework.boot.loader.launch.PropertiesLauncher \
  --candidates /in/auto-candidates.json --out /out --full 123 4
```

- **The sheet** is nine tiles in reading order: the start minus 10 s, the start, the start plus 10 s, the marker, and
  the marker plus 15, 30, 60, 120 and 240 s (edition time; a two-part edition's times are moved into the last part's
  file). It is named `edition-<id>.png`, by edition id only.
- **`list.csv`** (in the run's directory) has a row per candidate: `editionId, kind, owner, startMs, markerMs, sheet,
  blackTiles, note`. `blackTiles` lists the tiles drawn black because they could not be read, as `tile:reason`:
  `before-part` (before the last part's start), `past-end` (tile 7, 8 or 9 when it and every later tile had no
  picture: the file ends there) or `no-frame` (any other tile with no picture). A `no-frame` tile makes `note` say
  `tile N had no picture`. A file that cannot be read (not there, or ffmpeg failed) has no sheet, and `note` says why.
  **G1 judges a candidate with a `note` unclear** (it could not be read). It holds no title and no path.
- **Exit codes:** 0 when it ran, even with unreadable files listed; 1 on a bad flag, an unreadable candidates file,
  a run directory that already exists, or a `--full` that names no candidate or a tile with no picture.
- **Copy the directory to the Mac** (the sheets are library pictures: keep them out of the repository):

  ```bash
  # on the server, as the owner:
  cp -r ~/cinefilm-data/cache/credits-auto-check-out/auto-check-<stamp> ~/auto-check-<stamp>
  # on the Mac:
  scp -r <server>:auto-check-<stamp> ~/cinefilm-labels/
  ```

### Switching on and off

1. **On (G2, after 3c-3 is released).** Put the final deny file in place and recreate (above). Then:

   ```bash
   cd ~/cinefilm
   [ -z "$(tail -c1 .env)" ] || echo >> .env
   sed -i '/^CINEFILM_CREDITS_AUTO_ENABLED=/d' .env
   echo 'CINEFILM_CREDITS_AUTO_ENABLED=true' >> .env
   # only if G1 turned cards off:
   # sed -i '/^CINEFILM_CREDITS_AUTO_CARDS=/d' .env && echo 'CINEFILM_CREDITS_AUTO_CARDS=false' >> .env
   export CINEFILM_VERSION=$(cat .deployed-version) && docker compose up -d --force-recreate cinefilm
   docker logs cinefilm 2>&1 | grep -E 'Credits apply pass|Credits AUTO is off' | tail -3
   ```

   The pass line says `N with an automatic marker`; `Credits AUTO is off: <reason>` says why it is not on (the switch,
   or no deny list in force). Then fetch the candidates again and run the G2 comparison ("The gate" in the plan).
2. **Off.** The same way with `CINEFILM_CREDITS_AUTO_ENABLED=false` (or delete the line), recreate, and check the log
   shows `Credits AUTO is off: the switch is off`. The next pass clears every `AUTO` marker back to the 97% fallback;
   markers the owner set (**Set**) and Plex's are untouched.

## Deferred (not built yet)

Playwright E2E and axe a11y in CI, ZAP, release changelog
promotion, nightly backups with verification and the daily health workflow
(phase 9), the `cinefilm-worker` service.

## Transcoding (live HLS)

The container transcodes with Intel Quick Sync (`h264_vaapi`, i965 driver). The compose file passes only
`/dev/dri`, adds the `render` group (`group_add: ["993"]`; confirm with `getent group render` on the host) and sets
`LIBVA_DRIVER_NAME=i965` and `init: true`. Check the encoder in **Admin > Transcoding**: `vaapi` is the goal,
`software` means the render node was not usable (libx264, 480p/360p only; check `ls -l /dev/dri` and the group id),
`unavailable` means ffmpeg itself is unusable and the player shows "worker offline" (original direct-plays).
The same panel shows keyframe-index progress, running sessions (Stop per session) and the size of `cache/hls`
(capped at 5 GB, idle sessions evicted; leftovers are deleted at start-up).

**Floor encoder.** `cinefilm.transcode.floor-encoder` (`CINEFILM_TRANSCODE_FLOOR_ENCODER` in `~/cinefilm/.env`) says what
encodes the floor rung, the lowest 250 kbit/s one (352p; copy sources of 241–352 lines and non-copy sources of 242–353 lines keep a 240p floor, and smaller sources have no floor rung): `vaapi` (the
default: the floor is encoded on the GPU like every other rung) or `x264` (an opt-in: libx264 at `veryfast`, tuned for
film, scaled with lanczos on the CPU; a better picture, but it failed the speed gate on the server, so it is not the default).
If `x264` is set and ffmpeg lists no libx264, the server uses `vaapi` and logs one line
(`floor-encoder=x264 but ffmpeg lists no libx264`). In `software` mode the floor is always libx264 and the setting is
ignored. To change it, edit `.env`, then recreate the container: a restart does not reread `.env`, and compose needs
`CINEFILM_VERSION`. Do it when nothing is playing, because recreating drops a playing film.

```bash
cd ~/cinefilm
[ -z "$(tail -c1 .env)" ] || echo >> .env                          # make sure the last line ends in a newline
sed -i '/^CINEFILM_TRANSCODE_FLOOR_ENCODER=/d' .env                # drop any old value
echo 'CINEFILM_TRANSCODE_FLOOR_ENCODER=vaapi' >> .env              # or x264
export CINEFILM_VERSION=$(cat .deployed-version) && docker compose up -d cinefilm
```