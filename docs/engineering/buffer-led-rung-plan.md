# Buffer-led rung plan

Status: draft for the owner, revised after one adversarial review. Step 0 is built; decision 1 is built (`fix/hold-release-median`, the lower middle of the samples and a zero per hung span); decision 2 is built (`fix/rebank-done-and-refusal`: refusal over 30 s of film at T after the patch, lowered from 60 s to 30 s by the owner after the replay, because each re-bank threw away about 56 s already at the target; done when the buffer's end has reached the flushed range's end).

## The finding

A train run with no GPS fix, and so with no look-ahead, played a 92-minute film for 86 minutes. It had no stalls.
Time on each rung: 480p 72%, 360p 14%, 352p 14%. Its segment log shows the following.

- **Every step down from 480p followed one slow fragment, with 350 to 483 s in hand.** A 480p fragment (about
  4.3 s of film, about 700 KB) normally loads in 1 to 4 s. Each step down came right after one that took 15 to 31 s.
  The fragments either side of it ran at 1.5 to 4 Mbit/s. A few 480p fragments of about 13 s caused no drop.
- **One fragment is enough to let go of the floor hold** (`floorHold.js`, "spend the buffer before the quality").
  The release reads the lowest of the last three fragments' rates and the rate of the fragment in flight. It
  measures that against the 480p level's peak bitrate, and the browser buffer caps the time in hand at about 480 s.
  At 480 s in hand the hold lets go below about 270 kbit/s; at 424 s, below about 390 kbit/s. A single 25 s
  fragment is under both. The slow reading then stays in the last three for three more fragments.
- **The length of each low spell is the step gate, not the link.** Once hls.js has stepped down, the gate lets it
  climb one rung per minute without trouble. Each spell is about a minute at 352p, then a minute at 360p, then
  480p, with the link at 1.3 to 3 Mbit/s most of that time.
- **The patch re-bank churns for the same reason.** It starts when the bank is full: it throws away the film from
  the first low fragment onwards (to the end of the buffer, since flushing a middle piece left holes) and fetches
  it again at the higher rung. The flush drops the time in hand to about 300 s, where one ordinary slow fragment
  lets go of the tier. The re-bank is then undone half-way, and the rest of the thrown-away film comes back at
  352p. In two cases that was worse than what had been thrown away. The two re-banks that did finish also threw
  away 13 fragments each that were already at 480p, and fetched them again at 480p. On a train, the Wi-Fi counts
  those bytes.

Ruled out on this run: fragment trouble (no fragment failed or timed out before the laptop slept), a network change
(no reconnects, no network errors), the look-ahead's bank and curve, the held upgrade and the short buffer. None of
them was active.

## The decisions (the owner's)

1. **One slow fragment no longer lets go while there's plenty in hand.** The release reads the buffer and a robust
   figure for the link: the median of the recent fragments, not the lowest. The arm and release horizons stay
   apart, as today (arm at 15 minutes of film at the held rung, release at 10), so the hold doesn't flap. The
   absolute floor of 180 s in hand stays as it is: it covers one stuck fragment of up to 120 s.
   - **A dead spell must still let go.** In a dead spell no fragment finishes, so the median would go stale. A
     fragment in flight for more than three times its film's length therefore counts as a zero reading in the
     median, and so does each further such stretch while it hangs.
   - **What this does:** hls.js keeps a level it is already on while that level is the floor, so most of this
     run's step downs would not happen. No pull and no change to the step gate are needed for that.
2. **A re-bank is undone only by the same buffer rule** (decision 1's release), not by one fragment. It is done once
   the buffer's end has passed the old flushed end, not once it is merely full again. It never throws away film
   already at its target rung after the patch: it is refused when more than 30 s of film at the target follows (the owner lowered this from 60 s after the replay)
   the patch.
3. **A pull back up to 480p is not in this plan.** Today the hold only keeps a floor, and climbing back is the step
   gate's minute per rung, a settled rule. If the proof after decisions 1 and 2 still shows minutes below 480p
   with plenty in hand, a pull comes back to the owner as its own decision. It would override "up one level at a
   time after 60 s".

Unchanged: the curve ceiling (the hold never goes above it), the bank (the hold is off while the bank is on, as
today), champagne (above 480p), and the gear, which stays parked.

## Steps, each one PR of 1,500 changed lines or fewer

0. **The rig reproduces it.** The replay rig paces the link one figure per minute, and one slow fragment
   disappears inside a minute's median. So:
   - the rig gains a per-fragment trace, built from a run's segment log, that paces each fragment as it was;
   - it also traces the hold: each tier armed or let go, the input that let it go, and the gate's cap;
   - **main must reproduce most of this run's nine step downs from 480p on that trace.** If it doesn't, nothing is
     built, because the proof would prove nothing.
   Scripts only.
1. **Decision 1:** `floorHold.js` and the engine's `reevaluateHold` inputs: the median, the zero reading for a hung
   fragment, the horizons. Each with its own unit tests.
2. **Decision 2:** `rebank.js` and the engine's `rebankStep`: the undo, "done", the refusal. Each with its own tests.

## The proof

Each record is replayed on main and on the change:

- **This run's per-fragment trace:** at least most of the nine step downs from 480p on main, none or nearly none
  on the change, no stalls.
- **The earlier rides' minute records, including the one with whole minutes at zero:** no more stalled time
  than main.
- **No film fetched again at a lower rung than it already had,** and the bytes fetched again at the same rung
  reported.

## Out of scope

The look-ahead and the map, which need positions; the pull (decision 3); and the gear and re-bank-on-gear work,
which stays parked.
