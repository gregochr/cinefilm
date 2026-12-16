# Patch re-bank — plan

Owner, 2026-12-03: "Should we tune the playback curve?" The answer was no: the curve is not what costs quality.
The diagnosis (below) found the cost in the re-bank (`step-up-bank-plan.md`, PR B), and the owner said "Y" to
planning this fix. One PR, under 1,500 lines. Nothing here changes the buffer curve, the look-ahead bank or
hls.js's own choices; it changes when the existing re-bank may start, and where.

**Parked on 2026-12-03, unparked on 2026-12-04** (owner: "Yes, straight up"), after the 480p floor hold (#403) and
the look-ahead bank's fill margin (#405) were released in v0.12.2. Those two took the 23 Nov patch at minutes
36–55 away; what is left of the low film on a good link is film fetched in really bad minutes, and the 26 Nov case
is the same (the replay starts three minutes before a ten-minute bad spell; the 240p shown at minutes 80–85 is that
spell's film). This plan is the change that can replace such film once the link is back. The re-bank runs only while
the look-ahead bank is not holding hls.js (`rebankStep` returns while `bank` is set), unchanged.

## What the replays showed (v0.12.1, `84ed5b67`)

- **26 Nov, 32 min.** The first replay of v0.12.1 had 445 s of 480p, the shared-curve build 917 s. A second replay
  of the same build had 917 s. The difference was one re-bank, started at the same moment in both (minute 15, a
  full bank of 240p refetched at 480p), undone in one of them at a one-minute link dip at minute 16.5 (no fragment
  trouble, no ceiling change), followed by the ten-minute cool-down. Replay noise, not the curve.
- **23 Nov, 136 min.** 1,045 s of 360p and 440 s of 240p were on screen with the link at 2 Mbit/s or more. In almost
  all of it the curve set no ceiling, the bank was full (480 s) and nothing was required for a stretch ahead. With
  the bank full, hls.js fetches at playing speed, so a dip puts a few minutes of 240p or 360p into the bank, and that
  film plays about eight minutes later, often on a good link. The whole run had **one** re-bank.

## Why the re-bank cannot help (rebank.js today)

1. **It needs every fragment from playhead + 300 s onward at one rung N.** After a dip the bank is a low patch
   followed by film at the rung hls.js went back to: mixed, so it returns null.
2. **It goes to N + 1.** When the tail is uniform it is uniform at 480p (hls.js is back on it), and 720p is above
   `champagneBase`: nothing to do. The low patch is behind that tail.
3. **It never touches the 300 s in front of the playhead**, and the patch is usually inside it by the time the link
   has been good for a few minutes.
4. **It needs the lower middle of the first-byte rates at 3 × the new rung's peak**: 3 × 1,328 = 3,984 kbit/s for
   480p. The train's Wi-Fi caps a device at 5 Mbit/s; on 23 Nov 40 of 132 minutes reached it.

## Spike in the browser pane (2026-12-03, hls.js 1.7.4, real Chromium, the mux test stream)

Bank 0–200 s at 184p, paused. The question: can a patch be cut out of the middle and refilled?

- **A flush of the middle, `BUFFER_FLUSHING {startOffset: a, endOffset: b}`: rejected.** The first try (60–120 s)
  refilled at the raised rung, and hls.js then flushed and refetched the 120–200 s tail itself. The second
  (100–140 s) left a 0.08 s gap at the cut (99.95 to 100.03); hls.js loaded one fragment, then sat IDLE with 30 s
  missing, because the fragment at its buffered end was already appended. Played across, the gap raised
  `bufferSeekOverHole` and a `waiting` event (our engine counts `waiting` as trouble), and hls.js again refetched
  the tail after the hole. So a middle flush saves no bytes and can leave a hole that is filled only once the
  playhead reaches it.
- **A flush to the end, `{startOffset: a, endOffset: Infinity}` (today's mechanism): reliable.** Three cuts (200 s
  at 480p, 240 s at 288p, 270 s at 480p, one of them right after a patch at a different rung) each came back as one
  range. As in the first spike (`step-up-bank-plan.md`), the fragment that starts loading at the moment of the
  flush can come back at the old rung; it is one fragment, and the rule below needs hls.js already fetching the new
  rung, which is what kept it to that in the spike.

## The change (rebank.js, and one line of the engine)

**Where:** from the start of the **first fragment at or after playhead + `REBANK_KEEP_S` whose level is below T**,
to the end (flush to `Infinity`, as now). Fragments between playhead + `REBANK_KEEP_S` and that point are at T or
above and stay. A bank with no such fragment: null.

**To what:** T = the level hls.js is fetching now (`fetched`). It must be at or below both the cap Auto is under
(`applied`) and `champagneBase` (480p); otherwise null (refused, never clamped: a clamped T below `fetched` would
let hls.js refill above the floor, and above 480p its own buffer target, about 256 s at 720p, never lets the buffer
back to the end it had at the flush, so the floor would stay on). Every banked fragment from `from` onward is at T or below,
otherwise null (better film after the patch is never thrown away). T is above the patch's level by definition.

**Owner answer (2026-12-04): straight to T.** The owner had asked on 2026-11-23 for steps of one rung. One rung
cannot work with a flush to the end: the floor is only a minimum, so hls.js refills above it at its own rung, and a
patch followed by film at 480p (the usual case) would either be refused (better film after it) or need Auto capped at
one rung up, which would also bring the 480p after it back lower. Straight to T replaces the patch in one refetch,
throws nothing better away, and shows no step on screen at all.

**Conditions** (all must hold; unchanged unless named):

- the bank at least `REBANK_MIN_AHEAD_S` (470 s); nothing in flight; no trouble;
- `levels[T]` exists (kept from today's `!levels[next]` guard: the engine reads `hls.levels[decision.level]`);
- no undo in the last `REBANK_COOLDOWN_MS` (10 min); no trouble, step down or re-bank in the last
  `REBANK_QUIET_MS` (120 s);
- **changed (buffer-led-rung-plan.md, decision 2):** no more than `REBANK_REFUSE_GOOD_S` (30 s, was 60 s) of film at T
  follows the patch (every banked fragment at T from `from` onward, summed); more would be thrown away and fetched
  again at the same rung, bytes spent twice on a link that counts them. The earlier condition on `from` − playhead
  (under 460 s) went with the old "done" rule it protected, and `from` must lie inside the unbroken run ahead of
  the playhead (`from` < playhead + `aheadS`), so a patch in a later buffered range is refused;
- the floor hold's tier at T, where T has one, is engaged: `tierEngaged(T)` (added by #403 for `next`; else the
  re-bank would be undone at once);
- the buffer curve keeps T from the film that stays: `curveSafe(T, REBANK_KEEP_S)`;
- at least `REBANK_MIN_RATES` (3) first-byte rates, and their lower middle at `REBANK_HEADROOM` × T's peak.

**Constants: all unchanged** (`REBANK_KEEP_S` 300, `REBANK_UNDO_BELOW_S` 270, `REBANK_HEADROOM` 3). The first draft
lowered them to 240, 210 and 2 ×; review showed why not:

- the first-byte rates leave out each fragment's wait for its first byte and the encoder, so 2 × on those is
  nearer 1–1.5 × of real delivery on a train, and the old 3 × is that margin;
- after a cut at + 240 the bank refills at about 1 s a second at 2 ×, so it is under 460 s for about 220 s, not
  120 s;
- with no look-ahead running (a hotel, a journey with no map), `curveSafe` passes everything
  (`rungSafe`, no stretches), so the bank would be at 240 s, not 480 s, when a long bad spell starts (the longest
  on 26 Nov: eight to nine minutes under 520 kbit/s). The owner's order is no stall first.

**Engine:** `curveSafe(next, REBANK_KEEP_S)` and `tierEngaged(next)` become `curveSafe(T, REBANK_KEEP_S)` and
`tierEngaged(T)` inside `rebankDecision`; the engine passes the same callbacks, and `rebankLevel` is T, so the tier
undo in `holdStep` follows T's tier as it follows `next`'s today. `rebankStep`, the floor, the flush to `Infinity`, `flushed`, done and every undo
path are unchanged. The decision still returns `{ level, from }`.

**How often it can act:** with the bank full at about 480 s and hls.js fetching at playing speed, film fetched X
minutes ago sits about 480 − 60X s ahead, so a patch is between + 300 s and + 460 s only for about the first three
minutes after it was fetched. The step down's 120 s quiet and hls.js back on T for long enough leave roughly one
minute per dip. The plan makes no count of chances from the minute table: the proof (below) counts the re-banks and
what each replaced. The gain is a few minutes of better picture per journey at most.

**The cost:** each re-bank refetches the film from the patch to the end of the bank: at most 180 s at T, about
30 MB at 480p. The replays report the bytes fetched.

## Tests

**rebank.test.js**, each at its boundary, the value that just fails beside the one that just passes:

- a mixed bank (a 240p patch, then 360p up to the end, past + 300 s, `fetched` 360p) starts, with `from` the
  patch's first fragment and `level` 360p; a one-fragment patch starting 0.1 s inside + 300 s does not, and one
  starting exactly at + 300 s does; a patch of several fragments straddling + 300 s starts at its first fragment
  past + 300 s (today's "skips a fragment that begins 0.1 s short" test is rewritten to this);
- film above T between + 300 s and `from` stays and does not block;
- `banked` out of start order (the engine appends in arrival order): `from` is still the earliest low fragment;
- a mixed 240p/360p patch with `fetched` 480p: `from` is the first fragment below T, wherever the 240p sits;
- a fragment above T after `from` returns null;
- a bank wholly at T, or with no fragment below T past + 300 s, returns null;
- `fetched` above `applied`, above `champagneBase`, null, or with `applied` null returns null; `fetched` equal to
  `applied` passes;
- T at `champagneBase` passes, one above fails;
- `fetched` past the end of `levels` returns null;
- 30 s of film at T after the patch passes, just over (30.1 s) returns null; film lower than T after it does not
  count;
- the headroom at exactly 3 × T's peak passes, just under fails, read against T's peak;
- `curveSafe` is called with T and 300, and its false blocks;
- straight to T: a 240p patch followed by 480p to the end, `fetched` 480p, starts with `level` 480p (not 360p);
  the same with `fetched` 360p returns null (the 480p after the patch is above T);
- `tierEngaged` is called with T, and its false blocks.

**hlsjsEngine.hold480.test.js** and the `rebankReady` helper in **hlsjsEngine.bank.test.js**: the "to 360p" cases
bank 240p with `fetched` 480p and expect 360p; under straight to T they become `fetched` 360p over 240p (still 360p).
With `fetched` 360p the 480p tier is never engaged, so those cases are **rewritten, not adjusted**: `rebankTo360`
asserts `PEAK_360` at the start, and "kept when only the 480p tier lets go" becomes "kept while the 360p tier holds"
(as the no-tier case does); the 360p tier letting go and hls.js forced down to 240p stay as they are. The "480p tier
lets go, 360p holds: undone" behaviour moves to one new test, where `fetched` 480p over a 240p bank starts at 480p.
Every helper is checked for the `fetched` that gives the T it means.

**hlsjsEngine.rebank.test.js**: the tests that assert "every fragment past + 300 s at one rung" and "N + 1" (the
mixed-rung, cap, headroom and "still on the old rung" cases) are rewritten to the new rule, not just renumbered;
one event-sequence test for the main case (LEVEL_SWITCHING down, the patch's FRAG_BUFFERED events,
LEVEL_SWITCHING up, the tail at T, then the flush at the patch's first fragment, floor set before the flush).
Size: about 500–700 changed lines, under the 1,500 limit.

## Proof before release

Replays of the 26 Nov (66, 32 min) and 23 Nov (1, 136 min) records, and of the next journey's record (recorded, not
watched, so no design here was tuned on it), with the build and with v0.12.2 (the `margin` runs, `ef0fe5a6`, the
code v0.12.2 was tagged on). One re-bank can swing a run by several minutes (above), so the 23 Nov record is
replayed **twice** on each build, and the bar is set on the mechanism, not on totals alone:

- **no stall** on any run;
- **every re-bank started** is listed with T, the patch's level, `from` − playhead and done or undone, read from
  `requests.json` (a segment fetched again at a higher rung) and the health's re-bank counts; the bar: each one
  replaced film below T with T, and none was undone by a link that stayed good;
- the seconds on screen that came from re-banked film, and beside them, per run, 240p and 360p on screen with the
  link at 2 Mbit/s or more, 480p, the bytes fetched and the re-banks started, done and undone.

If a run stalls, or a re-bank throws away film and is undone on a good link, the PR stays merged but unreleased and
the owner decides.

## Not in this PR

Lower margins (keep, undo, headroom): only if the owner trades stall risk for picture. The ten-minute cool-down
after an undo (26 Nov's lost re-bank) is a separate question: one run in two lost it, so
it needs more than two runs to judge. A middle-of-the-bank patch (rejected by the spike). Anything above 480p.

## Done and refusal (buffer-led-rung-plan.md, decision 2)

A re-bank is **done** once the buffer's end has reached the end it had as the flush was asked for (within half a
second, `HOLE_S`), i.e. the refetch has replaced what was thrown away; it is no longer done merely because the bank
is deep again (`REBANK_DONE_AT_S` is gone). It is **refused** when more than 30 s of film at T follows the patch.
Undo causes are unchanged.
