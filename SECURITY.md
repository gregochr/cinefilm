# SECURITY.md — security review guidelines for CineFilm

CineFilm is a private movie server for its owner and, later, a viewer account. It runs in Docker on `dockermacmini` (Ubuntu), reached on
the owner's tailnet (Caddy at https://cinefilm.chrisjgregory.dev, bound to the tailnet addresses only; a loopback-only recovery site on `127.0.0.1:8097` for when the domain fails) and, once the owner turns it on, from the internet through Tailscale Funnel to a loopback-only public site on `127.0.0.1:8750`. The app trusts a request only when the proxy adds a secret (rule 6). Films are read from a read-only SMB share on `workhorse`. Reviewers
(Codex, Claude) flag any change that weakens the rules below, and name the rule.

## Threat model

- **In scope:** anyone on the tailnet or the home LAN who isn't signed in; a viewer reaching for what is the owner's
  (Admin, playback records, journeys and train files, the link map); password guessing and account sharing once a
  sign-in can come from outside; a stolen session cookie; a malicious
  or malformed media file or TMDB/Plex response; a compromised dependency; anyone on the internet, once the public way
  in is on; mistakes that expose more than it does.
- **Out of scope:** an attacker with shell access to dockermacmini or workhorse.

## Rules

1. **Authentication.** Two kinds of account (`app_user`). The **owner** (user 1, no stored hash) signs in with a
   blank name or `owner`, with the password from `CINEFILM_PASSWORD`, compared in constant time, and only on a trusted
   request (rule 6). A **viewer** signs in by name, from anywhere, against a bcrypt hash (`DelegatingPasswordEncoder`),
   while not disabled and before `access_until`. Only the owner makes viewers (Admin's `/api/admin/people`), and the
   server generates the password: 16 characters from 32 (80 bits, `SecureRandom`), which nobody can choose. Admin's
   People page shows it once, to the owner, in a dialog held only in memory. Dashes,
   spaces and capitals are not part of it. A refused password is always the same 401 `{authenticated:false}`, and an unknown name, a
   viewer who may not sign in and the owner's name on a public request each cost one bcrypt check against a hash of
   random bytes made at start-up, so timing tells nothing; a blank password, an over-long name or password, or a
   control character in the name is refused before any check (and, testing no password, is not counted). A sign-in
   makes a new session. The sign-in body is read with a hard stop at 4,096 characters before it is parsed (over it:
   the same 400 as any malformed body, no password check, nothing counted), and Spring's form filter, which would read
   a form-encoded `PUT` or `DELETE` whole before any check, is off, as is multipart parsing (nothing uploads files).
   No password is ever logged. Spring Boot's default user is switched off.
   **A viewer's sign-in is checked on every request** (`SessionCheckFilter`, on every dispatch): under seven days old
   (use does not extend it), and the user still exists, is not disabled, is before `access_until` and has the
   session's role and the account's `sign_in_version` it was made under; else the session ends and the request is
   signed out. A failed check refuses the request. **Ending access is immediate:** a password reset or a disabling
   raises the version before anything else, so a sign-in still being made with the old password or account state never
   works; then the viewer's live sign-ins and streaming sessions (live and remembered) from before that version are ended,
   so a late clean-up never ends what a newer change let in. A streaming session being made at that moment is asked about
   again once it exists. Removing a viewer removes their progress, choices and records; the database refuses what a
   request still running would write, and everything of theirs is ended, whatever its version. One limit: a direct-play
   response already being sent is not cut off.
   **A viewer's streaming sessions end with the sign-in** (`SignInEnded`): a new sign-in of theirs, anyone signing in over
   their session in the same browser, a sign-out, or a request whose check refuses the sign-in (not one whose check
   failed) ends those made under that sign-in's version or an older one.
   The owner's are never ended this way. **Limits:** a viewer whose tab makes no further request, and a stream still
   being made on the old device when the sign-in ends, are left to the idle stop and expiry (rule 4). The owner
   keeps the 30-day idle session, with no check. **One live sign-in per viewer:** the newest wins and is never
   refused (`SignInRegistry`).
   **Wrong passwords** (`LoginThrottle`, in memory, cleared by a restart) are counted by source, never by name: the
   client address (a public IPv6 one by its /64), public and trusted apart. After 5 failures a source waits 1 s, 2 s,
   4 s … up to a minute, answered 429 (`Retry-After`) before anything is looked up; a success takes back only its own
   try. At most 4 password hashes run at once, one to a source, public tries 3 of them. The server makes viewers'
   passwords, with at least 80 bits of randomness, never chosen by hand. **Limits:** many addresses can guess in
   parallel, and one IPv6 customer can own thousands of /64s, so many addresses can be one person; they can keep the
   three checks busy, so a viewer cannot sign in (the owner, and a viewer already signed in, are unaffected). A
   stranger behind a viewer's own address (carrier NAT, shared Wi-Fi) can keep them out for as long as they persist.
   **What a viewer may call is deny by default:** the exact allowlist in
   `SecurityConfig` (the catalogue, artwork, stills, subtitles and streams, their own playback writes and
   `/api/session`); every other `/api/**` route is the owner's (403 `Not allowed` to a viewer), and a new route is the
   owner's until it is added both there and to `RouteSecurityDriftTest`'s own copy. Widening the allowlist needs a note
   in the PR. **Each user's progress and choices are their own:** every request reads and writes the signed-in user's,
   taken from the session's principal, never from the request (the one exception: the owner alone may read one
   viewer's activity by their id, read-only); the memoised search index is kept per user; a viewer's
   choice never sets the default edition everybody sees; and library changes fold, split and clamp each user's progress
   on its own. **Playback records and streaming sessions are per user:** a record is stamped from the signed-in
   session, another user's id is refused (404) and Admin and the journeys read the owner's alone (Admin's "playing
   now" shows everybody's, so the owner can stop them); a streaming session answers only its maker (anyone else as for
   one that does not exist), and a viewer can never push the owner's session out.
   **Sign-ins are logged** (`sign_in_event`, 90 days): a viewer's sign-ins, refused passwords and the start of each
   lockout, with the client address and user agent (length-capped, control characters removed, shown as text only).
   The owner can clear the rows that are no viewer's, up to the newest one shown; never a viewer's.
   **What was typed as a name is never stored.** A stranger cannot fill the table or slow sign-in with it: tries refused
   on their input, by a busy check or during a lockout add no row (one per lockout), rows that are no viewer's are
   capped at 1,000 and each viewer's sign-ins and refusals at 200 each, so refusals never push out a sign-in. No
   answer waits for the log: one background writer takes events from a queue of 100, so writing costs a name that exists
   no more than one that does not, and a database that cannot be written changes no sign-in. **Limit:** an event that
   finds the queue full or the database failing is lost (a warning, at most one a minute, nothing the client sent).
   Every `/api/**` route
   except `GET/POST/DELETE /api/session` requires the session; `RouteSecurityDriftTest` must keep proving that. 401s
   are JSON, never a redirect. No new unauthenticated route without an explicit note in the PR. The dev fallback
   password (`changeme`) must never work under the `prod` profile.
2. **Sessions and CSRF.** Session cookies are HTTP-only, `SameSite=Lax`, and `Secure` behind HTTPS
   (`X-Forwarded-Proto` trusted from the local proxy only). Every mutating request needs `X-CineFilm: 1`; don't
   loosen the filter or re-enable token CSRF without replacing it.
3. **File access.** The stream endpoint and anything else that reads media serve only paths stored in the database,
   resolved under the configured library root, never a path, filename or URL taken from the request. Reject `..`,
   symlinks out of the root, and absolute paths from imports. The media mount is read-only; nothing writes to it.
   **Only `/Volumes/Media Library/Movies` is ever shared from workhorse** (a dedicated read-only SMB share). The
   rest of that disk, above all **`Pictures`** (irreplaceable to the owner) and the personal documents, must never be
   shared, mounted, scanned or written by CineFilm, its scripts or its CI. Read-only is enforced three times: the SMB
   share, the `ro` cifs mount, and the container's `:ro` volume. Any change that widens the share, the mount or the
   library root is a blocking finding.
4. **External processes.** `ffmpeg`/`ffprobe` are invoked with argument arrays, never a shell string, with
   timeouts and resource limits; file names are never interpolated into a command line. Treat probe output as
   untrusted input. Transcoding: `-protocol_whitelist file`, input only the database-known path under the library root,
   outputs only under the session directory (`cache/hls/<uuid>/`), every session URL segment regex-validated and
   bounded, the MP4 box reader bounds every size it reads, and resources are capped (3 sessions, idle stop, look-ahead
   cap, `hls/` cap, bounded threads, encoders killed on shutdown). A session that went quiet (no request for 10
   minutes, or idle while `hls/` is over its cap) is kept in memory only as what rebuilding it needs: the spec the
   database gave when it was made, its files' size and modification time, and its start time, last request, playhead
   and last rung. At most 8 are kept, and none is rebuilt 24 hours or more after its last request. Its next request
   rebuilds it under the same id only while every file still has that size and modification time (the database is not
   asked again). A rebuilt session counts towards the 3, pushes out the least recently used session for good at the
   cap (even when a playlist request rebuilt it; a viewer's pushes out only another viewer's, and answers 503 when
   only the owner's could go; beyond the 8, viewers' records are forgotten before the owner's), and starts no encoder until a segment is asked for. A session that
   was ended, replaced or pushed out at the cap, whose encoder could not run, or that was lost to a restart is never
   rebuilt (`docs/engineering/long-pause-plan.md`). `/dev/dri` is the only device passed in. The
   resume still (`GET /api/editions/{id}/still`) takes one number from the request (`atMs`, bounds-checked against the
   edition); the input is the database-known path, `-protocol_whitelist file`, output only under `cache/stills/`, at
   most 2 grabs at once, a 10 s timeout, and the cache is capped at 300 files. Subtitle extraction: at most 2 at once, a
   60 s timeout, one run per cache file (requests for it share the result or failure), and a 503 after 70 s without a
   free slot; a cached file needs none. The 70 s is for each extraction, and a film in several parts extracts them one
   after another. **Limit:** a viewer asking for many uncached tracks can make the owner's wait.
5. **Secrets.** `CINEFILM_PASSWORD`, `CINEFILM_DB_*`, `TMDB_READ_TOKEN`, `OMDB_API_KEY`, `OPENSUBTITLES_*`, Plex tokens and
   the CineLight credentials come from the environment, never from the repo, and never reach the browser, API responses, logs, error messages or
   `/actuator`. **One exception:** a viewer's generated password is in the one response that made or reset it, to the
   owner only, `no-store`, never logged and never stored except as its bcrypt hash. The Plex token is sent only in the `X-Plex-Token` header, never in a URL, and logs and errors name the
   call ("plex sections"), never an address or the token. The OpenSubtitles key is sent only in the `Api-Key` header,
   and its client's errors and logs name the status, never the key, a URL or a cause. Only `health` and `info` are exposed by actuator.
6. **Network exposure.** The app binds to `127.0.0.1` on the host and is reached only through the Caddy proxy (no `tailscale serve`: the 8443 fallback is retired). It is **published to the internet only through Tailscale Funnel pointed at the loopback public site** (below): no Cloudflare proxying or tunnel, no port forward, no listener on `0.0.0.0` or the LAN, and nothing is published until the owner runs the Funnel command. Caddy never binds 0.0.0.0, the LAN or port 80, and its Cloudflare token is DNS-edit scoped to one zone. **Trusted ingress:** the proxy's tailnet site adds `X-CineFilm-Trusted: <CINEFILM_INGRESS_SECRET>` (32 or more of `[A-Za-z0-9]`, replacing any copy the client sent, refusing any request carrying Funnel's `Tailscale-Funnel-Request`); the app compares it in constant time and treats a request without it as **public**: no sign-in as the owner, an existing owner session counts for nothing (401), a viewer's sign-in and session still count (rule 1's allowlist), `/actuator/info` is refused (`/actuator/health` stays open, status only); the `prod` profile refuses to start without a secret of 32 or more characters; every Caddy log (the access logs and the default logger) deletes the header, and the secret is never printed or committed. The recovery site (plain HTTP on `127.0.0.1:8097`, `ssh -L` only) adds the secret just for a plain local browser (Host `localhost` or `127.0.0.1`, no forwarding or `Tailscale-*` header, else 403) and is **never served or funnelled** (`operations.md`, "When the domain fails"). Dev only: a bare loopback request with no secret counts as trusted, judged by the socket peer before Tomcat's forwarded-header handling, and never under `prod`.
   **The public site** (plain HTTP on `127.0.0.1:8750`; Funnel ends TLS; the only thing Funnel may ever point at) never adds the secret and deletes any `X-CineFilm-Trusted` sent to it, so every request there is public. It refuses everything (403) unless `CINEFILM_PUBLIC_HOST` (the host's `….ts.net` name, from `~/cinefilm/.env`, never the repo; validated by the entrypoint and `deploy.sh`) is set; set, it sends the app that name as `Host` and `X-Forwarded-Host` (never the client's) and `X-Forwarded-Proto: https`, trusts only the loopback peer's `X-Forwarded-For` (Funnel replaces a client's own, so it is the client's real address), answers 404 for `/actuator` however written, refuses a request body over 64 KB (413), and adds `X-Robots-Tag: noindex` and a `robots.txt` that disallows everything. It sends **no HSTS** and removes the app's: HSTS binds the whole host name on every port, and other things on this host are served over plain HTTP. The database publishes no host port. The DNS records are grey cloud. CORS stays off.
   **The home replay rig** (`scripts/replay/`) is not the app: the owner runs it by hand on the laptop, and it is in
   no image. While a replay runs, its stand-in server listens on `127.0.0.1` only, with no sign-in, and serves a build
   of the app and a film made of padding: no library, no watch history, no secret. What a request says is never used
   as a file path, nothing of it is sent back but the position a progress call reports, as a number, and the
   stand-in's log and the report it keeps hold only figures and words from fixed lists. To watch the film the rig
   starts the installed Chrome, headless, with a throwaway profile that it removes when the run ends, as far as it can
   (after a second Ctrl-C, or when the removal fails, the folder may be left where it was made: `--tmp`, by default
   the system's temporary folder); that browser's debugging port, which Chrome picks, is open on `127.0.0.1` for the
   length of the run, and no host name but `localhost` resolves in it, so the app's operator lookup fails as it would
   with no internet. A run given `--positions` (to let the player's train look-ahead run) changes that for one host:
   the rig's Chrome also resolves the train feed's host (the player's own `TRAIN_FEED_URL`) to a second, HTTPS port of
   the stand-in on `127.0.0.1`, and trusts one certificate for it, by its public-key hash
   (`--ignore-certificate-errors-spki-list`), in that throwaway profile only: never a blanket ignore of certificate
   errors and never the Mac's keychain. The certificate and its key are made for each run with the Mac's own openssl,
   held in memory (the key is made in Node and written once, mode 0600, to a private temporary folder for openssl, removed at once; the certificate comes from openssl's standard output) and gone when the run ends. The positions (`--positions`) and
   the link map (`--map`) are read from files the owner names, which may be outside the checkout (real ones are kept
   under `~/train-feed-logger/`, never in git): they are never copied or written into the repository, `out/` or the
   summary, which holds only counts. The results of a run that follows a journey (given `--positions`, `--map` or `--record`, a journey's own playback-health record from outside the checkout, whose clock the rig never prints) depend on those positions, so they are written only to a folder outside any checkout (`--out-dir`, required for such a run and refused inside a checkout), and `scripts/replay/out/` keeps position-free results only; `make-positions.mjs`, which makes a positions file from the logger's log, writes outside the checkout too (mode 0600, never over an existing file) and prints counts only. What the rig reads from the page (what the screen says, an error) is kept and
   printed only as printable ASCII of limited length. The train record it replays is in the repository cut down to its
   timings (`docs/engineering/home-replay.md`).
   **The train viewer** (`scripts/replay/viewer.mjs`) is not the app: the owner runs it by hand on the laptop, and it
   is in no image. It reaches the real site, and its kept Chrome profile under `~/cinefilm-viewer/profile/` holds a
   live session cookie (the server keeps the session until it restarts, 30 days pass without use, or that browser
   signs out; the cookie itself ends 30 days after the sign-in, used or not), encrypted by the login keychain as in
   any Chrome profile, in folders only the owner can read. No start of Chrome on that profile passes
   `--use-mock-keychain`. The sign-in window is started with no debugging port or pipe, so the script cannot read
   the page while the password is typed, and the profile is made with Chrome's offer to save passwords turned off.
   The check afterwards talks to a headless Chrome over a pipe, so nothing listens on any port, and it opens only
   `/api/session`, which runs none of the app. The script never reads, prints or stores the cookie or the password.
   A lock file keeps two viewers apart in ordinary use, and Chrome's own lock in the profile is what finally stops
   two Chromes sharing the profile. Removing `profile/` signs that laptop's viewer out; it does not end the session
   on the server.
   During a run (`--film`) the signed-in Chrome is headless and is talked to over the pipe only. Every request the
   page makes to the site that would change something is answered inside Chrome and never sent, except starting a
   stream, ending it and the playback record; requests to other hosts are not held, and the page only reads from
   them. That keeps the owner's watch history as it was; it is not a security boundary. If the driver itself is killed
   outright, Chrome ends by itself and the page's closing save may get out (`docs/engineering/train-viewer-plan.md`,
   decision 3, says what that changes). A run writes its results as it goes (with the first sample, every minute and at
   the end) to `~/cinefilm-viewer/runs/<time>/`, readable by the owner alone and never in a checkout. They hold the
   playback records as the app sends them (which include the network operator's name, the browser's name and the
   screen size), the samples, the film's title and number and the site, what was held back (the method and the
   address's shape, with a count), the page's own errors and warnings (free text from the page, each through
   `printable`, at most 100), the presses and the viewer's own warnings; never a cookie, a header or a password, and no
   body but the playback records' own. Everything the viewer prints passes `printable`.
7. **Untrusted data in the UI.** TMDB, Plex and file metadata (titles, overviews, track names) are rendered as text,
   never with `dangerouslySetInnerHTML`. Image URLs come from the `imageUrl` helper only.
   A request path that carries an id is built only in `frontend/src/api`, and every id put into one goes through
   `pathSegment`, which encodes it as a single segment and refuses `.` and `..`, so an id from a link or a response
   cannot send a request to another endpoint. Two things are used as the server gives them and are not ids: a
   playback session's `masterUrl` and a stored artwork path (`/api/art/…`).
   **The operator lookup** is one of the browser's two requests to other hosts than CineFilm and TMDB's images (the other is the train feed, below): when the
   player opens away from home it asks `https://ipinfo.io/json` which network operator the device is on. It is
   made from a hidden `sandbox="allow-scripts"` frame built from `srcdoc`, with `credentials: 'omit'` and
   `referrerPolicy: 'no-referrer'`, so the request carries `Origin: null`, no referrer and no cookie: the service
   sees the device's public address and nothing about CineFilm. Never give that frame `allow-same-origin`, and
   never make the request from the page itself (it would send the app's hostname as `Origin`). The page takes a
   message only from that frame's own window and only when the message's origin is the string `null`, which is
   what a sandboxed frame reports: a frame that had lost its sandbox would report the app's own origin and be
   ignored, so the lookup fails closed. It keeps only `org`, as text of 1 to 100 characters, and stores an answer
   against it in `localStorage` only.
   **The train feed** is the browser's other outside request. On a train, the player may read the train's own Wi-Fi
   system for its position only from the frame described here; the position must be used in the page only and never
   sent or stored. The browser never asks the device for a location. The frame is the same hidden
   `sandbox="allow-scripts"` frame built
   from `srcdoc`, with a CORS `fetch` (never `no-cors`: the browser enforces the feed's own
   `Access-Control-Allow-Origin`, and an answer without it is no answer), `credentials: 'omit'` and
   `referrerPolicy: 'no-referrer'`, so the request carries `Origin: null`, no referrer and no cookie. Never give it
   `allow-same-origin`, and never make the request from the page itself. The page takes a message only from that
   frame's own window and only when its origin is the string `null`, so a frame that had lost its sandbox is ignored
   and the ask fails closed. The answer is text of at most 65,536 characters, untrusted and parsed elsewhere; there is one ask
   at a time, with a timeout, and the frame is removed afterwards. The module takes the feed's address as a
   parameter. Any other outside request from the browser needs a note in the PR.
   **Journey data.** The server stores a journey's positions, and which train it was, only when the owner imports a
   train feed logger file in Admin (`POST /api/admin/journeys`). They are then in the database, in its dumps (rule 9),
   in Admin's answers and, as the link map (`GET /api/journeys/link-map`: points and stretches only, naming no
   journey, day, time or train), in the player's, which keeps it in memory only, and nowhere else. The device's
   addresses never leave the laptop, and the server refuses
   (400) a file that carries a name it does not know, a value of the wrong kind or one out of range, so nothing it
   was not told to keep is stored. The raw logger files are never committed. The train's service (its timetable id,
   headcode and its times at each timing point) is stored only when the owner gives a journey a train's file
   (`PUT /api/admin/journeys/{id}/train`), and is the owner's travel as much as a position is.
   **The train feed logger** (`scripts/train-feed-logger.py`) is not the app: the owner runs it by hand on the
   laptop on a train, and it is in no image. It only reads: the train's own Wi-Fi system, one public address to
   time the internet and, when no film is playing, CineFilm's own page code to time a download. It asks the
   train's system over `https` and, as that system is reported to use it, plain `http`, and it reads an `https`
   answer whose certificate is refused, marking it untrusted. What the feed says is logged and shown on the
   terminal as printable ASCII, limited in size and depth, and decides nothing beyond whether an address or one of
   its parts counts as answering. It also reads the laptop's own power, heat, load and memory figures from `pmset` and
   `sysctl`, and the signal, noise, rate and channel of its own Wi-Fi link from `osascript` running one fixed script;
   all by absolute path with no shell, logging only the parsed figures: no serial number, hardware id or address,
   never the network's name or the access point's address, and never a scan. Its log holds where the train went, so it is written under
   `~/train-feed-logger/logs`, never inside a checkout, and is never committed. The browser still asks for no
   location, and the server stores one only as the Journey data paragraph above says.
8. **Dependencies and CI.** No new dependency without a reason in the PR. OWASP/`npm audit` findings at High or above
   block. Workflows declare least-privilege `permissions:`, pin third-party actions, and never print secrets.
   CI and the image install packages without running their install scripts (`npm ci --ignore-scripts`,
   `pip install --only-binary :all:`).
9. **Data.** The watch history is the owner's only irreplaceable data: migrations follow expand-then-contract, and
   deploys take a pre-release dump.

10. **Plex import.** The importer only issues GET requests to `PLEX_URL` (no method writes to Plex), follows no
    redirects, caps response sizes (JSON 50 MB, images 10 MB), and fetches artwork only for `thumb`/`art` values that
    match `^/library/metadata/\d+/(thumb|art)/\d+$`, URL-encoded into Plex's resizer, so it can never be made to fetch
    an arbitrary URL. Stored artwork names are SHA-256 content hashes with a `.jpg`/`.png` extension, validated against
    `^[0-9a-f]{64}\.(jpg|png)$` on every read of `/api/art/{name}` (behind the session), never a path from the request.
    `GET /api/art/{name}?w=` serves a copy of a stored image resized to one of the widths 342, 500, 780 or 1280: `w`
    must equal one of those four strings (anything else is a 400) and the copy is built from the constant, never the
    request. Copies are made on first request with the JDK's own image reader and writer, kept under
    `cache/art/<width>/<name>` and served only while the stored file is there and referenced; nothing is read from a
    path in the request. Size and bit depth are read from the header before anything is decoded: an image over 4096 px
    on either side, over 4 megapixels or deeper than 8 bits, or one the reader warns about, is served as stored, never
    decoded further. At most two resizes run at once (a request that waits 10 s for a slot gets the stored file,
    `no-store`), and the resized cache is capped at 128 MiB, oldest files removed first.
11. **Browser caching.** API responses are `no-store` (Spring Security's default) except: the browse GETs
    (`/api/home`, `/api/films`, `/api/films/{id}`, `/api/people/{id}`, `/api/collections`, `/api/collections/{id}`)
    and `/api/search-index`, which are `no-cache, private` with a weak ETag (the browser keeps a copy and asks the
    server before every use; a 304 carries no body); WebVTT subtitles (`no-cache, private`); artwork, stored or
    resized (`private, max-age=31536000, immutable`, since names are content hashes, or `private, max-age=86400`
    for a copy that could not be resized, `no-store` when the resizer was busy); and the resume still
    (`private, max-age=86400`). HLS playlists and segments are `no-store`. Nothing under `/api/admin`, no session
    route and no mutating response is cached. Any other exception needs a note in the PR.
12. **OpenSubtitles (outbound).** CineFilm's calls to OpenSubtitles go to `https://api.opensubtitles.com` (or, after a
    login, the account's own API host, used only when `base_url` is a plain host name that ends in `.opensubtitles.com`;
    anything else in `base_url` is ignored) and to the one download link each `/download` answers with. Search is
    `GET /api/v1/subtitles` with fixed parameters (`foreign_parts_only=only`, `languages=en`) and an IMDb id that matches
    `^tt\d{1,10}$` (sent as its number). Download is `POST /api/v1/login` (username and password in a JSON body) and
    `POST /api/v1/download` (`{"file_id": n}`, a number from a search reply): nothing in a request comes from the browser.
    Redirects are not followed (a 3xx is an error), connect and read time out at 10 s, at most 1 MB of a JSON reply is
    read (more is an error), requests are paced to under 5 a second and logins to one a second, and 429 and 5xx are
    retried at most three times, except `POST /download`, which costs a download: only a 429 is retried, and a timeout, reset or 5xx is
    never sent again (it may already have been charged). The login token is kept in memory only and a login is made again only after a 401, once.
    **The download link is untrusted**: it is fetched only when it is `https`, has no user info and the default port, and
    its host is a plain name below `opensubtitles.com` (checked before any request, so another host gets none); the fetch
    is a GET that carries neither the key nor the token nor a cookie, sends no `Accept-Encoding`, and at most 2 MB is read
    from the wire (more is an error, enforced while reading). A gzip payload (magic bytes or `Content-Encoding: gzip`) is
    inflated after that with its own 2 MB cap; a corrupt or oversized one is a charged failure, never a refund. The file is parsed as SRT, never
    evaluated, and kept as normalised text (at most 1 MB). All replies are untrusted: a field of the wrong type is dropped;
    text (`release`, 200 characters) is cleaned of control characters and only ever stored and shown as text; a result for
    another film's IMDb id is dropped; a reset time further than 36 hours ahead is not believed. Anything unexpected is an
    outage, never "no results" and never a verdict, and nothing is stored from it. The key is `OPENSUBTITLES_API_KEY`
    (search is off while it is blank); downloads also need `OPENSUBTITLES_USERNAME` and `OPENSUBTITLES_PASSWORD` and are
    off while either is blank. The key, username, password and token never appear in a log, an error message, a cause, a
    URL or a response. Downloads are counted per UTC day (`cinefilm.opensubtitles.daily-download-limit`, 90) in the
    database and stop when OpenSubtitles says its limit is reached, until the time it gave.
13. **TMDB images (outbound).** For the film tint the server fetches each TMDB backdrop once from
    `https://image.tmdb.org/t/p/w300{path}` (`cinefilm.tint.image-base-url`). The path must match
    `/[A-Za-z0-9]+\.(jpg|png)`, or nothing is requested. The request carries no token and no cookie, redirects are not
    followed, the connection times out at 10 s and the read at 30 s, and at most 2 MB is read (enforced while reading).
    The image is untrusted: size and bit depth are read from the header under the resizer's limits (rule 10) before any
    pixel is decoded, and only the colour worked out from it is stored. Logs name the film id, never the address.

## Reporting

Single owner: open a private issue or tell the owner directly. Never put a real secret in an issue, PR or log.
