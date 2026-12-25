# A second viewer, reached from the internet

The owner, 2026-12-09: a second person, a friend who lives a long way away, should be able to watch the library. They
should not have to install anything (no Tailscale app), and they sign in on CineFilm's own sign-in card, in the app's
look. Their sign-in lasts seven days, and only one sign-in of theirs is live at a time, so the account cannot be shared.

**In one line:** add named users with roles (the owner, and viewers who cannot reach Admin or anything private), give
each user their own progress and playback choices, harden the sign-in, and publish the app to viewers only through
Tailscale Funnel, with the app treating every request as public unless it carries a secret that only the tailnet's
Caddy site adds.

## Decisions (owner, 2026-12-09)

1. **The CineFilm sign-in card is the only gate** (option A). No Cloudflare Access or other gate in front of it.
2. **No Cloudflare in the path.** Cloudflare's free-plan terms (Service-Specific Terms, Application Services, "Content
   Delivery Network") require paid services to serve video; a tunnel's traffic goes through the same edge. The DNS
   records stay grey cloud.
3. **The way in is Tailscale Funnel** (not a router port forward): no router change, the home address stays private,
   one command turns it off. Its URL is the host's `….ts.net` name on port 10000, not the custom domain. The name stays
   the same unless the host or the tailnet is renamed.
4. **A viewer's sign-in expires seven days after it was made**, however much it is used; then they sign in again.
5. **One live sign-in per viewer.** Signing in again ends the viewer's older sign-in (its next request gets 401 and the
   sign-in card), so a shared password keeps throwing the other person out. A new sign-in is never refused because an
   old one exists: a lost or wiped phone would otherwise lock the friend out for up to seven days. The owner's own
   sign-ins keep today's rules (30 days idle, any number of devices).
6. **Every extra in "Small extras" is kept** (owner: "keep all the extras").

## Step 0: checks before any code (owner, about 20 minutes)

Nothing of CineFilm's is published. The planner supplies a small loopback-only echo server that prints every request's
headers (for 0.2), and the probes in 0.2 are `curl` from a computer off the tailnet and off the home Wi-Fi (a phone
cannot set headers). First, in the Tailscale admin console: HTTPS certificates and MagicDNS on (they are), and the
`funnel` node attribute granted to dockermacmini in the tailnet policy. Then on dockermacmini, serve one throwaway
file (200 MB of random bytes in an empty folder, `python3 -m http.server --bind 127.0.0.1 <port>`), publish it with
`tailscale funnel --bg --https=10000 http://127.0.0.1:<port>`, and from a phone **off the tailnet and off the home
Wi-Fi** (0.1), then with the echo server in its place (0.2):

- **0.1 Speed.** Download the file and time it. The bar: at least 4 Mbit/s sustained (the 720p rung with room to
  spare). Below 2 Mbit/s, Funnel is not good enough and the owner chooses again (port forward). Also note the home
  broadband's upload figure.
- **0.2 Headers.** Record what the local server sees: the client address, every `Tailscale-*` and `X-Forwarded-*`
  header, whether a client-sent `X-Forwarded-For` is kept, appended to or replaced, and the `Host` the local server
  receives when the client sends `-H 'Host: localhost'` through Funnel. Until this is known, any client address the
  app shows is labelled unverified.
- **0.3 Off again.** `tailscale funnel --https=10000 off`; `tailscale funnel status` shows nothing.

The planner writes the results into this file before U1a-0 starts.

### Step 0 results (2026-12-16)

Done by the owner with the planner's echo server (one Python file that served the 200 MB file and echoed every other
request's headers), the probes from the laptop on the phone's 4G hotspot with Tailscale quit.

- **Policy.** The tailnet policy already grants `funnel` to `autogroup:member` (Tailscale's default entry); MagicDNS
  and HTTPS certificates are on. Nothing was changed.
- **0.1 Speed: passed.** 6.7 Mbit/s sustained over the 200 MB file (one run, strong 4G signal); home broadband upload
  21 Mbit/s (fast.com). Enough for 720p with room; the top 1080p rungs will not always fit, and the player's
  automatic rung choice covers that. Funnel stays the way in.
- **0.2 Headers.** The local server sees `127.0.0.1` as the client (tailscaled is the peer). Funnel adds, on every
  request: `Tailscale-Funnel-Request: ?1`, `X-Forwarded-For: <the client's public address>`, `X-Forwarded-Host`,
  `X-Forwarded-Proto: https` (and `Accept-Encoding: gzip`). A client-sent `X-Forwarded-For: 1.2.3.4` was **replaced**,
  not kept or appended to: Funnel's `X-Forwarded-For` holds an address the client cannot forge. The `Host` is the
  client's own: `-H 'Host: localhost'` arrived as `Host: localhost` and `X-Forwarded-Host: localhost`, so neither may
  be trusted for anything.
- **0.3** Funnel off and the test files removed afterwards.

What that settles in the sections below: the tailnet site refuses any request carrying `Tailscale-Funnel-Request`;
the recovery site stays (Funnel always adds headers it refuses); the client address is verified, so the backoff
counts per address; and the public Caddy site sets `Host` and `X-Forwarded-Host` itself (U6).

## Where the request came from (fails closed)

- The tailnet Caddy site (`{$CINEFILM_DOMAIN}` only, bound to the tailnet addresses) adds `X-CineFilm-Trusted:
  <secret>`, replacing any incoming copy. The secret is a new value in the server's `.env`
  (`CINEFILM_INGRESS_SECRET`: 32 or more characters of `[A-Za-z0-9]`), passed by name to the proxy and the app in
  `deploy/docker-compose.yml` (`${CINEFILM_INGRESS_SECRET:?…}`, like the other proxy keys), checked by
  `scripts/deploy.sh`'s pre-pull guard (exit 4) and by the proxy's `entrypoint.sh` for charset and length as the
  Cloudflare token is, and never printed (Caddy substitutes `{$VAR}` before parsing, so a stray character would be
  Caddyfile syntax). The prod profile refuses to start without it or below 32 characters. The app compares it in
  constant time (`MessageDigest.isEqual`). Every site's access-log filter deletes the header.
- **A request without the right secret is public.** A Funnel mistake (the wrong port, or funnelling `8090` straight
  to the app) then publishes only what a viewer may reach. To keep that true for the rest of the app: `/actuator/info`
  (full commit, `management.info.git.mode=full`) is refused on public requests (`post-deploy-smoke.sh` sends the
  header); `/actuator/health` stays open (the container's health check calls it without the header, and it shows no
  details). The tailnet site matches only the custom domain, but that alone does not keep Funnel out: step 0.2 showed
  Funnel passes the client's own `Host` through, so a Funnel client can send the custom domain. What keeps a
  misdirected Funnel from getting the secret is that the tailnet site refuses (403) any request carrying
  `Tailscale-Funnel-Request`, the marker step 0.2 found on every Funnel request; a `caddy-config` test sends
  `Host: {$CINEFILM_DOMAIN}` with `Tailscale-Funnel-Request: ?1` and expects 403.
- **The `tailscale serve` fallback on 8443 is retired in U1a-0**, the PR that makes the app fail closed (it reaches
  the app without Caddy, so from then on it is public to the app), and the owner runs `sudo tailscale serve
  --https=8443 off` once it is deployed. **In its place, a recovery way in that publishes nothing:** a third Caddy
  site, plain HTTP on `127.0.0.1:<recovery port>` (far from the public site's port), that adds the secret and needs no
  certificate. It answers only when `Host` is `localhost` or `127.0.0.1` (any port) **and** the request carries no
  `X-Forwarded-For`, `X-Forwarded-Proto`, `Forwarded` or `Tailscale-*` header (Funnel's proxy adds forwarding headers;
  a browser through `ssh -L` sends none), else 403, whatever step 0.2 finds, so an HTTP Funnel command that names its
  port by mistake publishes nothing trusted (a TCP-mode Funnel would pass the client's headers through untouched,
  which is one more reason `operations.md` says never to serve or funnel it) (step 0.2 showed Funnel adds
  `X-Forwarded-For`, `X-Forwarded-Proto` and `Tailscale-Funnel-Request` to every request, and passes a client's own
  `Host: localhost` through, so the header refusal, not the `Host` check, is what keeps Funnel out); a
  `caddy-config` test covers each case. It works when DNS fails or the Cloudflare token is revoked or expired, but not
  when Caddy itself is down (a malformed token or a failed tailnet bind stops the whole container): then the owner
  fixes it over ssh from the logs, as today, with no browser way in meanwhile (accepted). Nothing serves or funnels
  it; the owner reaches it only through `ssh -L <local port>:127.0.0.1:<recovery port> dockermacmini` and a browser on
  `http://localhost:<local port>` (`operations.md` "When the domain fails", replacing the `:8443` lines at :20 and
  :491). The runbooks that sign in as the owner with curl on `http://127.0.0.1:8090` (credits dataset start and stop,
  auto-candidates) use the recovery port. A `caddy-config` test proves it binds only `127.0.0.1`, and `operations.md`
  says never to serve or funnel it.
- **On a public request:** a sign-in with a blank name or the owner's name is refused before any password is checked,
  with the same 401 body and the same timing as an unknown name (a dummy bcrypt), and it counts in the backoff; an
  existing owner session (a replayed cookie, the train viewer's kept profile) gets 401 on every route; a viewer gets
  the viewer allowlist.
- **Dev and tests.** The dev profile binds `server.address=127.0.0.1` and treats loopback requests without the header
  as trusted, judged by the socket peer (not `X-Forwarded-For`, which `forward-headers-strategy=native` believes from
  any private address); the exception is off whenever `prod` is active. Tests: one test meta-annotation carries
  `@TestPropertySource` with a test secret and an `@Import` of a test configuration whose `MockMvcBuilderCustomizer`
  adds the header to every MockMvc request; U1a-0 applies it to every class that builds MockMvc (`grep -l
  'WebMvcTest\|AutoConfigureMockMvc'`): the 33 `@WebMvcTest` slices (none uses `@ActiveProfiles`, five do not import
  `SecurityConfig`), `ApiTestBase`, `IntegrationTestBase` (whose eight tests run only in CI, so a local green proves
  nothing for them), `AuthApiTest`, `RouteSecurityDriftTest`, `ActuatorTest`, `SpaFallbackTest` and `DevSeedTest`. The
  real-port tests (`SessionCookieTest`, `BrowseCachingTest`, `CompressionTest`) add the header to each request they
  send. Public-mode tests send a wrong value (a default header cannot be removed per request) or build their own
  MockMvc.

## Data model (migration numbers fixed here; a later merge renumbers if the order changes)

The drift check took V42, so every number here is one higher than first planned.

Every migration here is **expand-only** (`dev-and-testing.md`, "Migrations"): the previous image must still start and
work if a release is rolled back. Old tables and columns stay until U7, a contract PR in a later release.

- **V43 (U1a-1) `app_user`**: `id`, `name` (unique, case-insensitive, 1–40 characters), `role` (`OWNER` or `VIEWER`),
  `password_hash` (bcrypt via Spring's `DelegatingPasswordEncoder`; null for the owner), `access_until` (nullable),
  `disabled`, `created_at`. The migration inserts the owner as id 1, name `owner`, then
  restarts the identity (`ALTER TABLE app_user ALTER COLUMN id RESTART WITH 2`: PostgreSQL does not advance it for an
  explicit id, so the first viewer would collide); an `IntegrationTestBase` test creates a viewer after the
  migrations, so CI proves it on PostgreSQL. The owner's password stays
  `CINEFILM_PASSWORD` (`PasswordChecker`): the owner never goes through the encoder, and a null or blank password is
  refused before any check.
- **V44 (U2a-1) `user_playback_state`**: a new table with `user_id` (references `app_user`, `ON DELETE CASCADE`) and
  primary key (`user_id`, `edition_id`); `playback_state`'s rows copied as user 1. The code moves to the new table;
  `playback_state` is left as it is (a rolled-back image reads and writes it: it misses what was watched since and has
  stale rows where editions were joined or edited since; going forward again needs the step in `operations.md`
  "Roll back", as the copy runs once), and its
  foreign key to `edition` stays as it is (unnamed, and named differently by H2 and PostgreSQL, so it cannot be
  re-made portably): until U7 drops the table, the new code keeps deleting `playback_state` rows by edition (a native
  query, as the entity has moved) before deleting editions (`EditionJoin`, `EditionArranger`), as today (test: join
  and arrange an edition that has a pre-V44 row). **Both new tables cascade from the library too**
  (`user_playback_state.edition_id` → `edition`, `user_film_choice.film_id` → `film`, `ON DELETE CASCADE`): a
  rolled-back image knows nothing of them and deletes editions and films after clearing only the old tables.
  Built in U2a-1: the new table also has an index on `edition_id` (the primary key leads with the user). The three
  reads that ask about anyone (`findInProgressEditionIds`, `findLatestLastPlayedAt`,
  `countInProgressAtOrPastMarker`, which counts an edition once) read every user's rows already. Since U2c a join, a
  split and an arrangement fold, split, carry and clamp each user's states on their own; deleting an absorbed or emptied
  edition takes every user's row for it, after what lives on has been carried.
- **V45 (U2a-2) `film_preference` split**: its shared part stays (`default_edition_id`, `default_edition_chosen`,
  written by the scan and Admin only); the per-user part moves to a new `user_film_choice` (`user_id` with `ON DELETE
  CASCADE`, `film_id`, `last_edition_id`, `quality`, `audio_stream_id`, `subtitle`), copied as user 1; the old columns
  stay (U7 drops them), unused by the new code. A viewer's `PUT /api/films/{id}/preferences` never touches the shared
  default (today `PreferencesService.update` sets it when null).
  Built in U2a-2: the new table has an index on `film_id`; `last_edition_id` and `audio_stream_id` have no foreign key
  (as before: they are moved after the edition is deleted, and a stale edition is ignored on reading). Only rows with a
  choice are copied. Joins, merges, refreshes and Edit editions act on every user's choices, so nothing of this waits
  for U2c. U2c also made the scan's split clear `default_edition_chosen` along with a default it clears, so
  `refreshDefaults` picks one again. After a rollback the runbook step carries only films that had no choice yet; a change to an existing one is
  lost.
- **V46 (U3) `playback_health.user_id`** (not null with `DEFAULT 1`, so the previous image's inserts still work;
  `ON DELETE CASCADE`). Journeys link only the
  owner's records.
- **V47 (U5a) `app_user.sign_in_version`** (not null, `DEFAULT 0`): carried in the principal and compared on every
  request; a password reset, a disabling and the re-opening of access that had ended raise it, which is what beats a
  sign-in still in flight.
- **V48 (U5a) `sign_in_event`**: `user_id` (nullable for unknown names, `ON DELETE CASCADE`), time, outcome, client
  address (Funnel's `X-Forwarded-For`, which step 0.2 showed the client cannot forge), user agent; kept 90 days. Deleting a viewer removes all their rows by cascade. Built in U5a: the owner's sign-ins are not logged; refused passwords and one row per lockout are (never the typed name); at most 1,000 rows with no user and 200 of each outcome per viewer, written by a background thread so that no answer waits. The Admin to-do is `todo.signInTries` in the summary: 10 refused tries at viewers' names in 24 hours.
- `server_setting`, the library, subtitles, credits and everything in Admin stay shared, as they are.

## Behaviour

- **Sign-in.** The card asks for name and password. A blank name means the owner (tailnet only). `GET /api/session`
  also answers `name` and `role`. The replay stand-in's `/api/session` gains both, and the train viewer's `readAnswer`
  (`scripts/replay/viewer.mjs`, which today accepts only `{authenticated}`) accepts the extra keys while still
  requiring a boolean `authenticated` (U1a-1, with its tests and the Shell suite). Viewers are created in Admin: the
  server makes the password (16 random characters from a 32-character alphabet without look-alikes, shown in four
  groups: 80 bits), shows it once, stores only its
  hash; the owner sends it to the friend. "Reset password" makes a new one and ends the viewer's sign-in.
- **The principal.** A sign-in stores the user id and sign-in time in the session's authentication (a small principal
  record, not a bare name). Tests build it through one shared test helper; the 33 `@WebMvcTest` slices get
  `SecurityConfig`'s new collaborators from one shared test `@Import`; the ~280 `user("owner")` post-processors move to
  the helper.
- **Every request re-checks the user** (one filter, U1b): the sign-in is under seven days old, the user exists, is not
  disabled, is before `access_until`, and still has the session's role; otherwise the session is ended and the request
  gets 401. A short cache (seconds) is fine. A viewer session's `maxInactiveInterval` is set to the time left. The
  cookie keeps today's `Max-Age`; a stale cookie just gets 401.
- **One live sign-in.** A registry of live sessions by user, kept current through `changeSessionId` and session
  destruction (an `HttpSessionIdListener` and `HttpSessionListener`). A viewer's new sign-in invalidates their older
  session. Sessions stay in memory, as today. MockMvc's sessions fire no listeners, so the registry is proved in a
  `RANDOM_PORT` test like `SessionCookieTest`.
- **Wrong passwords.** Names are never counted: a generated password defeats distributed guessing, and the throttle
  only has to slow one source and must never let a stranger lock a viewer out. In memory (a restart clears it), one
  count per source: trusted or public, and the client address (`request.getRemoteAddr()` behind Tomcat's remote-IP
  handling; a public IPv6 address by its /64, an IPv4-mapped one as IPv4, anything unreadable as one source). After 5
  failures each further try waits twice as long (1 s, 2 s, 4 s …, capped at 1 minute), refused with 429 before any
  look-up or hashing; a success takes back only its own try, and a count goes an hour after its latest failure. At most
  1,000 sources: the fewest failures goes first, oldest on ties. At most 4 hashes run at once, one to a source, public
  tries 3 of them; a try refused for that is 429, `Retry-After: 1`, and not counted. Every name, the owner's on a public
  request included, gets the same answers. **Limits:** many addresses can guess in parallel, and one IPv6 customer can
  own thousands of /64s, so many addresses can be one person; they can keep the three checks busy, so a viewer cannot
  sign in (the owner, and a viewer already signed in, are unaffected). A stranger behind a viewer's own address (carrier
  NAT, shared Wi-Fi) can keep them out for as long as they persist.
- **What a viewer may call (deny by default).** An allowlist in `SecurityConfig`, built into the existing
  `RouteSecurityDriftTest` so every mapped endpoint must be owner-only or on it. It includes `GET` on the catalogue
  (films, people, collections, search, `search-index`, home, artwork, stills, subtitle files), `GET
  /api/editions/{id}/stream` (direct play) and `/still`, their own playback writes (`/api/editions/{id}/progress`,
  `/watched`, `/continue-watching`, `/playback-state`, `/api/films/{id}/preferences`), HLS sessions (create, playlist,
  segments, `DELETE /api/sessions/{id}`), `PUT /api/playback-health/{id}`, and `/api/session` (all three methods). The
  planner lists the exact patterns from the controllers in U1a-1's brief. **Owner-only though outside `/api/admin`:**
  `GET /api/journeys/link-map` (the owner's tracks; the player's `loadLinkMap` already turns a 403 into none), and
  every read of playback records, journeys and train files.
- **Per-user caches** (U2b). `SearchIndexCache` memoises one index whose entries carry `left` and `at` (progress); it
  becomes per user (or a shared index plus a per-user overlay), every invalidation clears all users, and a two-user
  API test proves neither sees the other's progress. U2b checks every other memo for per-user data the same way.
- **Library changes act on every user** (U2a-1, U2a-2, U2c). The scan and Edit editions clear or remap last edition,
  audio and subtitle (`LibraryGrouping`, `LibraryIngest`, `EditionJoin`) and fold, split and clamp states
  (`EditionJoin`, `EditionArranger`): these act on all users' rows, not the owner's.
- **Sessions and the GPU** (U3). `SessionSpec` carries the user. Starting a session ends only the same user's sessions
  of that edition (today every session of the edition), and the `remembered` list follows the same rule. A viewer has
  at most one live session. `MAX_SESSIONS` (3) stays, but a viewer's session never evicts the owner's: when only owner
  sessions could go, the viewer gets 503 (the player's existing "unavailable" path). These rules hold in all three
  places a session is made or pushed out: `create`, the rebuild of a quiet session (which also checks the caller owns
  it), and `evictIdle`. Playlist, segment and end requests check the session is the caller's. Each path has a test.
- **Playback records** (U3). `PUT /api/playback-health/{playbackId}` refuses an id whose existing row belongs to
  another user (404). Built in U3: the 2,000-row cap is counted and trimmed per user, so a viewer's records never
  push out the owner's; "playing now" stays everybody's (it carries Admin's Stop), one row per user and edition; over
  the `hls/` cap a viewer's idle sessions go first, and the owner's only while the files that are not the viewers'
  pass the cap; beyond the 8 remembered sessions a viewer's is forgotten before the owner's.
- **Front end** (U4). The card gets the name field; a 401 anywhere shows the card (today's `useSignInRecovery` path);
  the 429 copy is "Too many tries. Wait a moment and try again." By role, a viewer does not see Admin or the parts of
  other screens that call it (`useSubtitleWrong` in the player; `EditEditions`, `FixMatchPanel` and `SubtitlePicker` on
  the film page; U4's brief lists them all from a grep for `/api/admin` callers). A missing `role` counts as a viewer.
  `frontend/src/api` and `frontend/src/state` stay free of JSX. A change to `resources.js` also runs the Shell suite
  (`scripts/test/replay/guard.test.mjs`). Accepted limit: a tab already open when someone else signs in in another tab
  of the same browser keeps the first person's screens until it is reloaded.

## Small extras that limit the risk (owner: keep all)

- **See every sign-in.** Admin's People page lists each viewer's sign-ins and refused tries from `sign_in_event`. Ten
  refused tries at viewers' names in 24 hours add an Admin to-do (`AdminTodoRules`); tries at other names and lockouts
  are in the lists only, since strangers trying a public site would keep a to-do lit and hide a real attack. (U5a, U5b)
- **An end date.** A viewer's "access until" date; past it every request of theirs gets 401. (column U1a-1, check U1b,
  field U5a and U5b)
- **One-click stop.** People has "Sign out and disable"; `operations.md` gives the one command that takes the whole
  public way in down. (U5a, U5b, U6)
- **Nothing private reaches a viewer.** The allowlist keeps out Admin, playback records, journeys, train files, the
  link map and modem samples; a viewer's own records are write-only. (U1a-1)
- **Not listed by search engines.** The public site answers `X-Robots-Tag: noindex` and a `robots.txt` that disallows
  everything. No `Strict-Transport-Security` (it would cover the whole host name, every port, and other projects are
  served there over plain HTTP; decided in U6). This does not hide the host: its certificate is in the public
  Certificate Transparency logs, so scanners will find it, which is why the sign-in is hardened. (U6)
- **No password in the open.** The viewer's password is shown once in Admin and never logged; the sign-in body is kept
  out of every log (test in U1a-1).

Later if wanted, not cheap: passkeys in place of the password; a country block (needs a GeoIP database and a verified
client address).

## The public Caddy site (U6)

A second site in the same Caddy container, bound to `127.0.0.1` on a new port, plain HTTP (Funnel ends TLS):
`trusted_proxies 127.0.0.1/32`; deletes any incoming `X-CineFilm-Trusted`; sets `X-Forwarded-Proto: https` so the
cookie stays `Secure`; sets `Host` and `X-Forwarded-Host` to the fixed `….ts.net` name (step 0.2: Funnel passes
the client's own `Host` through), and the app never builds a link or makes a decision from either; keeps Funnel's
`X-Forwarded-For` (Caddy appends `127.0.0.1`), with a `caddy-config` test that it reaches the app, since without it
every public request would show `127.0.0.1` and the per-address backoff would collapse into one count; forwards everything except `/actuator*` (404), so the front end's own routes (`/films/12`,
`/library` …, served by `SpaFallbackConfig`) still load; the same access-log filter as the tailnet site; the noindex
and HSTS headers (HSTS dropped when built, below). Funnel publishes that port only: `tailscale funnel --bg --https=10000 http://127.0.0.1:<port>`.
`operations.md` says never to point Funnel at anything else.

Built (U6): the port is 8750. The name is `CINEFILM_PUBLIC_HOST` in the server's `.env` (optional, a lower-case `….ts.net`
name checked by `entrypoint.sh` and `deploy.sh`); without it the site refuses everything. The entrypoint chooses which of
two Caddyfile snippets the site imports, so it is shut unless a good name opened it. Caddy sends the app
`X-Forwarded-For: <client>, 127.0.0.1`, and Tomcat's remote-IP handling takes the client (the last address that is not
internal), so no application change was needed. `/actuator` is matched as a cleaned path, ignoring case, and any path
with a `;` is refused too (Tomcat drops it from a segment).

No HSTS, against the text above as first written: it binds the host name on every port, and other projects on the host
are served over plain HTTP, so the app's own header is removed there. Request bodies over 64 KB are refused (413), and
the app reads a sign-in body no further than 4,096 characters before parsing it.

**What the planner checks from outside after the release** (commands in `operations.md`, "The public way in"):

- the sign-in card shows, with noindex, no HSTS at all, and `robots.txt`;
- Funnel's client address reaches the app (the access log, and Admin → People's sign-in list);
- forged `X-Forwarded-For` values do not escape the wait after wrong passwords (429);
- the owner's sign-in is refused there, and an owner cookie gets 401;
- `/api/admin/summary` is 401 and `/actuator/info` 404;
- a deep link loads, and a viewer can play a film and seek in it;
- the tailnet site and the recovery site behave as before.

## Rules rewritten, each in the PR that changes the behaviour

- **U1a-0:** `SECURITY.md` rule 6 and its header lose the 8443 fallback and gain the trusted secret.
- **U1a-1:** `SECURITY.md` threat model ("single-user") and rule 1 (one password → the owner's password plus viewer
  accounts with hashed generated passwords, the allowlist, the backoff); `CLAUDE.md`'s "Single user, one password"
  invariant.
- **U5a:** rule 5 gains one exception: a viewer's generated password is shown once to the owner in Admin.
- **U6:** rule 6 (tailnet only → the app is published to the internet only through Funnel to the loopback public
  Caddy site; no Cloudflare proxying or tunnel, no port forward, no listener on `0.0.0.0` or the LAN). Nothing is
  published until U6 is merged and released and the owner runs the command.

## PRs (each 1,500 changed lines or fewer; the order is the build order)

- **U1a-0 trusted ingress (backend + deploy + docs).** Shipped as #529 (proxy) and #562 (app). The secret end to end (compose, `deploy.sh`, `entrypoint.sh`,
  the tailnet site, log filters, `caddy-config` tests), the recovery site and its tests, the app's public/trusted
  filter and prod start-up check, the `/actuator/info` refusal and the smoke test's header, the dev and test profile
  rules with the MockMvc customizer, the 8443 retirement and the runbooks. No users yet: a public request simply
  cannot sign in.
- **U1a-1 users, sign-in, allowlist (backend, V43).** Two PRs: U1a-1a moves the tests' sign-in to one helper;
  U1a-1b is the rest. `app_user`, the owner row, name + password sign-in, the principal
  record with the shared test helper and `@Import`, `name`/`role` in `/api/session`, the viewer role, the allowlist in
  `RouteSecurityDriftTest`, the public-request rules for the owner, the null-password refusal, its rule rewrites.
- **U1b the sign-in's limits (backend).** The per-request user check, one live sign-in with its listeners and its
  `RANDOM_PORT` test, the backoff and the bcrypt cap.
- **U2a-1 `playback_state` per user, owner only (backend, V44).** The migration, the new entity on
  `user_playback_state` with its composite key (`@IdClass`), every
  caller moved to the owner (`EditionArranger`, `EditionJoin`, `PlexFilmWriter`, `LibraryLoader`, `PlaybackService`,
  `DevSeed`, the repository's JPQL); bulk library operations over all users. Behaviour unchanged.
- **U2a-2 the `film_preference` split (backend, V45).** `user_film_choice`, `PreferencesService` (never the default for
  a viewer), the clears and remaps in `LibraryGrouping`, `LibraryIngest` and `EditionJoin` over all users, `FixMatch`
  reading the shared default.
- **U2b readers choose (backend).** The signed-in user for `PlaybackService`, `PreferencesService`, `FilmMapper`,
  `FilmView`, `BrowseRules`, `LibraryLoader`, home rows and the search index (per user); any user for
  `credits/PlaybackGuard`, `CreditsApplier` and `CreditsDetectionService.findInProgressEditionIds`; each says why in
  its Javadoc; the other memos checked. In both `user_film_choice` and `user_playback_state`, two simultaneous first
  writes for one user and film (or edition) must not give a 500 or lose a field, and two concurrent updates must not
  overwrite each other's fields.
  Built: the controllers pass the session's user id down; a request's write reads the row `FOR UPDATE`, and only when
  there is none makes it with `ON CONFLICT DO NOTHING` (H2 in PostgreSQL mode has it too) and reads it again; the
  owner's shared default is made the same way, and locked before the choice row, the order library changes write them
  in. Only requests take turns this way: library changes and the Plex import still read without a lock, as before. The
  search index is memoised per user, at most 8, all dropped together by any invalidation.
- **U2c library folds per user (backend).** `EditionJoin`/`EditionArranger` fold, split and clamp each user's states
  separately, with two-user tests.
- **U3 records and sessions (backend, V46).** `playback_health.user_id` and the other-user refusal, journeys and
  Admin's playback charts the owner's only, the session rules in all three paths.
- **U4 the card and the viewer's app (frontend).** Built beside the U2s (different files).
- **U5a People, backend (V47, V48; four PRs: ending a sign-in for good, managing viewers, removing them, the sign-in log).** Create (password shown once), reset, sign out and disable, delete, access until,
  `sign_in_event` and its list, the to-do. A password reset must also defeat a sign-in already in flight with the old
  password (ending the user's sessions misses one that is registered just after). The generated password is 16 random
  characters from a 32-character alphabet without look-alikes, shown in four groups (80 bits), and a viewer's password
  cannot be chosen by hand: the throttle relies on that.
- **U5b People, frontend.** The People page in Admin.
- **U6 the way in (deploy + docs).** The public site, rule 6, `operations.md` (the Funnel command, how to turn it off,
  how to add the friend). After the release the owner runs the Funnel command; the planner checks from outside: the
  card shows, Funnel's client address reaches the app and a forged `X-Forwarded-For` does not (Caddy replaces the
  header from a proxy it is not told to trust, which would make every public client one source to the throttle), the
  owner's sign-in is refused there, an owner cookie gets 401, `/api/admin/summary` and
  `/actuator/info` are closed, a deep link loads, a viewer can play a film.
- **U7 contract (backend).** Drop `playback_state` and `film_preference`'s per-user columns, once no running image
  reads them: built after U6, and released at least one release after the one that carried U2a-2.

Order: U1a-0, U1a-1, U1b in turn. U2a-1 after U1a-1; U2a-2 after U2a-1; then U2b and U2c. U3 after U2a-1. U4 beside
the U2s. **U5a and U5b only after U2b, U2c, U3 and U4**, so no viewer can exist before their data is their own. U6
after everything; U7 in a later release. Thirteen PRs. The two most likely to grow past 1,500 lines are U1a-1 (the
test helper move) and U2a-1 (36 test files touch the entity): their builders stop at 1,200 and the planner splits again.

**Rollout.** Before the release carrying U1a-0 reaches the server, the owner adds `CINEFILM_INGRESS_SECRET` to
`~/cinefilm/.env` (the planner gives the one-line command that makes it, before tagging), and once it is deployed
runs `sudo tailscale serve --https=8443 off`.

## Not in this plan

- More than a handful of viewers, self sign-up, email, password changes by the viewer.
- Per-viewer libraries (the friend sees every film).
- Watching together (synced playback).
- The Apple TV app's sign-in.

## Risks

- **Funnel's bandwidth.** Tailscale documents no figure. Step 0.1 measures it; if viewings stall later, the fallback is
  the port forward (a new decision, and a new rule 6).
- **Two encodes at once.** The server has not run two films' encodes together on the GPU in production. U3's builder
  checks it on the dev profile; the owner watches the first evening both are watching.
- **The owner's home upload** is shared between the friend and the owner away from home; the player adapts.

## After U6: fixes from the whole-feature tests (2026-12-25)

A security review, an attack on the proxy and a run on real PostgreSQL, all of the finished feature before its release,
found the following. Three PRs, sharing no source files.

**F1. A rollback never leaves an old release behind the public site** (scripts and runbook). v0.15.12 and older have
no ingress check, and `auto-rollback.sh` changed only the app, so the new proxy would have served an old app through
Funnel. For such a target the script now closes the public site before the app is changed: the proxy goes onto the
target's image (no listener on 8750), confirmed with `docker inspect`; else it is stopped, confirmed; else the app is
not changed and it exits 2. `deploy.sh` always starts the app first and the proxy only if that worked, and refuses
such a release while a release after v0.15.12 is recorded or its proxy is there, or when it cannot tell (going back is
the rollback script's job). A verified rollback that changed the proxy also warns when the proxy is not healthy.
Rolling back to a newer release is unchanged, and so are the exit codes. A rollback cannot turn Funnel off itself
(`sudo`).

**F2. Backend limits.**

- Subtitle extraction: at most two at once, first come first served, and one per track however many ask. A request waits
  up to 70 s for a slot (one extraction may take 60 s, and the player never asks again for a track that failed), then 503.
  Accepted: a viewer asking for many tracks not yet extracted can make the owner's wait.
- A viewer's streams end with the sign-in they were made under: at a newer sign-in, at sign-out, and when a request
  arrives with a sign-in that no longer stands. The owner's are never ended this way. Accepted: a stream still being
  created on the old device at that moment is left to the idle stop.

**F3. Frontend.**

- A film that was playing when the sign-in ran out plays on after signing in again, however many requests were refused
  in between. A paused film stays paused.
- The remembered "train" and "away" answers belong to one person on a shared browser. They are cleared when somebody else
  signs in. Accepted: an answer read or saved before the app knows who is signed in, or saved by a second open tab;
  and a new viewer given a removed viewer's name counts as the same person.
