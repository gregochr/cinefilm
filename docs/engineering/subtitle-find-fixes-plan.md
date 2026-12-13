# Forced subtitles: find the files that exist — plan

Status: plan, 2026-11-26, written at the owner's request ("Yes, find first"). The causes below were proved first on the
production database (read-only queries the owner ran, 2026-11-26).
Held on 2026-11-26 while a per-film Claude check of the need was tried. Resumed unchanged on 2026-12-04, when that
check was paused ("Need from the web: tried and paused" below). No subtitle code has changed on `main` since the data
was taken.

## Why

The owner's goal: when a film arrives, CineFilm decides whether it needs forced subtitles, finds them, makes sure they
line up with the speech, and shows them by default. The root cause of ten years of trouble was DVDFab, which rips a
DVD's forced subtitles but not a Blu-ray's. Files fetched by hand or through Plex often never lined up.

A scorecard of the library (2026-11-26):

- **Deciding the need works.** One film, 33 Days, is undecided.
- **Showing forced subtitles by default works.** They show while captions are off.
- **Finding has a hole.** The Admin lists 18 films that need forced subtitles and play none, although OpenSubtitles
  lists a forced file for each.
- **Lining up has the biggest hole.** 143 of 176 forced downloads have no timing verdict, and no file has ever had an
  automatic offset. That is a later plan. This plan only fixes finding.

## What the data shows

15 films have an OpenSubtitles forced count above 0 and no forced file playing. (The Admin's other 3 are films whose
own file failed its checks. This plan does not touch them.) The stored files were looked at by size, by lines per
minute of the film's runtime, and by a sample of their lines. Each film has one of four causes:

1. **The "forced" file is really full subtitles.** These are 300 lines or more, at 10 to 20 lines a minute:
   - The Holdovers (2,489 lines), Willy Wonka & the Chocolate Factory (1,579) and 28 Years Later: The Bone Temple
     (1,108);
   - Moana (323 lines, 3.1 a minute), which is English songs and dialogue ("If the wind in my sail on the sea…").

   CineFilm rightly turns these down. They stay listed.
2. **A foreign-language film is marked as needing forced subtitles:** Oldboy (Korean), The Girl Who Played with Fire
   (Swedish) and The Way of the Dragon (Cantonese). In `ForcedNeed.decide`, "OpenSubtitles has a forced file" is
   tested before "the original language is not English". These films need full subtitles (the owner, 2026-11-26: "I
   want the UK Theatrical experience"), and the full-subtitle need already covers them.
3. **A genuine forced file is turned down for having 300 lines or more.** These films have long foreign scenes:
   - The Godfather Part II: 300, 308 and 312 lines, 1.6 a minute. Young Vito's Italian scenes ("Come see me in
     another six months").
   - Captain Phillips: 339 and 340 lines, 2.6 a minute. The pirates' Somali ("Give me some khat").
   - Man of Tai Chi: 433 lines, 4.3 a minute. Mostly Chinese.

   `SubtitleComparison.FULL_LINES` (300) calls any file that long full subtitles.
4. **The only forced file on OpenSubtitles is split into parts** (an old two-CD release): A Fish Called Wanda,
   Blood Diamond, Frost/Nixon, Miami Vice and The Hurt Locker. The search counts it, but keeps single-file candidates
   only (`os_candidates` is `[]`). Joining the parts needs the point where the second part starts, which nothing
   gives. They stay listed, but the Admin says why.

**Lines per minute, across every stored OpenSubtitles file** (by the longest edition's runtime):
- All 170 forced files in use as downloads are at 4 a minute or fewer.
- The 12 full downloads, for foreign films, run from 2–4 a minute (one file, 312 lines) up to 20.
- Unused files of 300 lines or more under 6 a minute are the four films above, plus:
  - Dances with Wolves (336–464 lines, 1.9–2.6 a minute): its genuine Lakota forced files, although TMDB lists only
    English;
  - The Equalizer 3 (348, 3.2 a minute; TMDB lists Italian and Portuguese);
  - The Assassin, Martyrs and The Way of the Dragon (4.2–5.2 a minute), which are foreign-language films;
  - The Revenant (834, 5.3 a minute), full subtitles.

**What the data rules out:**
- Line rate alone does not separate Moana (3.1) from the genuine files (1.6–4.3).
- TMDB's languages alone do not either: they list Dances with Wolves as English only. So an English-only TMDB entry
  must never stop a forced file of under 300 lines, as it does not today.
- No foreign-language film plays a forced file today (query, 2026-11-26), so cause 2's fix takes nothing away.

## The rules (fixed now)

1. **A foreign-language film does not need forced subtitles.** `ForcedNeed.decide` tests the original language before
   the OpenSubtitles count. Order:
   1. the owner's choice;
   2. the owner's own file;
   3. an embedded forced track;
   4. **the original language is known and not English → not needed** (`FOREIGN_LANGUAGE_FILM`);
   5. the OpenSubtitles count;
   6. the rest as now.

   A film with no languages yet stays `UNKNOWN` unless one of tests 1–3 or the count decides it.

   **This reverses part of decision 69** (`forced-subtitles-plan.md`), which put the OpenSubtitles files before the
   foreign-language rule "so a real forced file or track still wins". The owner's own file and an embedded forced
   track still win. An OpenSubtitles "forced" file for a foreign-language film was full subtitles in every case seen
   (Oldboy 1,008–1,035 lines, The Girl Who Played with Fire 870–885, The Way of the Dragon 490–663), and the UK
   theatrical experience gives such a film full subtitles. PR 1 reorders that plan's rule table: rows 4 to 6 become
   "original language known and not `en`" (old row 6), then the OpenSubtitles count (old row 4), then "TMDB not asked
   yet" (old row 5), so a film with no languages still reaches the count before `UNKNOWN`. It adds a note to decision
   69, and updates every reference in that plan to a forced-need table row by its old number: the notes after the
   table ("not rule 6"), the paragraphs that say "rule 4", the phase-5 paragraphs that say "rule 6", and decision 63.
   References to other rules that share a number (AGENTS.md's rule 5, the security rules 4, 5 and 8) are left alone.
2. **One test for "forced-sized".** A file of under 300 lines is forced-sized, as now. A file of 300 lines or more
   is forced-sized only when all three hold:
   - the film's original language is English (so no foreign-language film's sparse full subtitles are affected: The
     Assassin, Martyrs, The Way of the Dragon, and the two full downloads at 312 and 395 lines);
   - TMDB lists a spoken language for the film other than English;
   - its lines per minute of the film's runtime (the longest edition) are **at most 4.5**.

   Otherwise it is full subtitles, as now. Applied to the data:
   - accepted: The Godfather Part II, Captain Phillips, Man of Tai Chi and The Equalizer 3;
   - still turned down: Moana (English only), Willy Wonka, The Holdovers, 28 Years Later and The Revenant (too dense);
   - Dances with Wolves' long files stay full-sized (English only on TMDB). It plays the owner's own file.

   **Where the test replaces the 300 limit.** It replaces every use that decides whether a downloaded or stored
   OpenSubtitles file is forced or full, on the forced side and in the timing checks:
   - choosing a forced download (`DownloadPlan.promotable` for the forced kind, called from `ForcedDownloadService`
     and the hourly `ForcedDownloadRefresher`, and the forced fetch order);
   - which stored files count as full references for timing (`TimingReferenceRule`, `TimingReferenceService`,
     `SidecarTimingService`, `TimingReferenceFetch`);
   - how a comparison treats a full reference or a full served file (`SubtitleComparison`, `ReferenceWalk`,
     `DownloadedFit`), including the forced-file check against OpenSubtitles in `SidecarCheckRefresher` (its
     `AGREES` proves a download or an owner's file), `DownloadPlan.promotion` (the cut test before a promotion) and
     `SidecarTimingRefresher` (`DownloadedFit.choose`).

   Without the timing sites, a newly accepted Godfather II download (312 lines) would be fitted against its sibling
   forced file (308) as if that were full subtitles, and could be called aligned on no real proof. The Equalizer 3's
   348-line file is used that way today.

   **Where it does not.** These keep the 300 limit, and PR 2 lists each:
   - the full-download path (`promotable` for the full kind, as `FullFitProbe` calls it: a full file still needs 300
     lines or more). Only `FullFitProbe` calls it for the full kind alone; the callers that pass a kind decided at run
     time (`ForcedDownloadRefresher`, `ForcedDownloadService.addLocked` and the picker, `DownloadPlan.toFetch`) take
     the facts and apply the test to the forced kind only;
   - the owner's own files in `ForcedChoice`: a failed own file of 300 lines or more is still dropped.

   **`DownloadedFit`'s 600-line guard stays.** `FORCED_SIZED_REFERENCE_LINES` (600) protects a fit against a
   reference of 300 to 599 lines that may be a mislabelled forced file. Under this test a long forced file that is
   forced-sized is no longer a full reference at all, so it never reaches that guard; the guard still covers the rest.
   PR 2b keeps the constant and its use in `looksFull`, and rewrites its Javadoc, whose example (The Equalizer 3's 348
   lines) becomes a forced-sized file. The constant's name is older than this plan's term and keeps its meaning: a
   reference size, not this test.

   **Which runtime.** The test always uses the longest edition's runtime, from the film's facts, so a file is judged
   the same for every edition. `TimingReferenceRule.qualifies` and its stored-reference check already take an
   edition's runtime for their own rules; those uses are unchanged.

   Both rules versions are raised, `DownloadedFit.RULES_VERSION` and `SubtitleCheckBase.RULES_VERSION`, so every
   stored check, and every fit against stored OpenSubtitles files, is judged again under the new test. Fits against
   a film's own English track are keyed without a rules version and are not re-run; they must stay that way.

   **Settled decisions this narrows** (`forced-subtitles-plan.md`; PR 2 adds a note to each): 34 (at least 300 cues
   is full, in comparisons), 48 (300 lines or more is never made a download), 49 (a promoted reference has fewer than
   300 lines) and the full-download rules' "forced needs fewer than 300 lines". Each now reads: unless the file is
   forced-sized by this test. Decision 45 (the owner's own file) is kept.

3. **Forced files that come only in parts are named.** The forced-need row gains whether OpenSubtitles' forced files
   are all multi-part (count above 0, no single-file candidate). The Admin then says "OpenSubtitles has it only in
   parts, which CineFilm can't use", not "OpenSubtitles has 1 foreign-parts-only file".

Moana, The Holdovers, 28 Years Later and Willy Wonka stay on the Admin list, with their reason. The owner may mark them
"Not needed" (no foreign scenes, or they're burned into the picture). The data cannot settle them, and a wrong guess either way costs subtitles.

## Expected after release (checked by the owner's read-only query)

PR 1 and PR 2 are released together (no tag between their PRs). Then:

- **Leave the "Forced subtitles not found" list:** Oldboy, The Girl Who Played with Fire and The Way of the Dragon
  (rule 1).
- **Gain a forced download within a day or two of the hourly download job:** The Godfather Part II, Captain Phillips
  and Man of Tai Chi (rule 2). The daily budget has room: 6 to 20 of 20 used.
- **Stay listed with the new reason:** the 5 films in parts (rule 3).
- **Stay listed as now:** Moana, The Holdovers, 28 Years Later and Willy Wonka, plus the 3 with failed own files.
- **Judged again:** every forced-file check, the owner's files' included (`SubtitleCheckBase.RULES_VERSION` is
  raised), and every fit against stored OpenSubtitles files (`DownloadedFit.RULES_VERSION`). Fits against a film's
  own English track are not re-run: their key carries no rules version, and the test never reaches them. A verdict may change either way where a long forced file was used as a full reference. An owner's file
  newly judged CHECK becomes due a replacement download, which then plays instead; one newly judged AGREES stops
  being due one. Every film whose verdict changed is listed, with what now plays.
- **Any newly played download may gain an offset:** the three gained downloads and any replacement are timed like
  any served file, so on a film with its own English track one may gain an automatic offset. The query shows it.
  For The Equalizer 3 the 348-line file stops being a full reference, so its verdicts may change. No file already
  in use changes offset: its fit against the film's own track is not re-run, and the OpenSubtitles fits that are
  re-run never set one (`SidecarTimingService.shouldApply` applies one only for an `EMBEDDED` reference).
- **Nothing else moves:** apart from the films above, no film gains or loses a forced need, no forced or full
  download in use changes, no owner's file starts or stops playing, and no forced file in use changes offset.

The query is run before, and again after the re-judging has finished. Per film it records:
- the forced need and its reason;
- the forced and full files that play, with each forced file's offset;
- the verdict counts.

## Build (each PR at most 1,500 changed lines; split in the brief if estimated over 1,200)

1. **Need order and the parts reason.** Backend `ForcedNeed`, the forced-need DTO and service, the Admin row's
   copy, the rule-table reorder and notes in `forced-subtitles-plan.md`, and the API contract in `foundation-plan.md`
   (the `FilmNeedDto` field list gains the parts flag, and the stated need order changes). Estimate about 400 lines.
   Tests:
   - each order case, including a foreign-language film with an OpenSubtitles count, and a film with no languages;
   - the multi-part flag, set only when the count is above 0 and no single-file candidate is stored;
   - the frontend test for the new copy.
2. **The forced-sized test.** None of the sites has the film's languages or the longest edition's runtime today
   (`TimingReferenceRule` has one edition's). They pass through
   `ForcedResolver`, `ForcedDownloadService`, `SidecarTimingService`, `TimingReferenceService` and
   `TimingReferenceFetch`, and `SubtitleComparison.compare` is passed as a function into `RateComparison.judge`. So
   PR 2 is split:
   - **2a: the helper and the forced download side.**
     - A pure helper takes the cue count and a small record of the film's facts: the longest edition's runtime, the
       original language and the spoken languages. It is built once per film by the caller.
     - It is used in `DownloadPlan.promotable` (forced kind), `ForcedDownloadService` and `ForcedDownloadRefresher` (with
       `DueDownload` or a small carrier holding the facts). The full kind keeps its fact-free overload for
       `FullFitProbe`.
     - Tests: the boundary cases (299/300 lines; 4.5 and 4.6 a minute; English only; foreign original; no runtime; no
       languages), and each real film above as a fixture from the 2026-11-26 queries.
     - Estimate about 1,000 lines.
   - **2b: the timing sites and the rules version.**
     - The same facts are passed to `TimingReferenceRule`, `TimingReferenceService`, `SidecarTimingService`,
       `TimingReferenceFetch`, `SubtitleComparison`, `ReferenceWalk`, `DownloadedFit` and `SidecarCheckRefresher`; into
       `DownloadPlan.promotion`'s comparison (the function it passes to `RateComparison.judge`); and into
       `DownloadedFit.choose`, whose parameters (today `choose(List<Long>, List<Reference>)`) gain the facts, which
       `SidecarTimingRefresher` carries in its `FitJob` and passes on. Both rules versions are raised. The notes on
       decisions 34, 48 and 49 and the full-download rules go in here, and `foundation-plan.md`'s statement of the
       300-line and 600-line alignment rules gains "unless the file is forced-sized".
     - Tests: a Godfather-like case (two forced-sized siblings of 300+ lines: neither is a full reference), and the
       Equalizer-like case.
     - Estimate about 1,300 lines, so the brief splits it in two (comparison and check sites first, then the timing
       reference sites and the rules versions) unless the builder's own count comes in under 1,200.

   2a and 2b merge before the release. 2a alone would let a long forced download be judged against a sibling as if it
   were full.

## Decisions taken in this plan

1. **The narrowest rules that get every film in the data right.** Moana is the one the data cannot settle, so it is
   left to the owner. A web-aware Claude call per film was tried as plan B and paused (next section).
2. **No owner taps added.** The owner's existing "Not needed" stays the only control.
3. **Decision 69 is narrowed** (rule 1): an OpenSubtitles file no longer outranks "not made in English".
4. **No joining of multi-part files.** There is no safe join point; it is named, not guessed.
5. **No Plex input** (`no-plex-baselines`).

## Need from the web: tried and paused (2026-11-26 to 2026-12-04)

A web-searching Claude call per film was tried as a check of the need. Nothing from it is built, and this plan does
not depend on it.

- **Known answers (62 films: 38 whose forced file had agreed with an OpenSubtitles reference, 24 without a forced file).** Opus with web search
  through the Batch API found 29 of the 38 and gave no false "yes", at about 18p a film. Sonnet and Haiku with fewer
  searches found 10 and 12. Sonnet researchers in a Claude Code session, at 5 searches a film, found 20 of the 26 they
  could search fully, again with no false "yes".
- **The owner's rule for deliberately unsubtitled dialogue (2026-12-04).** Where a film's cinema release left foreign
  lines unsubtitled (Die Hard's German), CineFilm still plays a forced file for them when one exists: "let's play the
  subtitles if we find them. Die Hard is better for having them."
- **The library (2026-12-04).** A read-only query sorted the 1,080 films: 13 whose served forced file has a current `AGREES` row in `forced_subtitle_check`, 19 not made in
  English, 608 English only with no forced file anywhere, 440 others. The first 35 of the 440 (TMDB lists another
  language, OpenSubtitles has no forced file) gave 15 "yes", 11 "unsure" and 9 "no". Every "yes" was foreign dialogue
  left unsubtitled, for which no forced file exists, so under the owner's rule none of them would play differently.
- **Paused (owner, 2026-12-04: "Yes, pause it").** With the owner's rule, the need mostly settles itself: a film
  plays a forced file when it has foreign dialogue and a genuine file exists. The open problems are whether a file is
  genuine (this plan) and whether it lines up (`subtitle-drift-check-plan.md` and the timing work after it). A
  per-film call may come back for films added later, or aimed only at films that play a forced file.
