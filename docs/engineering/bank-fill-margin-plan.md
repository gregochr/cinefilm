# A fill margin for the look-ahead bank — plan

Owner, 2026-12-04: "Go for it", after the diagnosis below. One small PR. It changes how far the look-ahead bank's
front fetches while it fetches at the top banked rung, and nothing else: not the curve's safety test, not when the
bank turns on or off, not the ceiling's rule, not the floor hold or the re-bank.

## What the replays showed (23 Nov, 136 min, v0.12.1 and the 480p hold build `2e691e1f`)

Both builds had 440 s of 240p on screen with the link at 2 Mbit/s or more, to the second. About 150 s of it came
from one moment:

- From minute 28 the bank was on for a mapped stretch ten minutes long, with a 90 s stretch before it. It fetched
  at 480p, the ceiling's rung, and stopped at about 770 s ahead: the front's need, `R_b` at the next stretch's start
  (`buffer-curve-plan.md`, Amendment 2). That need counts on `b` (480p) refilling at the link's current growth in the
  90 s between the two stretches: about 2.2 s of film a second on a 4.4 Mbit/s link, so about 200 s.
- At minute 36, 53 s before the long stretch, the link dipped (4.2 → 2.6 Mbit/s). `R`, built with the lowest rung's
  growth on the current link, rose from 482 to 832 s in 30 s. At 36.2 the film ahead was 778 s; over the next 60 s
  480p's projection reached about 833 s and 360p's about 879 s, both short of the stretch's 881 s, so the ceiling
  fell to 240p, the lowest rung, the only one left (`chooseCurve`).
- hls.js then fetched about 30 s of 360p and 120 s of 240p in 30 s, on a 4 Mbit/s link. The stretch was mild on the
  day (the film ahead never fell below 480 s), and that film played at minutes 49–51 with the link back at 4 Mbit/s.

The rest of the 440 s is film fetched in minutes that really were bad (100–800 kbit/s), which played later. The hold
lets go there by its arithmetic, and only a patch re-bank could replace it (`patch-rebank-plan.md`, parked).

**26 Nov (32 min) is a different case.** The bank never turned on: with the link good, `R` was near 0 until the link
fell, and then it jumped to 683 s with about 300 s in hand. A fill margin cannot help a bank that is not on; that case
is not addressed here.

## The change

**`FILL_MARGIN_S` = 150 s.** When the bank is on and the front fetches at the **highest banked rung** of the ladder
(480p on the usual 240p–720p ladder; the original on a copy ladder whose original is the top banked rung), the need
handed to the front is the curve's front need **plus 150 s**. At any lower rung, it is the front need as now.

- **Where:** `hlsjsEngine.js`, the two places that hand the need to the front. One helper decides it from the rung
  the front **actually** fetches at and the front need:
  - in `stepBank`, `episode.requests.chosenRung()` read after `steerFront` (which already runs before the update).
    Not `frontRungOf(answer.ceiling)`: `steerFront` holds a rise back for up to `RISE_EVERY_MS` (60 s), and
    `turnOn` sets `lastRiseAt`, so the ceiling can be at 480p while the front still fetches 360p; the margin then
    would fetch 150 s more 360p;
  - in `turnOn`, `const rung = frontRungOf(answer.ceiling)` computed once and used for both the margin and
    `front.start({ rung })`. Today its `requests.update` runs before `front.start`, when `chosenRung()` is still the
    front's default; the update moves after the start, or reads `rung`.
- **Not added** when the need is 0: the off decision (`offDecided`), the look-ahead lapsing, and a gap (the decider
  hands the front 0 itself, `bankRequests.js`). `needed`, `quietSteps`, the off minute and the release are unchanged:
  the margin only moves how far the front fetches while the bank is on anyway.
- **The ceiling falls below the top banked rung:** the next update hands the front need without the margin, so the
  front never fetches margin film at a low rung. That is the reason for the rung condition: at 240p the margin would
  add 150 s more of exactly the film this change is meant to avoid.
- **Why 150 s:** the shortfall on 23 Nov peaked at about 125 s (`R` 881 s against 756 s ahead, at 36.0). With the bank
  at 770 + 150 = 920 s (about 906 s at 36.0, after the same lag that took 770 to 756), 480p's projection over that
  minute stays above `R` = 881 s even at zero growth (the run's own numbers give about 1.0 s a second), so the
  ceiling stays at 480p. The limit does not bind (480p's `bankS` is about 3,500–3,800 s), and the 30 s `MARGIN_S`
  does not apply to holding the last ceiling. The shortfall that decided the fall was about 48 s (881 − 833), so
  150 s is generous, not tight: it also covers a deeper dip than this one. A larger margin costs more bytes and a
  later release (below).
- **The cost:** 150 s at 480p is about 27 MB per episode, fetched while the link is good (about 55 s of wall time at
  4 Mbit/s). The bank's limit is 600 MiB (`BANK_LIMIT_BYTES`, about 3,800 s at 480p); `wants()` still stops at the
  limit. The server's encoder runs 17–20 times real time at 480p (`outside-bank-plan.md`, step 0.3): 150 s more ahead
  is well inside it.
- **A later release (a cost):** after the off decision the need is 0, and the bank releases hls.js only once the
  held run ends within 100 s of hls.js's buffered end (`heldRunEndsNearBuffer`). With up to 150 s more held, that
  takes up to about 150 s more playback, and until then hls.js stays on the bank's manual level (480p at most): Auto
  cannot reach 720p. The same extra film is still held when a stretch ends. So each episode can show up to about
  150 s of 480p where the link would have carried 720p. On the train the link rarely carries 720p (0 s of 720p on
  23 Nov in both builds), but the proof measures it.
- **Effects elsewhere:** more film ahead at 480p only raises every projection, so the ceiling can only stay as high
  or higher; `needed` and `quietSteps` are unchanged in practice (the first term of `needed` ignores the film ahead,
  the second is already met at the front need); the re-bank needs 470 s ahead and is unaffected; the floor hold is
  off while the bank is on (unchanged).

## Tests (`hlsjsEngine.bankWiring.test.js`, each with the value beside it)

- Bank on, the ceiling at the top banked rung: the front's update carries `need` = front need + 150; the same at the
  next lower rung carries the front need alone. Asserted on `front().update`'s exact arguments, not a call count.
- `turnOn`'s first update carries the margin when the front starts at the top banked rung, and not when it starts
  lower.
- The ceiling falls from the top banked rung to the one below while on: the next update drops the margin. The
  ceiling back at the top banked rung while the rise gate still holds the front at the rung below (55 s after the
  last rise or the turn-on): no margin; at 60 s, when the front moves up, the margin.
- **Existing tests:** `startHlsJs` takes the margin as an option, `fillMarginS = FILL_MARGIN_S`, as it already takes
  `reconnectMs = RECONNECT_MS`. The fixtures `NEEDED`, `LOW_NEED` and `QUIET` have `ceiling: null`, the top banked
  rung, so with the default they get the margin:
  - the expectations of `need: 600` (around lines 1081, 1085) become `600 + FILL_MARGIN_S`, with the default;
  - the suites built on a front that goes idle at a small need at the top rung pass `fillMarginS: 0`, with a
    comment saying they test the off decision, the release or the pause, not the fill: the `pausing` suite
    (`idleFront`, around lines 673–718, "at F: nothing more"), and the off and release suite (`onWithRun`, `LOW_NEED`,
    `QUIET`, the expectations of 38, around lines 1362–1600). Their rungs, held runs, counted server calls and
    comments stay as they are. Lowering their ceiling instead would put a 360p fetch inside a 480p held run (mixed
    rungs, the boundary paths), cap Auto, and let the rise gate bring the margin back 60 s in; lengthening the held
    run cannot work, since the release tests need the run to end 96–100 s past the buffer's end.
  - How: the test file's `world()` (which builds the engine; today it takes `{ auto, fetched, ladder }`) gains a
    `fillMarginS` parameter and forwards it to `startHlsJs`; left undefined, the engine's default applies. The
    `world()` calls inside the two suites above become `world({ fillMarginS: 0 })` (or a suite-local helper doing
    that); no other call passes it, which the diff review checks.
  - The new margin tests use the default. No assertion is loosened.
- Off decided, the look-ahead lapsing, and a gap: `need` 0, never 150.
- A ladder whose highest banked rung is not 480p (a copy ladder): the margin follows that rung.
- A front need that is itself 0 while on: 0, not 150.
- `FILL_MARGIN_S` exported and asserted as 150 in one place, the others reading the constant; one test that the
  default option is that constant (an engine started without `fillMarginS` adds 150).

The test-class check and one mutation run on the changed file cover the helper's branches.

## Proof before release

Replays of 23 Nov (1, 136 min) and 26 Nov (66, 32 min) on the build, against the 480p hold build's runs (`hold480`),
and the next journey's record on all three builds:

- **no more stalls** than the 480p hold build on each record (none so far);
- on 23 Nov, **less 240p and 360p on screen with the link at 2 Mbit/s or more** and more 480p, and the ceiling not
  falling to 240p at minute 36; the bytes fetched, the 720p on screen and each episode's release time beside it;
- on 26 Nov, the same as the 480p hold build within replay noise (the bank never turns on there).

The release is the owner's; if the next journey shows a stall or less 480p, the PR stays merged but unreleased.

## Not in this change

The 26 Nov case (a bank that turns on too late because `R` is built on the current link). A rule that tops up at the
highest rung able to close a shortfall in time, in place of the lowest (it would change the curve's safety test). The
patch re-bank.
