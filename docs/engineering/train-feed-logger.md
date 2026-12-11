# The train feed logger

Written 2026-11-15. A measuring script the owner runs by hand on the laptop during a train journey:
`scripts/train-feed-logger.py`. It is not part of the app or its image, and nothing in CineFilm depends on it.

## Why

The first train record (`train-link-plan.md`) was laid over the train's actual running times, and every bad spell
fell in open country between towns: the Wi-Fi rides on mobile signal, so where the train is decides what the link
delivers. Before any rule is built on that ("Not in this phase" in the same plan), a journey has to show three
things the playback record cannot:

- whether LNER's trains still publish the onboard Wi-Fi system's own feed, last reported by a passenger in 2016;
- what it holds: the train's position, the signal on each of its mobile modems, how many passengers are online;
- whether the modems' signal falls before the film stalls, which is the warning a smarter buffer would need.

## What it does

Every 30 seconds (`--interval` changes it) it asks, with `curl`:

| Asked | Recorded |
|---|---|
| `https://www.ombord.info/api/jsonp/` and the same over `http` (the `https` one is used when both answer): the parts `position`, `connectivity`, `users`, `user` and `system`, and once the feed's own index | each answer as data, how long it took, the address that answered and whether its certificate was trusted |
| `https://www.gstatic.com/generate_204` | how long one tiny request to the internet took and the status it got, or why it failed. The printed line notes any status but 204: a sign-in page answers 200 there. Its body is not kept, and is cut off past 64 KB. |
| the first 256 KB of CineFilm's own page code, and never more (a server that ignores the range and sends more is stopped there and reported as such), at the pace below | bytes received, the time, and the speed over the transfer |

`www.ombord.info` is a name that resolves only on the train, so anywhere else the feed is reported as not answering
and the other checks still run. The first good answer of each part also keeps its response headers and whether the
feed used the function name it was given: what the player would need to know to read the feed itself one day. The
first round reads the laptop's own Wi-Fi link once (signal, noise, rate) with `system_profiler`; reading it can make
the Mac look for other networks, so it is not repeated. A light read of the same link is made every round (see "The
laptop" below).

## The laptop

The owner plans a new laptop and wants the journeys on the present one as a baseline, so each log says which kind of
machine made it and what state it was in. The log is **version 3**.

- **`device`, in the `start` line, read once** from one `sysctl` call: `model`, `cpu`, `cores`, `threads` and
  `memory_bytes`. Texts are printable ASCII of at most 100 characters and numbers whole and positive, or null. It is
  null when the call fails or is not there (Linux). No serial number, hardware id or address. With `--no-laptop` the
  key is left out of the line (null means it could not be read).
- **`laptop`, in every round**, read in one more side thread, started and waited for like the internet check's, so it
  never holds the feed's questions up. If it has not ended when the round stops waiting for it (14 seconds), or when
  every field is null (not a Mac), the round has no `laptop` key. Every field is null when it cannot be read:
  - `power`: `ac` or `battery`, from the first line of `pmset -g batt`; `battery`: the percentage (0 to 100) and
    `charge`: the word after it (`charged`, `charging`, `discharging`, or another word of at most 20 letters), from its
    second line. The battery's own `id=` number is never taken.
  - `low_power`: 0 or 1, from the `lowpowermode` line of `pmset -g`.
  - `cpu_limit`: the `CPU_Speed_Limit` of `pmset -g therm`, 0 to 100. **Only Intel Macs give this figure**, so it will
    not compare with a Mac that has an Apple chip (null there).
  - `load`: the first of the three numbers of `sysctl -n vm.loadavg`; `swap_mb`: the `used` figure of
    `sysctl -n vm.swapusage`, in megabytes.
  - `wifi_rssi` and `wifi_noise` (dBm, -120 to -1), `wifi_rate` (Mbit/s, one decimal), `wifi_phy`, `wifi_band`,
    `wifi_width` (CoreWLAN's own numbers, 1 to 20) and `wifi_channel` (1 to 233), from one `osascript -l JavaScript`
    call running a fixed script. They are null unless the Wi-Fi is on and the value is a number in range. CoreWLAN's
    numbers are logged as they come: standard 1 is a, 2 b, 3 g, 4 n, 5 ac, 6 ax; band 1 is 2.4 GHz, 2 is 5 GHz, 3 is
    6 GHz; width 1 is 20 MHz, 2 is 40, 3 is 80, 4 is 160. **They describe the laptop's link to the carriage's access
    point, not the train's link to the masts.** The script asks for no network name, access point address, hardware
    address or country code and never starts a scan.
- Each tool is called by its absolute path, with no shell, its output limited to 20,000 bytes and its time to 2
  seconds (at most six calls one after another, twelve seconds at the worst). A tool that fails, is missing, times out
  or says something unexpected gives null for its fields and nothing else. Nothing a tool prints is logged as it
  stands: only the parsed fields.
- `--no-laptop` leaves `device` and `laptop` out. `--no-wifi` now leaves out both Wi-Fi reads: the `system_profiler`
  one of round 1 and the seven `wifi_` fields (the tool is not called; they are null).
- The status line on the terminal does not change.

## The class travelled

The script asks "Standard or first class? [S/f] ", because first class may be given
another speed limit by the train. An answer starting with f or F is `first`; any other answer, Return included, is
`standard`; with no answer in time, or no terminal, it is null: nobody said. The question shares the one
minute of allowance, so they never hold logging up. `--class standard|first` answers it without asking. The `start`
line holds `travel_class` and `travel_class_from` (`answer`, `option` or null).

Each request names a function for the answer (`callback=cb`) and carries a time stamp, so nothing on the way can
answer from a cache. An answer over 50,000 bytes is refused, and one nested more than 32 levels deep is not taken
as data. The script needs curl 8.4.0 or newer, which is what stops an answer that has no length at that limit; with
an older curl it refuses to start.

Each round is one line of JSON in `~/train-feed-logger/logs/train-feed-<date>-<time>.jsonl`, written at once. The
`logs` folder, when the script is the one to create it, and every log are readable by the owner alone. **The log
holds where the train went**, so it is kept outside any checkout and is never committed (`SECURITY.md`).

The speed sample decides each round from the traffic with the CineFilm server, not the laptop's whole traffic. "Busy"
means "a film is being fetched from the server": by the owner's Chrome, or by a headless Chrome viewer (it talks to the
same server, so its film traffic counts as busy too). A chat app uploading screenshots, other tabs and updates do not:
on a real journey they kept the whole-interface reading busy long after the film ended, so sampling never went back
to every round.

Each round the script resolves the host of `--speed-site` (every 5 minutes, with a 3-second limit, keeping every
address seen, IPv4 and IPv6, since a site behind a CDN answers with different ones; a lookup that fails is retried after
60 seconds, so an outage cannot add its wait to every round). It then runs `nettop -L 1 -x -n -J bytes_in`, which needs
no sudo and lists each live TCP and UDP socket (`tcp4 local:port<->remote:port`, `tcp6 local.port<->remote.port`, the
same for `udp4` and `udp6`) with its received bytes so far, under the process that owns it. Its output is read up to
1 MB (the laptop's whole list is over 14 KB, so the 20 KB cap of the other tools is too small). Rows whose remote address
is one of the site's, in any process, are kept, keyed by the connection's name. UDP is read because the server speaks
HTTP/3, so Chrome usually fetches the film over QUIC (UDP 443): a film arriving only over QUIC counts as busy. Chrome's
QUIC sockets often show no remote address in `nettop` (`udp4 …<->*:*`, `udp6 …<->*.*`; seen carrying megabytes on this
Mac), so they cannot be tied to the site. Those of a Chrome process (names starting `Google Chrome`, which covers its
helpers and `Google Chrome for Testing`, or `Chromium`; the headless viewer launches the installed Google Chrome) are
counted as possibly the film, with the same per-socket delta rules: it fails safe (a film over QUIC reads as busy, never
as quiet). Other processes' unconnected UDP sockets are not: mDNSResponder alone received about 4.5 times Chrome's bytes
on them, which would bring the old noise back, so port 5353, mDNSResponder and netbiosd never count. These rows are
named by their text, their process (`name.pid`) and their place among identical rows of that process, so identical rows
in several processes are separate sockets, and one closing does not make another read as a reset. The limit: within
one process, when a group of identical rows changes size between two rounds (a socket closed or opened), the numbers
shift and its sockets cannot be matched, so the group adds 0 that round (a fresh baseline) and is counted from the next;
counting it in full would make every round busy, as Chrome's sockets close often. Other groups are unaffected. Traffic that can be
attributed to another host, TCP or connected UDP, still does not count. `rx_unattributed` says how many of the round's
bytes came this way.

The round's bytes are the sum, over those connections, of what each received since the round before; a connection not
seen before counts all it has received. A connection that closed between two rounds is gone from `nettop`, so what it
received after the first reading is lost: a long fetch is carried by connections that stay open, and a short one that
is missed was small. A connection whose total went back (the same name reused) counts as new. A reading that fails
drops the baseline, so the next good one only sets a new one (a gap must not read as a burst). The logger's own sample
goes to the same host: right after taking one, the script reads the connections again and adds only the connections
that are new to the baseline, so the sample's connection, whether `nettop` still lists it or not, is never counted,
while the film's bytes that arrived on known connections during the sample still are.

The rest of the rule is unchanged. The first round only reads; the second decides. If the bytes are more than 128 KB
(one round's own feed and internet checks are a few KB) the link is busy, and the sample is then taken at most once
every 120 seconds, and the link stays treated as busy for 10 minutes after the last busy round, because a starved link
receives little and would otherwise read as quiet. The start counts as busy too, so the first 10 minutes are sparse;
only a link that has stayed quiet for 10 minutes (from the start, or since the last busy round) is sampled every round.

**Fallback.** When the per-site reading is unavailable for a round (`nettop` missing or failing, output without its
header, no address for the site ever found), that round uses the old reading, not "quiet": the received-bytes counter
of the interface carrying the default route (`route -n get default`, then `netstat -ibn`, the interface's `<Link#n>`
row), less what the script's own samples received. The counter is read every round, so its baseline is always current;
when the interface changes or the counter goes back, a new baseline is taken and, if the counter is the one in use,
the round decides nothing. If neither reading works, the round is sampled at most every 120 seconds, and the last good
readings are kept so one failed read does not cost two rounds. The round says which reading it used in `traffic_from`.

Cost: a quiet link sampled every round is about 70 kbit/s, about 31 MB an hour; a busy or unreadable one is about 17
kbit/s, about 8 MB an hour. A three-hour journey costs between about 25 and 90 MB, depending on how long the link is
quiet. `--no-speed` takes no sample at all; `--speed-site` samples from another site (and counts that site's traffic);
`--no-traffic-read` reads no traffic, so every round is sampled as if the link were quiet. The old `--film` and `--no-film` are accepted and
ignored (the script says so), and the film question is gone (the class question remains). When a release changes the
script's name, it reads the page again.

## What the log holds

The first line is a `start` event (the addresses and parts, the internet check's address, the interval, the timeout
and speed site and `speed_mode` (`adaptive` or `off`) in force, the versions, `travel_class` and `travel_class_from`, and `device`) and the last a `stop` event with the number of rounds. Each round
between them holds:

| Key | What it is |
|---|---|
| `t`, `at`, `round` | the time (milliseconds since 1970, and as UTC text) and the round's number |
| `asked`, `bases` | the feed addresses asked this round, and each address's state: `ok`, why not, or null when never asked |
| `bases_text` | what an address said when it answered with something that is not the feed (a sign-in page, say) |
| `base`, `ip`, `tls` | when the feed answers: the address in use, the machine that answered, and `untrusted` when its certificate was refused and it was read anyway |
| `feed`, `ms` | each part's answer as data, and how long each took |
| `errs`, `skipped` | why a part failed (with `<part>_text` when it answered something that is not data), and the parts not asked because they keep failing |
| `first` | once for each part: its response headers, its content type and whether the feed used the function name it was given |
| `index` | once for each address: the feed's own index, or why it could not be read |
| `probe` | the internet check: `ms` and the status `code`, or `ms` null and `why` |
| `wifi` | first round only, on a Mac: the laptop's own Wi-Fi link |
| `laptop` | the laptop's power, battery, low power mode, CPU limit, load, swap and the seven `wifi_` fields of its link (above); absent when nothing could be read |
| `speed`, `speed_from` | the speed sample: `bytes`, `ms`, `first_byte_ms` and `kbps` (null when too fast to measure or nothing arrived), with `why` when it failed (alone, when the page could not be read or names no script); and the script's address, in the round it is found and again whenever a 4xx answer makes it be looked up again |
| `link_busy`, `rx_bytes`, `traffic_from` | in a round with a speed sample: whether the traffic was busy (true, false, or null when there was no delta to judge: nothing could be read, or `--no-traffic-read`), the bytes received since the last good reading (from the site's connections, or less the samples' own on the interface), and which reading it was: `site`, `interface` (the fallback) or null. With `site`, `rx_unattributed` is how many of `rx_bytes` came on UDP sockets with no remote address (possibly the film over QUIC); the log stays version 3, as the import reads only added fields it names |

A part that fails three rounds running is then asked only every tenth round (`--retry-every`), and so is every
address but the one in use. A certificate that was refused is tried again at each of those full checks, so
`untrusted` is never carried from memory for longer than that. A round that fails as a whole is a line with only
`t`, `round` and `error`.

## Running it

Once, to put a copy where a double-click can start it:

    mkdir -p ~/train-feed-logger
    cp scripts/train-feed-logger.py ~/train-feed-logger/train-feed-logger.command

On the train: double-click that file (or run it in Terminal), answer the question, leave the window open, and close
it when getting off. `--help` lists the options; `--rounds 2` makes a short trial.

Afterwards the log is imported on Admin's Train journeys page: `journeys.md`.

## What nobody has verified

- **A real train.** The script has only met the stand-in feed in `scripts/test/`, whose `position`, `connectivity`
  and `users` answers follow what has been published about the feed; `user` and `system` are invented.
- **That LNER's current trains publish the feed at all**, and over `https` with a certificate a browser accepts.
- **Starting it by double-click.**
- **A Mac with an Apple chip.** The laptop reads were tried on one Intel Mac on macOS 15 (the Wi-Fi read of every round
  took a twentieth of a second, with no scan and no prompt). An Apple-chip Mac prints a different `pmset -g therm`
  (it may have no `CPU_Speed_Limit` line) and a different chip name; the parsers give null for what is not there.

## Where the feed's description comes from

A 2016 comment on <http://www.trefor.net/2012/11/13/train-wifi-the-unexpurgated-truth/> (an East Coast train between
Newark and King's Cross) lists the addresses and shows the `connectivity` and `users` answers. The npm package
`live-icomera-position` reads `position` from `https://www.ombord.info/api/jsonp/position/?callback=cb`.
