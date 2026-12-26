# The home replay

Written 2026-11-16. A measuring rig the owner runs by hand on the laptop: `scripts/replay/`. It is not part of the
app or its image, and nothing in CineFilm depends on it. `home-replay-plan.md` is the plan that put it in git.

## Why

A train is not reproducible, and journeys are scarce (`train-link-plan.md`). The first train viewing left a
playback-health record that says, minute by minute, what the link carried and how the film fared. The rig plays
that link back at home: the real player watches a stand-in film that arrives at the pace the train managed. A
change to the player's rules can then meet a known bad journey before it meets a real one.

## What is real and what stands in

| | |
|---|---|
| **Real** | The app itself: the Player screen, the hls.js engine and its rules, the speed probe and the playback-health recorder, built for production from this checkout (`drive.mjs` runs Vite's build into `scripts/replay/dist/`) and run in the installed Chrome, headless, with a throwaway profile (`cdp.mjs`). The driver only looks at the page every five seconds; it clicks once, to wave away the "Where are you watching?" card. |
| **Stand-in: the server** | `standin.mjs` answers the few API calls the Player makes (the film, the session, progress, the health report) and serves the film. No CineFilm server, no sign-in, no watch history. It listens on `127.0.0.1` only. |
| **Stand-in: the film** | A 1080p source as `Ladder.java` and `Rung.java` ladder it: the original copied at 10 Mbit/s, then 720p, 480p, 360p and the 352p floor, with playlists written as `PlaylistWriter.java` writes them and four-second MPEG-TS segments of H.264 and AAC (`ts.mjs`). Every segment is the same four seconds of a drawn picture and of AAC noise with its own time stamps, padded to the size its rung's average bitrate implies, times 1.08 for the wrapping. The noise is made at the rung's own audio rate (64 kbit/s on the 352p floor, 96 on 360p, 128 on the others, 48 kHz stereo), so the sound weighs what the rung's does and Chrome's audio buffer, which binds before the video's, fills as it really does (`train-lookahead-plan.md`, step 0.2); the picture's padding makes up the rest of the size. |
| **Stand-in: the link** | One shared allowance for everything the player asks for (`link.mjs`): API answers, playlists, segments and the speed probe. It is refilled at the trace's rate for the current replay minute, saves no more than a twentieth of a second of it for later, and gives nothing at all in a dead minute. Each answer first waits 115 ms, the round trip the record measured. The app's own files are served at once: loading the app is not under test. |

## The link, one figure a minute

`trace.mjs` rebuilds the link from the record of 12 November (`scripts/replay/record/train-2026-11-12.json`),
whose minute rows hold the median of the speed samples, the quality played, the milliseconds the picture moved
and the milliseconds it stalled. The record was made under the rules of that day: a two-minute buffer and a 360p
floor.

- **A minute with 5 s or more stalled:** the buffer was empty, so what played is what arrived. The link carried
  the seconds that moved, over 60, times the rate of the quality played, times 1.08 for the MPEG-TS wrapping.
  Nothing moved means nothing arrived. (A minute that was mostly paused is not read this way.)
- **A clean minute:** the median of its speed samples. That overstates what a film gets, because a sample times
  a segment from its first byte and leaves out the wait before it. So there are two traces: `sampled` takes clean
  minutes at the sampled figure, `cautious` at 0.6 of it. The 0.6 is a guess, not a measured limit.
- **A minute with no sample or no row** takes the lower of its neighbours.

`node scripts/replay/trace.mjs` prints both traces. Inside the six bad spells both average about 0.3 Mbit/s, the
figure `train-link-plan.md` reached by hand.

## Running it

Once, after a fresh checkout: `npm ci` in `frontend/`. Chrome must be installed in `/Applications`, and Node must
be 22 or newer; nothing else is installed.

    node scripts/replay/drive.mjs --start 24 --minutes 15 --trace sampled --name smoke

| Option | |
|---|---|
| `--start` | The record minute to begin at; 0 is 17:56:53 on 12 November (`node scripts/replay/trace.mjs` lists them). Default 0. |
| `--minutes` | How long to run. A replay runs in real time: the whole viewing is `--start 0 --minutes 143`, two hours and 23 minutes. Default 15. It must end within the trace (152 minutes for the record's two traces, 400 for a flat or jitter one). |
| `--trace` | `sampled`, `cautious`, `flat:<kbit/s>` for a steady link (for checking the rig itself), or `jitter:<kbit/s>:<spread>` (spread 0 to 0.99): one figure a minute drawn evenly from kbit/s x (1 - spread) to kbit/s x (1 + spread) from a fixed seed (`JITTER_SEED` in `trace.mjs`), so two builds meet the same link. Default `sampled`. |
| `--name` | The folder under `scripts/replay/out/` for the results: 1 to 60 letters, digits, dots, dashes and underscores. Default `run-<start>-<minutes>-<trace>`, with the colons of any trace written as dashes. |
| `--wire` | How heavy a segment is, as a multiple of its quality's average bitrate. Default 1.08, the weight the trace assumes; `--wire 1` is the bare average. |
| `--fill` | `media` (the default: padding inside the picture's stream, which the browser keeps) or `null` (padding the player's demuxer throws away, so the browser's buffer stays tiny however heavy the quality). |
| `--tmp` | Where the browser's throwaway profile is made and removed. Default: the system's temporary folder. |
| `--encoder` | `off` (the default), or how many times faster than real time the server's encoder runs, 1 to 200 (about 19 at 480p on the real one). Off, every segment is there at once. On, the server's one encoder playhead per session is modelled (below). |
| `--encoder-start-ms` | With `--encoder`: the time from an encoder run's start (a new session or a restart) to its first segment, in ms, 0 to 60000. Default 0. The real server's value (ffmpeg's spawn and seek) has not been measured: a run of the journeys should try a few values. |
| `--away`, `--positions`, `--map` | Give the player a train to look ahead from: see "A train for the look-ahead" below. |
| `--fragments` | Pace the link by a viewer run's own segment log, second by second, in place of `--trace` and `--record` (both refused with it, as are `--positions` and `--map`: they sit on a record's clock). Outside any checkout; needs `--out-dir`. See "Pacing by a viewer run's fragments". |
| `--record` | Pace the link by this record file, outside any checkout, in place of the repository's own (12 November). Needs `--out-dir`. See "Riding a journey". |
| `--ladder` | With `--record`, needed: which ladder the record's viewing played on, `2026-11-12` or `current`; refused without `--record`. See "Riding a journey". |
| `--out-dir` | A folder, outside any checkout, to put the run's folder in (`<out-dir>/<name>`). **A run given `--positions`, `--map` or `--record` needs it** and is refused without it; `scripts/replay/out/` keeps position-free results only. See "Riding a journey". |
| `--session-expiry` | With `--encoder`: after this many minutes (1 to 60) with no request a session is rebuilt, as the real server's is after ten. Default off. See "The server's one playhead". |
| `--short-buffer` | Run the app with the player's short buffer on (`short-buffer-plan.md`). The option is an engine argument no caller sets, so the rig builds the app apart, into `scripts/replay/dist-short`, with a Vite plugin (`short-buffer.mjs`, config `vite.short-buffer.config.mjs`) that turns the engine's `shortBuffer = false,` default to true in memory; the build fails when the engine has no such line, so a run never goes on with the option off. The summary's first line ends `, short buffer on`. The ordinary build in `dist` is never touched. |
| `--rebuild` | Build the app again first. Use it after the checkout changes. |

The stand-in uses port 5301 on `127.0.0.1`, so one replay runs at a time; a second one stops with an error
before it starts a browser. Chrome picks its own debugging port, also on `127.0.0.1`, and the rig reads which
from the throwaway profile, so it can only ever talk to the Chrome it started. No host name but `localhost`
resolves in that browser (but see "A train for the look-ahead" for the one the feed's host may be mapped to): the app's one outside request, the operator lookup, fails as it would with no
internet, which is why the record a replay makes says `unknown` where a train viewing says `train`. (An address
written as numbers would still be reached; the app asks for none.)

Once the driver has looked at the film for the first time, five seconds in, Ctrl-C ends a replay early and
still writes its results. In a terminal the same Ctrl-C reaches Chrome too, so the player's last report may not
be sent: the summary then uses the last one it sent by itself, which can be up to about a minute old (the player
sends one a minute). Before that first look a Ctrl-C just stops the run and nothing is written, so an earlier run
of the same name stays as it was. A second Ctrl-C quits at once and writes nothing; Chrome's throwaway profile
may then be left in the folder it was made in (`--tmp`, by default the system's temporary folder).

The driver ends with code 0 when the run reached its end or was stopped by a Ctrl-C (also when Chrome went away
with that same Ctrl-C), and 130 after a second Ctrl-C. It ends with 1 when it failed with no Ctrl-C behind it:
an option it refuses, another replay already running, a build or a film's picture that cannot be made, a Chrome
that does not start or that goes away part-way by itself. When Chrome goes away after the driver's first look
at the film, what was gathered up to then is still written. Results that could not be written also give 1,
Ctrl-C or not: the driver prints the summary, if it could be made, then a line that begins `the results could
not be written`. The files it had already written stay, so the run's folder may then hold a mix of this run and
an earlier one of the same name.

While a replay runs it keeps the Mac from idling to sleep; a closed lid still sleeps it, and the summary then
carries a warning, because the link's clock is the wall clock. The replay's Chrome takes no media keys or Now
Playing, so a play/pause key pressed on the Mac does not reach it. The first run makes the film's picture and
sound with Chrome's own encoders (`make-template.mjs`) and keeps them in `scripts/replay/out/template.json`: a drawn
picture, one frame of silence, and 420 frames of white noise for each of the three audio rates. A template made before
the noise was kept is made again on the next run (it says so).

**After any change to the rig or to the player**, run `--minutes 1 --trace flat:3000 --rebuild` and read the
summary: about 55 s watched, no stall, every request answered. Nothing else tests what needs Chrome. After a change to `make-template.mjs`, delete `scripts/replay/out/template.json` and run it once (`node scripts/replay/make-template.mjs <a folder>`): it checks each rate's noise (ADTS frames, 48 kHz stereo, within 15% of the rate) and says which failed.

## A train for the look-ahead (`--away`, `--positions`, `--map`)

The train look-ahead (`train-lookahead-plan.md`) runs only when the player takes itself to be away from home, and needs
the train's position feed and the link map. The rig can give it both, from files you point it at:

    node scripts/replay/drive.mjs --minutes 1 --trace flat:3000 --encoder 19 --away \
      --positions ~/somewhere/positions.json --map ~/somewhere/map.json

| Option | |
|---|---|
| `--away` | Asserts that the run is one away from home and checks it in the summary. The rig is away already: the player decides from its round trip to `/api/session` (20 ms or more) and from the network operator, whose lookup fails here, so it stays `unknown` and not `home`; the stand-in's answers wait the 115 ms round trip, so the player measures about 117 ms. The summary's `away:` line reports what the player's own `isAway` made of its health report, and warns when it was not away. |
| `--positions` | A JSON list of timed fixes: `atMs` (milliseconds on the record's clock, so `--start 30` begins at 30 minutes, 1,800,000) and the seven fields the feed gives and `trainFeed.js` reads (`latitude`, `longitude`, `cmg`, `speed`, `age`, `time`, `mode`), as numbers. Each is checked by the player's own `parseFix`. The feed answers the latest fix at or before the record's clock, written as the feed writes it, with its `age` grown by the time since the fix (a real feed's current fix is as old as it is now; the player refuses one over 60 s),  and an error (503) when there is none. **The first fix must be at or before the run's start**: the player asks once before its first fix and the rig has no network changes to ask again, so a run whose first ask finds no fix has no look-ahead (the summary warns). Without the option there is no feed and the player's ask fails, as with no train. Needs `--away`. |
| `--map` | A JSON link-map answer, `{ "tracks": [{ "points": [{ "latitude", "longitude", "courseDeg", "t" }], "stretches": [{ "from", "to", "need", "durationS" }] }] }`, which the player's own `readLinkMap` must read whole: it refuses a map where the reader would drop a track, a point, a stretch or a stretch's `durationS` (a `durationS` that is 0, negative or not a number), or where a stretch has a key the reader does not know (a misnamed `durationS`). `GET /api/journeys/link-map` answers it, through the link, `no-store`. Without it the answer is a map with no journeys, `{"tracks":[]}`, as the real server answers when it holds none. Needs `--away`. |

Without `--away` nothing changes: no feed, and the map route is as unknown as before.

## Riding a journey (`--record`, `make-positions.mjs`, `--out-dir`)

The replay's link and its clock are a record's: a playback-health record of one viewing (the shape of
`scripts/replay/record/`: `startedAt` and `report.minutes`). The repository's own is the 12 November journey's. To
ride another journey, the run must be paced by that journey's own record: with another day's link, the bad spells
would not meet the places the positions are at, and the run would tell nothing. Minute n of a record is its
`startedAt` plus n minutes, and the feed answers the latest fix at or before `--start` times a minute plus the run's
time. The logger's log (`scripts/train-feed-logger.py`, one JSON line a round, `t` in milliseconds since 1970, the
position answer under `feed.position`) is put on that clock by `make-positions.mjs`: a fix's `atMs` is its round's
`t` minus the record's `startedAt`. So **`make-positions.mjs` and `drive.mjs` must be given the same record file**.
The paths below are made up; the record, the log, the map and everything made from them live outside the checkout,
under `~/train-feed-logger/`.

    node scripts/replay/make-positions.mjs --log ~/train-feed-logger/logs/train-feed-20261201-100000.jsonl \
      --record ~/train-feed-logger/ride/record.json --out ~/train-feed-logger/ride/positions.json

| Option | |
|---|---|
| `--log` | The logger's log; only read. |
| `--record` | The record whose clock to use: outside any checkout. Default the repository's own, which no log of the logger's was made on. |
| `--out` | The positions file to make. It must be outside any checkout (a folder with a `.git` above it, or this one: links are followed), is written mode 0600, and is never written over a file that is there. |

It prints counts only: the rounds read, the fixes written, the rounds without a position (a failed round, or one with no
position in its answer), the rounds whose position the player's reader refuses, the rounds outside the record (before its
start or after its last minute) and the lines that were not rounds and could not be read; and a warning when no fix was
written or the first fix is after the record's start (a replay must then start at or after it: the player asks once
before its first fix). It never prints a position, a place, a time or an id.

A journey with and without the look-ahead (the map is the real server's answer with the replayed journey excluded,
saved by hand outside the checkout):

    node scripts/replay/drive.mjs --record ~/train-feed-logger/ride/record.json --ladder current --start 30 --minutes 40 --trace sampled \
      --encoder 19 --encoder-start-ms 2000 --session-expiry 10 --away \
      --positions ~/train-feed-logger/ride/positions.json --map ~/train-feed-logger/ride/map.json \
      --out-dir ~/train-feed-logger/ride/runs --name with-lookahead

    node scripts/replay/drive.mjs --record ~/train-feed-logger/ride/record.json --ladder current --start 30 --minutes 40 --trace sampled \
      --encoder 19 --encoder-start-ms 2000 --session-expiry 10 --away \
      --positions ~/train-feed-logger/ride/positions.json \
      --out-dir ~/train-feed-logger/ride/runs --name without-lookahead

The second has the feed but no map: the answer is a map with no journeys, so the player has nowhere to look ahead to.
Only runs of the same record, player, minutes and options are comparable. Read one with
`node scripts/replay/analyse.mjs with-lookahead ~/train-feed-logger/ride/runs`.

**The ladder.** A record carries rung codes (1 original, 2 1080p, 3 720p, 4 480p, 5 360p, 6 240p, 7 352p) and no rates, and the
trace rebuilds a stalled minute from the rate of the rung played, so the run must be told which ladder the viewing played
on: `--ladder 2026-11-12`, the ladder before the 240p floor of #123 (code 6 was 400 kbit/s of video and 96 of audio, 496
in all, and is what the bundled record has) or `--ladder current` (code 6 is the 240p floor and code 7 the 352p floor, both 250 and 64, 314 in all; every
record made after #123). Codes 2 to 5 are the same in both. The original (code 1) is in neither: its rate is the film's own (its average bitrate, or
5 Mbit/s when unknown), which a record does not carry. The bundled record's trace weighs it as the rig's stand-in film
(10 Mbit/s and 128 kbit/s of audio, as before); for a run given `--record` a minute that stalled on the original gets no
figure and is filled from its neighbours, the lower of the two, as a minute with no row is (unless nothing moved, which is 0
as on every rung); a record in which no minute has a figure at all is refused. A clean minute on it keeps the
sampled speed, as every clean minute does: the median of the speed samples does not depend on the rung. A 240p minute of 30 s moved and 30 s stalled comes
out at 268 kbit/s on the first and 170 on the second. The `current` table is read from `Ladder.java` and `Rung.java` by a test, so it cannot
drift; the `2026-11-12` one is pinned to the figures of the code before #123 (`66cd1232^`). Without `--record` the bundled record keeps its ladder, and `--ladder` is refused.

**What `--record` changes.** The trace, the minute rows the summary sets beside the replay's, and the clock come from
that record. Its clock is never printed: the summary and the progress line give each moment as an offset from the record's
start (`+00:30:00`), the heading says `record from outside the checkout`, and the comparison column is headed "the
record", not "12 Nov". What is the 12 November record's alone is left out of the analysis of such a run, and it says
so: the six bad spells (`trace.mjs` `SPELLS`, section 3 of `analyse.mjs`) and the 12 November totals. A reading of the
bad spells of another record would need its own spells worked out from it; none is. The file is checked by
`loadRecord`: a `startedAt` that is a time and rows of at least five figures; an error never says what was in it.

Results that follow a journey (a run given `--record`, `--positions` or `--map`) are written only under `--out-dir`,
which `drive.mjs` refuses to take inside a checkout and which `resultsDir` checks again at the write: such a run with no
`--out-dir` is refused before it starts, and so is a `--record` inside a checkout. The summary and the request log
depend on the positions (when the player fetched what, minute by minute), so they are kept with them. Never copy them,
the record, the log, the map or the positions file into the repository, a PR or an issue.

## The server's one playhead (`--encoder`)

The real server has one encoder run per session for all rungs, moved only by segment requests (`playhead.mjs`
says which lines of `SessionManager.java` each rule mirrors). With `--encoder` set the stand-in does the same for
each session:

- **The encoder** makes a segment every four seconds over its speed, from the run's start (plus `--encoder-start-ms`), all rungs together. A session made with a `startMs` starts there, at that time's segment, with the playhead (a JSON number, a decimal cut toward zero, or none; the real server coerces some strings, Jackson's way, but the app never sends one, so the stand-in does not model it and refuses any string); until a segment is made the newest mark stays at the run's first, so a second fetcher asking more than ten past it restarts the encoder again.
- **A request** moves the playhead (forward always, back only for one more than two minutes behind). A segment
  already made is answered at once. A segment the live run will reach (at or after the run's first, no more than ten
  past the one it is writing) is waited for; a segment not made within six seconds is answered 503 with
  `Retry-After: 1`, and so is one whose run has stopped.
- **Any other request restarts the encoder at that segment** and deletes what the old run had made from there to the
  end, so it is made again. Each restart is logged on the request that caused it, in `requests.json` (`restart`) and
  counted in `summary.txt`, by reason: `ahead` (more than ten past the run's newest: a seek forward, or one fetcher
  ahead of another), `behind` (before the run's first: a seek back or a fetcher behind), `stopped` (the run had
  stopped) and `lost-stop` (the run had stopped, and either a request for a deleted segment had moved the playhead back
  before it did, or the segment now asked for is one that was made and then deleted; see below).
- **The encoder stops** when its newest segment is more than three minutes past the playhead, so a player that
  watches on restarts it every few minutes with a `stopped` restart: that is the real server's way. A stop deletes the
  segment the encoder was writing, and a segment is complete only when the next one's file exists, so the last segment
  a stopped run made is not complete and a request for it restarts the encoder there.
- **Segments more than two minutes behind the playhead are deleted.** A request for one inside the live run's span only
  waits and is answered 503, marked `deleted` in `requests.json`, when a poll finds the run stopped (the server's waiter
  looks every 100 ms, and so does the stand-in, on its own clock, for every held request; a test reads the Java's
  interval) or after six seconds, and with 404 "No such session" when its session has been ended;
  nothing makes it again until a request before the run's start restarts the encoder. Such a request pulls the
  playhead back, so the run is stopped for being ahead of it.
- **Segments lost and asked again** are the `deleted` requests and the `lost-stop` restarts; `summary.txt` gives both
  counts, and keeps `ahead` and `behind` apart. The stand-in cannot say who caused a loss. With the bank on, it is
  a fight between fetchers: a fetcher far ahead drags the playhead forward and the player's own segments fall behind
  and are deleted. With one fetcher it can be the player's own reload throwing its buffer away (`recoverMediaError`, a
  new Hls) and asking again for segments that fell two minutes behind its fetch front while still ahead of playback.
  So a 4b reading compares runs with and without the bank; it does not take these counts as a fight on their own.
  `stopped` alone is the run stopping for being three minutes ahead of a playhead that moved on in the ordinary way.

- **A session that goes quiet** (`--session-expiry <minutes>`, off by default, needs `--encoder`; the real server's is
  ten, `cinefilm.transcode.expiry`). The sweep deletes a session with no request for the expiry, its encoder and every
  segment, and remembers it (`SessionManager.expire` and `remember`); the next request to it, of any kind, rebuilds
  it under the same id with no encoder run (`revive`, whose reading of the film's file can fail and answer 503: not
  modelled). A playlist request is then answered as ever. The first segment request starts the encoder at that segment
  (`ensureReaching` finds the placeholder run stopped) and waits for it up to six seconds counted from its arrival,
  then 503 with `Retry-After: 1`. The stand-in is brought up to date when a request arrives, not by the sweep, so
  "quiet for the expiry or more" is judged on arrival; a request to an ended session is a 404 as before. **A dead link counts**: see the next paragraph: a request sent while the trace's rate is 0 reaches the server only when
  the link is back, so a spell at 0 of ten minutes or more expires the session however often the player retries. The log marks
  the request that found the session rebuilt with `rebuilt`, and the segment request that restarted the encoder with
  `restart: 'rebuilt'`; `summary.txt` counts the sessions rebuilt, the restarts after them and those answered 503, and
  counts the restarts `after a rebuild` among the others. A rebuilt session's playhead is that segment's (the real one's
  starts at the remembered playhead and moves to the segment at once); the real server keeps at most three live and
  eight remembered sessions: not modelled (a replay makes one).

**Requests sent into a dead link** (any run with `--encoder`: the server's state, not only the expiry). On a real train
the uplink is as dead as the downlink, so a request that the player or the bank sends while the trace's rate is 0 does
not reach the server. In the stand-in it is held and taken up, in the order it was sent, when the rate is above 0 again;
until then it moves no playhead, restarts no encoder, deletes no segment and counts for no expiry. When it is taken up
it does all of these, its wait for a segment (up to six seconds, then 503) starts then, and the session is refreshed or
found expired at that moment. A request whose client gave up first (hls.js's retries and the bank's during a spell) is
never taken up: it is logged as `aborted` with `deferred` and a `cutMs` from when it was sent, with no `servedMs`, as is one
still held when the stand-in stops, so the analysis still sees the player asking and giving up all through the spell. A
request that comes in just after the link returns, before the link's own timer has woken the held ones, does not pass them.
The request that makes a session, and the one that ends it, are held too (a session asked for in the spell is made when
the link is back, and one whose client has gone is never made). `/__replay/state` says how many are `held`. A request's log entry keeps the `at`, `ms` and `minute` it was sent at and adds
`servedMs`, the clock when it was taken up. (4a-1's model took the requests up on arrival: the bank's retry of one segment
and the player's of another then restarted the encoder back and forth all through a spell, which the real server never
sees; a run made before this change counts restarts and 503s that a spell did not cause.) A rate above 0, however low, is not dead.

A request's `waitMs` is how long it waited; its `at`, `ms` and `minute` are those of its arrival and its `firstByteMs`, `doneMs` and `cutMs` run from it, so a wait is part of them. The model is brought up to date when a request arrives, so the two-second
sweep is not modelled (the encoder stops on the first segment past the limit); nor are the lag between rungs, a
film in several parts and the two-minute idle stop. Without `--encoder` none of this is modelled and the log has no
`restart`, `deleted` or `waitMs`.

## What comes out

In `scripts/replay/out/<name>/`, which git ignores (or, for a run that follows a journey, in `<--out-dir>/<name>/`, outside
the checkout: see "Riding a journey"):

- `summary.txt`: for each minute, the link's rate; from the replay, seconds stalled, the quality played, the
  quality being fetched and the seconds buffered (all from the player's own health report); what the stand-in
  was asked for; and beside them the 12 November record's stalled seconds and quality for the same minute.
- `health.json`: how many playback-health reports the stand-in kept and from how many viewings, and the last
  report of the last viewing: when it arrived, and the figures kept of it. Also `upgrades`: for each report of the
  last viewing that carries `heldUpgradedMs`, `{ ms, passes, upgradedMs }`, `ms` being the stand-in's clock when it
  arrived (the report's minute rows hold no such figure, so "upgraded by minute 45" is read from these).
- `samples.json`: every five seconds, the playhead, the film's length, the film buffered ahead and what the screen says, as
  printable ASCII (a few common signs are written as their plain equivalents; anything else outside ASCII becomes
  `?`). `pill` is the quality line under the film's title, its parts joined by commas ("Quality Auto (352p),
  Remote, Slow"); older records hold the corner indicator's words there, and are counted the same way. `stepDown` is
  the words of the player's step-down message (not its button) while one is up, and is absent from older records. The
  message stays about 8 s and samples are 5 s apart, so the report's counts of it are samples, not messages.
- `requests.json`: every answer the stand-in sent, with its kind, size and timing, and whether the player cut it
  short and when.
- `delivered.json`: the bytes the stand-in let through its link in each minute of the replay, counted as they
  were sent.
- `curve.jsonl`: only when the player emitted the buffer curve's steps (one per 5 s, numbers only, never a
  position: the contract is at the top of `frontend/src/player/curveStep.js`); the driver reads them from the page binding
  `__cinefilmCurve`. A player that emits none leaves no file. Each step also carries `rigMs`, the stand-in's clock
  (the clock `requests.json`'s `ms` is on) at the moment the driver received it; the step's own `atMs` is the page's
  and cannot be joined to the stand-in's records.

`analyse.mjs` turns `curve.jsonl` into `chart.html` beside it (and skips it when there is none): inline SVG, no
library, opens from `file://`, light and dark. The top panel is film ahead (solid) and R (dashed) in seconds with
the stretches ahead shaded; below it, on the same time axis, the ceiling and the rung on screen as levels, the bank
state as a labelled strip, and the link growth at the fetched rung, net (dotted line: 0, just keeping up). Hover for the values.

## Pacing by a viewer run's fragments (`--fragments`, `fragments.mjs`)

A minute's figure hides a single slow fragment: one 700 KB fragment that took 25 s among neighbours that took 2 s is
one low second in sixty, and it is what lets go of the floor hold (`buffer-led-rung-plan.md`). `--fragments` paces the
link by the segment log of a viewer run instead (`segments.json`, written by `viewer.mjs`: one entry for each media
segment with `startMs`, `ttfbMs`, `totalMs`, `bytes`, `status`, `failed`, `canceled`):

    node scripts/replay/drive.mjs --fragments ~/somewhere/runs/<run>/segments.json --out-dir ~/somewhere/replays \
      --start 10 --minutes 20 --encoder 19 --name by-fragments

- Each fragment that arrived (a 2xx answer, bytes, a time to its end; a failed, cancelled or unfinished one is not
  used) has its bytes spread evenly over its load window, from its start to its end (the wait for the first byte
  counted as the link being slow). A second's figure is the link's rate while it was loading: the bytes delivered in
  that second over the part of it during which any fragment was loading (so a fragment that ends a few ms into a second
  is not diluted by the rest of it), in kbit/s, never below 1.
- A second where none was loading (the player had a full buffer) takes the summed rate of the fragments in flight when
  the last one before it ended.
- The run's clock starts at the first fragment's start. `--start` and `--minutes` count minutes of that run, and the run
  must end within the trace's whole minutes.
- The trace ends at the first gap of more than 120 s with no fragment loading and no sample (a laptop asleep), and runs
  to that second (idle seconds filled as above): the
  samples are the run's own `samples.json`, read from beside `segments.json` when it is there (without it, a gap is read
  from the fragments alone, and so a full buffer that idles for two minutes ends the trace: stdout says so). Stdout says
  where the trace stopped.
- The stand-in's link reads the per-second figure. A per-minute trace is read exactly as before. The summary's table
  prints each minute's mean of the seconds, offsets from the run's start, and compares with no record.
- The run keeps the per-second trace itself as `trace.json` (`{ stepMs, rates }`) beside its other results. `analyse.mjs`
  reads it: a minute's allowance in the delivery line is the integral of that minute's seconds (30 s at 2,000 kbit/s then
  30 s at 200 kbit/s allows 8.25 MB), not the last sampled rate. A run with a per-minute trace has no such file and is read as before.
- A run follows a journey: the log is never in the repository (it is public), `--out-dir` is needed and the results are
  written outside a checkout, as for `--record`.

## The hold's trace (`holds.jsonl`)

The player's engine has an optional `onHold` callback (`frontend/src/player/holdTrace.js`), called whenever a floor
hold tier (`360p` or `480p`) changes its armed or engaged state, and at a re-bank's start, undo and end. It carries
`{ at, tier, armed, engaged, aheadS, armKbps, releaseKbps, hungZeros, rateKbps, troubled, gateCap, applied, fetched,
rebank, cause }` (`hungZeros`: the zero readings a hung fragment added to the release figure, a number or null): numbers and words only, what `reevaluateHold` and the re-bank already work out, read by no rule. `cause` says
why a tier changed (`armed`, `ahead`, `rate`, `trouble`, `level`, `reset`) or why a re-bank was undone (`tier-lost`,
`bank-low`, `curve-cap`, `stall`, `trouble`, `restart`, `seek`, `network`, `bank-on`, `destroy`). The driver binds
`__cinefilmHold` on the page like the curve's binding, stamps each event `rigMs` (the stand-in's clock) and writes them
to `holds.jsonl`: an empty file means the hold never changed; a run made before the trace has none.

`analyse.mjs` then lists each step down from 480p in the request log (a segment of a lower rung asked straight after one
of 480p): its time, run minute, the film in hand at the nearest sample and the last 480p-tier hold event before it (the same time: the later one written) with its
`releaseKbps`, and the count of them.

## The offline gear (`gear-offline.mjs`)

```
node scripts/replay/gear-offline.mjs <segments.json> [--home] [--hold-s 120] [--film-left-s 7200]
```

Runs the player's own gear over the train viewer's `segments.json` and prints one line a minute: K, the film in hand
h, the pair and its share, the film fetched at each rung, a STALL mark, each rung's estimate as the gear read it (B, W
and whether Long or Mid is the more cautious at that rung), and after `||` Long's and Mid's W and B for each rung from
the downloads made at that rung alone. Each download is replayed as an attempt, in start order, through the player's
`createLinkSupply` on a clock driven from the attempts' own times:
- a 2xx is `completed`, with the first byte's wait;
- a failed download, or a non-2xx answer other than a 503, is a `failure` of 0 bytes;
- a cancelled download is a `timeout` of 0 bytes (its wait is the time to the first byte if there was one, else the
  whole time). Chrome reports every abandon by the engine as cancelled (hls.js and bank-front timeouts, the safety net,
  a seek), so this errs cautious, on the side opposite the re-bank's gate, as a train viewer rarely seeks. The per-rung
  Long and Mid columns count a cancelled download's wait only (the file has no byte count for it, so its transfer
  time would pull that rung's B down); the gear's own estimate keeps the timeout;
- a 503 is left out; a download unfinished at the file's end is in flight to it;
- the downloads running at a step are the supply's in-flight list, so a request that hangs drops Now and stops the
  fetching before it ends.

Every 5 s the estimate, Now, the near term and the slump are read and `pickWithBand` and the mix choose the rung; h
carries forward on the link of the moment (a leftover of fetching time is kept to one fragment's wall time on the link now,
and a dead link keeps none, so a slow or dead spell buys no burst after it); playback runs between the fragments' landings, so a
stall is the buffer running dry before the next one lands (the minute shows the seconds it stood still). `--film-left-s` is
the film's length: the film left to play falls as it is watched, nothing is fetched past it and the run ends when it has been
watched. The band keeps the pair
in force in both modes. The train's rules are on unless `--home`: the ladder is cut at 480p and K is at least 180 s.
The file is a real journey's, so it must be outside the checkout; the program refuses a path inside one.

## Reading a run

    node scripts/replay/analyse.mjs smoke

Read its first section before believing anything else. A replay runs in real time, so a busy Mac can stall the
film for the wrong reason. A run is sound when the five-second samples have no long gap, no pause came with film
in hand, the playhead kept the clock outside those pauses, and what the stand-in let through in each minute,
which it counts itself, matches the trace. Only whole minutes are compared, so a run stopped before its first
minute is up compares nothing, and that line reads `delivered 0 MB of the 0 MB the trace allowed`. After that it
lists the stretches when nothing was being fetched (a segment the player cut short counts as being fetched until
it was cut), the buffer going into each of the six bad spells and its lowest point in each (the least of the
five-second samples taken in the spell), what the screen showed against the link, and the time at each quality
beside 12 November. Section 4 ends with three lines for the held-film upgrade's proof: the encoder restarts by
reason (`ahead`, `behind`, `stopped`, `lost-stop`, `rebuilt`, and `other` for a reason not among them; counted from the
`restart` the stand-in logs on segment requests, so a run without `--encoder` has none), the report's
`heldUpgradePasses` and `heldUpgradedMs` with the upgraded time by replay minute 45 (the latest snapshot in
`health.json`'s `upgrades` at or before 45 minutes), and the share of the rows of replay minutes 30 to 59 that played
480p. A figure the report or the files do not have reads "not in the report".

Section 6, the short buffer: the final report's `shortBufferMs` (playback with hls.js's depth lowered),
`releaseAheadMinS` (the least film hls.js had ahead at a bank release) and `depthReducedByHls`, and the depth over
time from the curve steps' `hlsDepthS` (runs of one depth, the time below 480 s, the least depth). A figure the report
or the steps do not carry reads "not recorded", never 0; `releaseAheadMinS` absent beside a `shortBufferMs` that is
there reads "none: no bank release came while the option was on". The chart gains a depth panel under the others when a
step carries `hlsDepthS`.

The short buffer's proof bars (the plan's "Proof before release") are judged by
`node scripts/replay/bars.mjs <short-buffer run> <held-upgrade-only run> [root]`: no new stall, film ahead never over 60 s
under the base run's at any one 5 s sample of the TOTAL film ahead (the curve steps' `filmAheadS`, buffered plus
bank-held, on the rig's clock `rigMs`; the browser's own `ahead` in `samples.json` is only hls.js's buffer, which a
short buffer lowers by design, so it is never compared; a run with no such steps reads "by hand") (each sample against the base run's nearest in replay time; one with no base
sample within 5 s is skipped and counted, an exact tie takes the earlier, and the worst gap is printed with its replay
time; the bar reads "by hand" when under 90% of the run's samples have a counterpart, or when the two runs began at
different record minutes, which it reads from the samples' `minute`), 480p in minutes 30 to 59 at least 15 points
above (both reports must hold a row for every minute of the window, to minute 59, or it reads "by hand"), bank
bypasses and encoder restarts at most the base run's plus one, and upgraded time by minute 45 not below the base run's
(both final reports must reach minute 45, by `elapsedMs`, or it reads "by hand").
`releaseAheadMinS` passes at 472 s or more; below that the bar needs the film held at the raise, which the record
does not carry, so it reads "by hand", as does any bar whose figure a run lacks. A proof run:

    node scripts/replay/drive.mjs --short-buffer --rebuild --record <record> --ladder current --positions <positions> \
      --map <map> --away --encoder 4 --encoder-start-ms 5000 --session-expiry 10 --start <minute> --minutes 60 \
      --out-dir <folder outside the checkout> --name short-buffer-b

A spell is compared whole or not at all. The run must cover it from the minute before it to the end of its last
minute, by the samples and by the player's last health report, which is where its stalled seconds come from. A
spell the samples cover is named and left out, with the reason, in five cases: the player started more than one
viewing (the report is then the last one's alone, and the first section says so too); the report does not say
how long it covers; it stops short of the spell's end; it has no row for one of those minutes; or no sample was
taken in the spell. Two things follow. A run that was stopped may have only the last report the player sent
while playing, which can be up to about a minute old. And a finished run's last report ends about a tenth of a
second short of the run's last minute, so to compare a spell, run from the minute before it to the minute after
it.

It reads which record minute the run started at from the first line of the run's `summary.txt`; when that line
is missing it says so in a warning and reads the run as starting at minute 0.

## What two replays of the whole journey showed

Both ran the 143 minutes of the record on 15 and 16 November, on the scratch version of this rig, against the
player as it stood on `main` that day (the rules of `train-link-plan.md`: a 240p floor, up to eight minutes
banked, 360p held while the bank is deep). Both were sound by the checks above. The first ran before the
segments' weight was corrected, so its film was about 8% lighter than its trace assumes.

| | 12 November, on the train | Replay, kind | Replay, harsh |
|---|---|---|---|
| Trace; weight of a segment | | `sampled`; bare average | `cautious`; 1.08 |
| Stalled | 2,011 s in 155 stalls, the longest 192 s | 5 s in 2 stalls | 206 s in 47 stalls, the longest 34 s |
| Film played in the 143 minutes | 6,331 s | 8,569 s | 8,368 s |
| Minutes at 480p, 360p, 240p | 30, 75, none | 61, 40, 39 | 40, 57, 43 |
| Steps down and up | 39 and 38 | 22 and 22 | 15 and 14 |

Stalled seconds in each of the six bad spells, with the seconds buffered going in:

| Record minutes | 12 November | Kind | Harsh |
|---|---|---|---|
| 5 to 7 | 122 | 0 (102 s banked) | 67 (18 s) |
| 12 to 23 | 450 | 0 (302 s) | 73 (140 s) |
| 27 to 37 | 478 | 5 (402 s) | 66 (202 s) |
| 52 to 61 | 370 | 0 (427 s) | 0 (396 s) |
| 81 to 85 | 143 | 0 (423 s) | 0 (420 s) |
| 100 to 110 | 371 | 0 (458 s) | 0 (460 s) |

So on this model the rules now live stall for somewhere between a few seconds and three and a half minutes where
the day stalled for 33 and a half. Read it as that order of size and no finer: it is one journey, the 0.6 of the
harsh trace is a guess, and the old rules have never been run on the rig.

Four things the replays showed in the rules as they are. None has been acted on: the next real journey runs the
same rules, and its record says how far to trust the rig.

1. **The start of the film is the weak point.** On both traces the eight-minute bank was first full 41 to 42
   minutes in, and every second of stalling in both runs came before that. The bank builds slowly at the start
   because the player fetches the best quality the link sustains: on the harsh trace it fetched 480p for four
   minutes on a link falling from 2.4 to 0.8 Mbit/s and had 77 s banked when the first spell came. By arithmetic,
   not a run, 360p would have banked about 260 s in those minutes and 240p the full 480.
2. **Film banked at 240p in a bad spell is watched after the link is back.** In the kind run 240p was on screen
   for 39 minutes, and for 18 and a half of them the link was already at 2 Mbit/s or better.
3. **A step up to 720p stops the fetching.** hls.js sizes its buffer from the quality it is loading, and 100 MB
   holds about 256 s of 720p, so the player waits for the 480 s bank to run down to that. In the kind run this
   happened five times, 955 s in all with nothing fetched, for 144 s of 720p watched; and the player takes no
   speed samples while it waits, so once the link fell to 152 kbit/s unseen.
4. **The 360p hold spent the bank in the worst spell.** In the kind run the player went in with 402 s banked, held
   360p at about half the speed of play until 238 s were left, and then met two dead minutes: the one stall. The
   same hold kept the picture at 360p or better through the short spell at minutes 81 to 85.

## The record in the repository

The repository is public. The file holds only what the replay reads: when the viewing started, the minute rows
and eight totals (time watched; the stalls' count, total and longest; steps down and up; timeouts; time at each
quality). The ids, the film's title, the network operator, the browser's user-agent string, the screen size and
the core count were left out. `train-link-plan.md` already describes the viewing itself.

## What the stand-in keeps of what the player sends

Figures, and words from its own fixed lists; never the text of a request. The one thing it sends back from a
request is the position a progress call reports, as a number. Its log of requests holds the kind of
route, the method, the quality and segment asked for, sizes and timings, and no address. A playback-health report
is read field by field from the list of names in `standin.mjs`: a figure the player adds to its report later is
not kept until it is added to that list. The operator's name and the browser's details are not kept at all.
While a replay runs the stand-in also holds, in memory only, the playback ids it has seen, to number the viewings
in what it keeps; the ids themselves go nowhere.

## What is approximate

- **The link is one rate a minute.** A real link moves within a minute.
- **Every segment of a quality is the same size.** Real segments vary, up to the declared peak.
- **The server always has the segment ready, unless `--encoder` is set.** The real one encodes as it goes and can answer 503 for a moment.
- **The picture is the same four seconds throughout and the sound is the same 420 frames of noise, cycled:** only the bytes and the timing
  matter. Every quality carries the same small picture, whatever height its playlist declares.
- **The ladder and the playlists are copies.** They were taken from `Ladder.java`, `Rung.java`, `StartRung.java`
  and `PlaylistWriter.java` on 2026-11-15; only the audio rates are compared with the source (a test reads `Rung.java`
  and `FfmpegCommandBuilder.java`): change the rest here when those change.
- **The player's minutes are not quite the replay's.** The player's clock starts when its screen opens, about a
  fifth of a second after the replay's, so a minute of its health report and the same minute of the trace are
  not exactly the same sixty seconds.
- **A replay is compared with the real day, not with a replay of the old rules.** Until the player as it was on
  12 November has been replayed and stalls for about 33 minutes, the rig's own error is not known.

## Tests

`bash scripts/test/run-all.sh` runs them with every other script test (`scripts/test/replay-rig.test.sh`, which
runs `node --test` on each file in `scripts/test/replay/` and fails when fewer tests ran than it expects, when
any was skipped, or when a file has not ended after two minutes). They need Node 22 or newer and nothing else: no
browser and no network beyond this machine. The link's arithmetic is tested with made-up times. The server's
tests run over real HTTP on a free port, most with the link left open. Those about the link use a dead or a slow
one and wait for an event (a byte arriving, an entry in the log), never for a fixed time, except one that waits
40 ms to show that an answer waits for the round trip. Two tests set the clock the server reads (`Date`)
forward, leaving the link's own timer alone: one between two answers, and one in the middle of an answer, which
shows that each byte is counted in the minute it was let through and not the minute its answer was asked for.
The encoder's model (`playhead.mjs`) is tested on a clock the test sets; over HTTP, the tests of the one playhead use a slow encoder with a 40 ms wait (the answer is 503 once the wait is over) or a fast one with 80 ms a segment, and check lower bounds on the wait, never an upper one except where a restart must not wait for the old run (under three seconds).
No test cuts an answer on a link that has gone dead, which would need a fixed wait: that such a cut is timed at
the cut and not at the last byte sent was checked by hand on record minutes 33 to 36, where six answers the
player gave up on after 10 s without a byte were each logged as cut at 10 s. CI runs them on Node 24. When a
test is added, raise the number in the wrapper.

What needs Chrome has no automated test: launching it, the socket to it, building the app, encoding the film's
picture, and the driver's own loop. The by-hand minute under "Running it" is their only check. What can be
given plain values is tested without Chrome: the matching of its replies to the driver's requests, the reading
of the port it chose, the order in which it is stopped, and the claim on the stand-in's port.

## What nobody has verified

- The rig on any machine but the owner's Mac, or with any browser but its installed Chrome.
- The old rules on the rig (above, under "What is approximate").
- A replay of a record made under the rules now live. In such a record a minute's film may have been fetched
  minutes earlier and at another quality than the one played, so "what played is what arrived", the reading
  `trace.mjs` uses for the 12 November record, does not hold. A reading for those records has not been written.
