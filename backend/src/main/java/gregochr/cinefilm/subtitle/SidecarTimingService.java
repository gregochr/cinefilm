package gregochr.cinefilm.subtitle;

import gregochr.cinefilm.credits.CreditsDetectionRepository;
import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.film.EditionRepository;
import gregochr.cinefilm.film.MediaFile;
import gregochr.cinefilm.film.MediaFileRepository;
import gregochr.cinefilm.film.Presence;
import gregochr.cinefilm.film.Film;
import gregochr.cinefilm.film.FullNeedChoice;
import gregochr.cinefilm.library.LibraryLock;
import gregochr.cinefilm.opensubtitles.OpenSubtitlesReference;
import gregochr.cinefilm.opensubtitles.OpenSubtitlesReferenceRepository;
import gregochr.cinefilm.opensubtitles.OpenSubtitlesReferenceRepository.ReferenceFacts;
import gregochr.cinefilm.opensubtitles.OpenSubtitlesResult;
import gregochr.cinefilm.subtitle.ForcedSized.Facts;
import gregochr.cinefilm.subtitle.SidecarPrecedence.Pick;
import gregochr.cinefilm.subtitle.SidecarPrecedence.Slot;
import gregochr.cinefilm.subtitle.SubtitleDtos.AlignmentDto;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * The database side of checking the timing of the forced subtitle files playback serves against the full English
 * subtitle track inside each film's own media file: which films are due, which files must be read, what to fit, and
 * saving a result. Kept apart from {@link SidecarTimingRefresher} (which runs ffprobe) so each can be tested alone.
 *
 * <p>Only a subtitle that playback could serve is checked: the owner's files as {@link SidecarPrecedence} picks them
 * and the edition's live downloads ({@link Downloads}). A result is saved only while the file
 * is still the one that was fitted (its {@link TimingKeys#identity}) and the reference is still the one it was fitted
 * to ({@link TimingKeys#referenceKey}); the save takes the {@link LibraryLock} (a scan and Admin's edits rewrite the
 * same rows) and sets the file's offset only when {@link #shouldApply} says so, judged on the row as it is then, not
 * as it was when the check began.
 */
@Service
public class SidecarTimingService {

    private static final Logger LOG = LoggerFactory.getLogger(SidecarTimingService.class);
    /** Why a sidecar has no file to fit to when the rate rule left every file out for want of a stated rate. */
    static final String NO_RATE_VERDICT = "The frame rates of the files are not known well enough to compare them";
    /** Why a sidecar has no file to fit to when the rate rule left a file out as a rate conflict. */
    static final String RATE_CONFLICT_VERDICT = "The files disagree about the frame rate (rate conflict)";

    /** A fitted offset closer than this to the current one is left alone. */
    static final int APPLY_THRESHOLD_MS = 100;

    private final SubtitleSidecarRepository sidecars;
    private final EditionRepository editions;
    private final MediaFileRepository files;
    private final EmbeddedCueStartsRepository cache;
    private final ForcedSubtitleAlignmentRepository alignments;
    private final OpenSubtitlesReferenceRepository references;
    private final CreditsDetectionRepository credits;
    private final LibraryLock lock;
    private final TransactionTemplate tx;
    private final FilmRates filmRates;
    private final ReadFailures failures;
    private final boolean enabled;

    /** A film file whose embedded track must be read (it has no read, or its file changed since). */
    public record ReferenceRead(Long mediaFileId, String path, String fingerprint) {
    }

    /**
     * A sidecar to fit. The cue starts are on the timeline of the span the sidecar covers: its own file for a file
     * timed for one part, the whole edition for one timed for a whole split edition.
     *
     * @param filmId the film
     * @param sidecarId the sidecar
     * @param identity the sidecar as read (see {@link TimingKeys#identity})
     * @param referenceKey what it is fitted to (see {@link TimingKeys#referenceKey})
     * @param servedStarts the sidecar's cue starts as stored, in milliseconds
     * @param referenceStarts the film's English track's cue starts (empty when there is no usable track)
     * @param noReference why there is no usable track, or null
     * @param osReferences the usable stored OpenSubtitles files to fit to when the film has no track of its own (the
     *     fit keeps the best, see {@link DownloadedFit#choose}); empty for a fit to the film's own track
     * @param referenceVersions the {@code cuesVersion} each of those files had when read, by OpenSubtitles file id: a
     *     save drops the fit when a file's cues have changed since ({@link ReferenceRetimeService})
     * @param facts the film's facts for the forced-sized test ({@link Facts#NONE} when not given)
     */
    public record FitJob(Long filmId, Long sidecarId, String identity, String referenceKey, List<Long> servedStarts,
                         List<Long> referenceStarts, String noReference,
                         List<DownloadedFit.Reference> osReferences, Map<Long, Integer> referenceVersions,
                         Facts facts) {

        /** A fit to stored OpenSubtitles files with no facts about the film. */
        public FitJob(Long filmId, Long sidecarId, String identity, String referenceKey, List<Long> servedStarts,
                      List<Long> referenceStarts, String noReference, List<DownloadedFit.Reference> osReferences,
                      Map<Long, Integer> referenceVersions) {
            this(filmId, sidecarId, identity, referenceKey, servedStarts, referenceStarts, noReference, osReferences,
                referenceVersions, Facts.NONE);
        }

        /** A fit to stored OpenSubtitles files whose cue versions are not guarded. */
        public FitJob(Long filmId, Long sidecarId, String identity, String referenceKey, List<Long> servedStarts,
                      List<Long> referenceStarts, String noReference, List<DownloadedFit.Reference> osReferences) {
            this(filmId, sidecarId, identity, referenceKey, servedStarts, referenceStarts, noReference, osReferences,
                Map.of());
        }

        /** A fit to the film's own track (or with none). */
        public FitJob(Long filmId, Long sidecarId, String identity, String referenceKey, List<Long> servedStarts,
                      List<Long> referenceStarts, String noReference) {
            this(filmId, sidecarId, identity, referenceKey, servedStarts, referenceStarts, noReference, List.of());
        }
    }

    /**
     * The usable stored OpenSubtitles files of an edition (their facts, never their cue text): the stored candidates
     * first, then any other stored file of 300 lines or more under the film's current IMDb id (a current full search
     * is not required). Also the IMDb id they were fetched for, and the row ids of such files that could be usable but
     * do not know where their last cue ends yet (stored before that was kept): the film is then due, so they are
     * filled in.
     */
    private record OsRefs(String imdbId, List<ReferenceFacts> usable, Set<Long> unfilled) {
    }

    /** What {@link #save} did. */
    public enum SaveOutcome {
        /** The result was stored; the offset was left as it was. */
        SAVED,
        /** The result was stored and the sidecar's offset was set to it. */
        APPLIED,
        /** The sidecar or the reference changed while it was fitted: nothing was stored, it is due again. */
        DROPPED,
        /** A scan or an Admin edit holds the library lock: nothing was stored, try again later. */
        BUSY
    }

    /** A sidecar playback serves, with its edition. */
    private record Served(Edition edition, SubtitleSidecar sidecar, List<Long> partIds) {
    }

    private enum State { SKIP, NEEDS_READ, NEEDS_FIT, CURRENT }

    /** Creates the service. */
    public SidecarTimingService(SubtitleSidecarRepository sidecars, EditionRepository editions,
                                MediaFileRepository files, EmbeddedCueStartsRepository cache,
                                ForcedSubtitleAlignmentRepository alignments,
                                OpenSubtitlesReferenceRepository references, CreditsDetectionRepository credits,
                                LibraryLock lock, PlatformTransactionManager transactions,
                                FilmRates filmRates, ReadFailures failures,
                                @Value("${cinefilm.subtitles.timing-check.enabled:true}") boolean enabled) {
        this.sidecars = sidecars;
        this.editions = editions;
        this.files = files;
        this.cache = cache;
        this.alignments = alignments;
        this.references = references;
        this.credits = credits;
        this.lock = lock;
        this.tx = new TransactionTemplate(transactions);
        this.filmRates = filmRates;
        this.failures = failures;
        this.enabled = enabled;
    }

    /**
     * The films with something to do: a served sidecar whose film file has no read of its embedded track as it is now,
     * or that has no current fit. Films with a served sidecar of the owner's that is not verified come first, then
     * films with a sidecar never checked, then by film id. A sidecar that cannot be checked (a part's length unknown,
     * a file missing or with no size or time) does not make its film due.
     *
     * @return film ids in the order to work on them
     */
    @Transactional(readOnly = true)
    public List<Long> dueFilmIds() {
        List<Served> served = served(new HashSet<>(sidecars.findFilmIdsWithPresentSubtitle(SubtitleKind.FORCED)));
        Map<Long, EmbeddedCueStarts> reads = reads(served);
        Map<Long, ForcedSubtitleAlignment> fits = fits(served);
        Map<Long, OsRefs> os = osRefs(served, reads);
        Map<Long, boolean[]> due = new LinkedHashMap<>();
        for (Served s : served) {
            ForcedSubtitleAlignment fit = fits.get(s.sidecar().getId());
            State state = state(s, reads, os, fit);
            OsRefs refs = os.get(s.edition().getId());
            if (state == State.CURRENT && refs != null && !refs.unfilled().isEmpty()) {
                due.computeIfAbsent(s.edition().getFilm().getId(), k -> new boolean[2]);
            }
            if (state == State.NEEDS_READ || state == State.NEEDS_FIT) {
                boolean[] flags = due.computeIfAbsent(s.edition().getFilm().getId(), k -> new boolean[2]);
                flags[0] |= !s.sidecar().isVerifiedFor(s.partIds());
                flags[1] |= fit == null;
            }
        }
        return due.entrySet().stream()
            .sorted(Comparator.<Map.Entry<Long, boolean[]>, Boolean>comparing(e -> !e.getValue()[0])
                .thenComparing(e -> !e.getValue()[1]).thenComparing(Map.Entry::getKey))
            .map(Map.Entry::getKey).toList();
    }

    /**
     * The film files of a film whose embedded track must be read before its sidecars can be fitted.
     *
     * @param filmId the film
     * @return the reads to do, each file once
     */
    @Transactional(readOnly = true)
    public List<ReferenceRead> readsFor(Long filmId) {
        List<Served> served = served(Set.of(filmId));
        Map<Long, EmbeddedCueStarts> reads = reads(served);
        Map<Long, ReferenceRead> needed = new LinkedHashMap<>();
        for (Served s : served) {
            if (state(s, reads, Map.of(), null) == State.NEEDS_READ) {
                for (MediaFile file : TimingKeys.referenceFiles(s.edition(), s.sidecar())) {
                    if (!isRead(file, reads)) {
                        needed.putIfAbsent(file.getId(),
                            new ReferenceRead(file.getId(), file.getPath(), TimingKeys.fingerprint(file)));
                    }
                }
            }
        }
        return List.copyOf(needed.values());
    }

    /**
     * Stores what was read from a film file, but only while the file is still the one that was read: it exists, is
     * present and has the same fingerprint (a rescan that found it changed makes the read stale and drops it). The
     * check and the write are one step under the {@link LibraryLock} (a scan rewrites the file rows), taken only for
     * this short write, never across the read.
     *
     * @param read the read that was asked for
     * @param reading what ffprobe found
     * @param now the time to stamp
     * @return {@code SAVED}; {@code DROPPED} when the file changed or went meanwhile; {@code BUSY} when a scan or an
     *     edit holds the lock (the read is lost and the file is read again later)
     */
    public SaveOutcome saveReference(ReferenceRead read, EmbeddedCueReader.Reading reading, Instant now) {
        if (!lock.tryAcquire(LibraryLock.SUBTITLE)) {
            return SaveOutcome.BUSY;
        }
        try {
            return tx.execute(status -> saveReferenceLocked(read, reading, now));
        } finally {
            lock.release();
        }
    }

    private SaveOutcome saveReferenceLocked(ReferenceRead read, EmbeddedCueReader.Reading reading, Instant now) {
        MediaFile file = files.findById(read.mediaFileId()).orElse(null);
        if (file == null || file.getPresence() != Presence.PRESENT
            || !read.fingerprint().equals(TimingKeys.fingerprint(file))) {
            return SaveOutcome.DROPPED;
        }
        EmbeddedCueStarts row = cache.findById(file.getId()).orElseGet(EmbeddedCueStarts::new);
        row.setMediaFileId(file.getId());
        row.setFingerprint(read.fingerprint());
        row.setStatus(reading.status());
        row.setStreamIndex(reading.streamIndex());
        row.setCodec(reading.codec());
        row.setSubtitleStreamCount(reading.subtitleStreamCount());
        row.setStartsMs(reading.startsMs());
        row.setReason(reading.reason());
        row.setReadAt(now);
        cache.save(row);
        return SaveOutcome.SAVED;
    }

    /**
     * What the check says about one download, for the retime job: whether the check will fit it, and whether it has on
     * the film file as it is now. Built from the check's own rules: the sidecars it serves and fits (the downloads that
     * count for an edition: present, with cues, made for it, of the film's current IMDb id),
     * {@link TimingKeys#fittable}, the switch, and whether its read and its fit are current for the file's present
     * fingerprint.
     * {@link OffFitsState.Kind#NEVER} when the check is off, does not serve the download, the film file's read failed
     * as it is now, repeatedly (a file that cannot be found does not count), or it is a whole-edition sidecar whose
     * edition timeline is unknown (a part with no length is not probed again);
     * {@link OffFitsState.Kind#PENDING} when a file is not present or has no fingerprint yet, or a read or a fit is
     * missing, outdated or stale; {@link OffFitsState.Kind#READY} with what the read found when both are current.
     *
     * @param filmId the film
     * @param sidecarId the download
     * @return the state
     */
    public OffFitsState offFitsState(Long filmId, Long sidecarId) {
        if (!enabled) {
            return OffFitsState.NEVER;
        }
        List<Served> served = served(Set.of(filmId)).stream().filter(s -> s.sidecar().getId().equals(sidecarId))
            .toList();
        if (served.isEmpty()) {
            return notServed(filmId, sidecarId);
        }
        Served s = served.get(0);
        Map<Long, EmbeddedCueStarts> reads = reads(served);
        State state = state(s, reads, osRefs(served, reads), fits(served).get(sidecarId));
        if (state == State.SKIP) {
            // A file not present (a share unmounted during a scan) or with no fingerprint yet clears on its own: the
            // rates must not decide meanwhile. A timeline that stays unknown (a part with no length, which is not
            // probed again) never will: the check will never fit it, so the rates decide.
            List<MediaFile> files = TimingKeys.referenceFiles(s.edition(), s.sidecar());
            boolean clears = files.isEmpty() || files.stream().anyMatch(f -> TimingKeys.fingerprint(f) == null);
            return clears ? OffFitsState.PENDING : OffFitsState.NEVER;
        }
        if (state == State.NEEDS_READ) {
            boolean failed = TimingKeys.referenceFiles(s.edition(), s.sidecar()).stream()
                .anyMatch(f -> !isRead(f, reads) && failures.failedFor(f.getId(), TimingKeys.fingerprint(f)));
            return failed ? OffFitsState.NEVER : OffFitsState.PENDING;
        }
        TimingKeys.EmbeddedReference reference = TimingKeys.embeddedReference(s.edition(), s.sidecar(), reads);
        if (state == State.NEEDS_FIT && reference.noReference() == null) {
            return OffFitsState.PENDING;
        }
        // Every read is current. A film with no English track has nothing to fit the original cues to: the fit that
        // is still to come (to OpenSubtitles files, whose key changes whenever one is stored) cannot change that.
        return OffFitsState.ready(reference.starts(), reference.noReference());
    }

    /**
     * A download the check does not serve is never fitted, except while the owner has marked the film's forced
     * subtitles NOT_NEEDED: that may be undone, and the rates must not decide for good meanwhile.
     */
    private OffFitsState notServed(Long filmId, Long sidecarId) {
        SubtitleSidecar row = sidecars.findById(sidecarId).orElse(null);
        if (row == null || !row.isDownload() || row.getKind() != SubtitleKind.FORCED) {
            return OffFitsState.NEVER;
        }
        boolean notNeeded = editions.findWithFilesByFilmIdIn(Set.of(filmId)).stream()
            .filter(e -> e.getId().equals(Downloads.madeForEditionId(row)))
            .anyMatch(e -> Downloads.isNotNeeded(e, SubtitleKind.FORCED));
        return notNeeded ? OffFitsState.PENDING : OffFitsState.NEVER;
    }

    /**
     * The sidecars of a film to fit now: served, with a read of every film file they are fitted to as it is now, and
     * without a current fit.
     *
     * @param filmId the film
     * @return the jobs
     */
    @Transactional(readOnly = true)
    public List<FitJob> fitJobs(Long filmId) {
        List<Edition> filmEditions = editions.findWithFilesByFilmIdIn(Set.of(filmId));
        List<Served> served = servedOf(filmEditions);
        Facts facts = factsOf(filmEditions);
        Map<Long, EmbeddedCueStarts> reads = reads(served);
        Map<Long, ForcedSubtitleAlignment> fits = fits(served);
        Map<Long, OsRefs> os = osRefs(served, reads);
        List<FitJob> jobs = new ArrayList<>();
        for (Served s : served) {
            if (state(s, reads, os, fits.get(s.sidecar().getId())) == State.NEEDS_FIT) {
                FitJob job = job(filmId, s, reads, os, facts);
                if (job != null) {
                    jobs.add(job);
                }
            }
        }
        return jobs;
    }

    /**
     * The files to fit a sidecar to, by the rate rule ({@link RateComparison}). A file with no verdict is left out
     * (and noted at INFO); one the rule compares through the sidecar's original cues carries those cue starts to
     * be fitted instead of the sidecar's stored ones. The same texts and starts as before while nothing is retimed.
     */
    private DownloadedFits downloadedFits(Served s, List<ReferenceFacts> downloaded,
                                           Map<Long, OpenSubtitlesReference> texts, Facts facts) {
        SubtitleSidecar sidecar = s.sidecar();
        RateComparison.Side served = RateComparison.Side.of(sidecar);
        List<DownloadedFit.Reference> fitTo = new ArrayList<>();
        boolean conflict = false;
        boolean[] filmRateUnknown = {false};
        for (ReferenceFacts f : downloaded) {
            OpenSubtitlesReference reference = texts.get(f.osFileId());
            RateComparison.Side referenceSide = RateComparison.Side.of(reference);
            if (!served.retimed() && !referenceSide.retimed()) {
                fitTo.add(new DownloadedFit.Reference(f.osFileId(), f.release(), f.cueCount(),
                    starts(SrtParser.cues(reference.getCuesText())), null));
                continue;
            }
            // Judged as the fit is saved (DownloadedFit's 1 s allowance), so a failure here is a failure there.
            DownloadedFit.Reference judging = new DownloadedFit.Reference(f.osFileId(), f.release(), f.cueCount(),
                List.of());
            RateComparison.Judged<TimingFit.Result> judged = RateComparison.judge(served, referenceSide,
                () -> {
                    Double rate = filmRate(s);
                    filmRateUnknown[0] |= rate == null;
                    return rate;
                }, SrtParser.cues(sidecar.getCuesText()), RateComparison.originalOf(served),
                SrtParser.cues(reference.getCuesText()), RateComparison.originalOf(referenceSide),
                (x, y) -> DownloadedFit.judge(TimingFit.fit(starts(x), starts(y)), judging, facts),
                r -> TimingFit.Verdict.CHECK.equals(r.verdict()), r -> TimingFit.Verdict.ALIGNED.equals(r.verdict()));
            if (!judged.hasVerdict()) {
                LOG.info("Timing of subtitle {} against OpenSubtitles file {}: no verdict, {} (reference {})",
                    sidecar.getId(), f.osFileId(), judged.reason(), reference.getId());
                conflict |= judged.reason() == RateComparison.Reason.RATE_CONFLICT;
                continue;
            }
            fitTo.add(new DownloadedFit.Reference(f.osFileId(), f.release(), f.cueCount(), starts(judged.second()),
                starts(judged.first())));
        }
        return new DownloadedFits(fitTo, conflict, served.onFilm() && filmRateUnknown[0]);
    }

    /**
     * The files a sidecar is fitted to.
     *
     * @param references the files with a verdict, in order
     * @param conflict true when a file was left out as a rate conflict
     * @param waitsForFilmRate true when the sidecar takes the film's rate and it was not known: indexing may settle it
     */
    private record DownloadedFits(List<DownloadedFit.Reference> references, boolean conflict,
                                  boolean waitsForFilmRate) {
    }

    private static Map<Long, Integer> versions(Map<Long, OpenSubtitlesReference> texts) {
        Map<Long, Integer> versions = new HashMap<>();
        texts.forEach((osFileId, reference) -> versions.put(osFileId, reference.getCuesVersion()));
        return versions;
    }

    private static List<Long> starts(List<SubtitleCue> cues) {
        return cues.stream().map(SubtitleCue::startMs).toList();
    }

    /** The film's rate for a sidecar: the whole edition's, or the one film file it is timed for. */
    private Double filmRate(Served s) {
        SubtitleSidecar sidecar = s.sidecar();
        return sidecar.isWholeEdition() ? filmRates.forEdition(s.edition().getId())
            : filmRates.forFile(sidecar.getMediaFileId());
    }

    /** The film's facts for the forced-sized test: its stored languages and its longest of the editions given. */
    private static Facts factsOf(List<Edition> filmEditions) {
        if (filmEditions.isEmpty()) {
            return Facts.NONE;
        }
        Film film = filmEditions.get(0).getFilm();
        return Facts.of(film.getOriginalLanguage(), film.getSpokenLanguages(), filmEditions);
    }

    /**
     * The fit to make for a sidecar, or null when there is nothing to save yet: every file was left out for want of the
     * film's rate, which the sidecar takes as its own (an owner's file, or a download that fits as it is). Nothing is
     * saved then, so it stays due and is fitted once the film's rate is indexed (neither its key nor its identity holds
     * the rate, so a saved "no file" would be current for good). When the files are the cause (one states no rate)
     * indexing changes nothing, so the "no file" is saved, with the reason; so is a rate conflict.
     */
    private FitJob job(Long filmId, Served s, Map<Long, EmbeddedCueStarts> reads, Map<Long, OsRefs> os,
                       Facts facts) {
        SubtitleSidecar sidecar = s.sidecar();
        List<Long> starts = SrtParser.cues(sidecar.getCuesText()).stream().map(SubtitleCue::startMs).toList();
        List<ReferenceFacts> downloaded = downloadedFor(s, os);
        if (!downloaded.isEmpty()) {
            // The film has no English track of its own: fit to the stored OpenSubtitles files instead. Only here is
            // their cue text read.
            Map<Long, OpenSubtitlesReference> texts = new HashMap<>();
            references.findAllById(downloaded.stream().map(ReferenceFacts::id).toList())
                .forEach(r -> texts.put(r.getOsFileId(), r));
            DownloadedFits fits = downloadedFits(s, downloaded, texts, facts);
            List<DownloadedFit.Reference> fitTo = fits.references();
            if (fitTo.isEmpty()) {
                String reason = RATE_CONFLICT_VERDICT;
                if (!fits.conflict()) {
                    if (fits.waitsForFilmRate()) {
                        return null;
                    }
                    reason = NO_RATE_VERDICT;
                }
                // Every file was left out by the rate rule: saved with no file and the reason.
                return new FitJob(filmId, sidecar.getId(), TimingKeys.identity(sidecar), referenceKey(s, reads, os),
                    List.copyOf(starts), List.of(), reason);
            }
            return new FitJob(filmId, sidecar.getId(), TimingKeys.identity(sidecar), referenceKey(s, reads, os),
                List.copyOf(starts), List.of(), null, fitTo, versions(texts), facts);
        }
        TimingKeys.EmbeddedReference embedded = TimingKeys.embeddedReference(s.edition(), sidecar, reads);
        return new FitJob(filmId, sidecar.getId(), TimingKeys.identity(sidecar),
            referenceKey(s, reads, os), List.copyOf(starts), embedded.starts(), embedded.noReference());
    }

    /**
     * Fills in where the last cue ends for a film's stored OpenSubtitles files that were stored before that was kept,
     * so they can count as references. Only the files that are references of an edition the timing check fits to
     * OpenSubtitles files (the stored candidates and any other stored file of 300 lines or more under the film's
     * current IMDb id; no current full search is needed) are filled in (the same selection as {@link #osRefs}, so a
     * film the owner marked {@code NONE_EXIST} is left alone), and only those that do not have it: each file's cues
     * are parsed once and the maximum cue end saved, as {@link ReferenceFetcher} does for a new one. This is the only
     * place old cue text is parsed; it is called by the background check, never on the playback path. Takes the
     * library lock for the write, as the other saves do.
     *
     * @param filmId the film
     * @return {@code SAVED} (nothing to fill in is also {@code SAVED}, without taking the lock) or {@code BUSY} when
     *     a scan or an edit holds the lock and there is something to fill in, in which case nothing is stored
     */
    public SaveOutcome backfillLastCueEnds(Long filmId) {
        // A read-only look first: most films have nothing to fill in, and must not take the lock or make a run wait.
        if (Boolean.TRUE.equals(tx.execute(status -> unfilled(filmId).isEmpty()))) {
            return SaveOutcome.SAVED;
        }
        if (!lock.tryAcquire(LibraryLock.SUBTITLE)) {
            return SaveOutcome.BUSY;
        }
        try {
            tx.executeWithoutResult(status -> {
                // Looked at again under the lock: a scan or an edit may have changed what is there.
                Set<Long> unfilled = unfilled(filmId);
                if (unfilled.isEmpty()) {
                    return;
                }
                for (OpenSubtitlesReference r : references.findAllById(unfilled)) {
                    r.setLastCueEndMs(SrtParser.cues(r.getCuesText()).stream().mapToLong(SubtitleCue::endMs).max()
                        .orElse(0));
                    references.save(r);
                }
            });
            return SaveOutcome.SAVED;
        } finally {
            lock.release();
        }
    }

    /** The row ids of a film's stored files that could be references but do not know their last cue end yet. */
    private Set<Long> unfilled(Long filmId) {
        List<Served> served = served(Set.of(filmId));
        Set<Long> unfilled = new HashSet<>();
        osRefs(served, reads(served)).values().forEach(refs -> unfilled.addAll(refs.unfilled()));
        return unfilled;
    }

    /**
     * Saves a fit as the sidecar's one current row, and sets the sidecar's offset to it when {@link #shouldApply} says
     * so. Takes the library lock for the write (a scan or an Admin edit rewrites the same rows) and revalidates inside
     * it: the sidecar must still be served, still the file that was fitted and still fitted to the same reference.
     * Anything else is dropped and the sidecar is due again.
     *
     * @param job what was fitted
     * @param result the fit
     * @param now the time to stamp
     * @return what was done
     */
    public SaveOutcome save(FitJob job, TimingFit.Result result, Instant now) {
        return save(job, result, null, now);
    }

    /**
     * Saves a fit as {@link #save(FitJob, TimingFit.Result, Instant)} does, for a fit against a stored OpenSubtitles
     * file: the row records the file, and the offset is never set.
     *
     * @param job what was fitted
     * @param result the fit
     * @param osFileId the OpenSubtitles file fitted to, or null for a fit to the film's own track
     * @param now the time to stamp
     * @return what was done
     */
    public SaveOutcome save(FitJob job, TimingFit.Result result, Long osFileId, Instant now) {
        if (!lock.tryAcquire(LibraryLock.SUBTITLE)) {
            return SaveOutcome.BUSY;
        }
        try {
            return tx.execute(status -> saveLocked(job, result, osFileId, now));
        } finally {
            lock.release();
        }
    }

    private SaveOutcome saveLocked(FitJob job, TimingFit.Result result, Long osFileId, Instant now) {
        Served current = served(Set.of(job.filmId())).stream()
            .filter(s -> s.sidecar().getId().equals(job.sidecarId())).findFirst().orElse(null);
        if (current == null) {
            return SaveOutcome.DROPPED;
        }
        SubtitleSidecar sidecar = current.sidecar();
        Map<Long, EmbeddedCueStarts> currentReads = reads(List.of(current));
        Map<Long, OsRefs> currentRefs = osRefs(List.of(current), currentReads);
        String key = referenceKey(current, currentReads, currentRefs);
        if (!TimingKeys.identity(sidecar).equals(job.identity()) || key == null || !key.equals(job.referenceKey())) {
            return SaveOutcome.DROPPED;
        }
        // The source must match the job: a fit to an OpenSubtitles file names one of the files the job fitted to, and a
        // fit to the film's own track comes from a job that fitted to none.
        if (osFileId == null ? !job.osReferences().isEmpty()
            : job.osReferences().stream().noneMatch(r -> r.osFileId() == osFileId)) {
            return SaveOutcome.DROPPED;
        }
        if (cuesChanged(job, currentRefs.get(current.edition().getId()))) {
            // A file the job read (the chosen one or another that was judged beside it) was rewritten, restored or
            // fetched again while it was fitted: this fit rests on cues that are gone.
            return SaveOutcome.DROPPED;
        }
        ReferenceSource source = osFileId == null ? ReferenceSource.EMBEDDED : ReferenceSource.OPENSUBTITLES;
        boolean applies = shouldApply(result, sidecar, current.partIds(), source);
        int old = sidecar.getOffsetMs();
        if (applies) {
            sidecar.setOffsetMs(result.fittedOffsetMs());
            sidecar.setOffsetSource(SubtitleSidecar.OffsetSource.AUTO);
            // A new version of the file: a player that holds the cues asks for them again.
            sidecar.setUpdatedAt(now);
            sidecars.save(sidecar);
            LOG.info("Timing of subtitle {} of film {} set automatically: offset {} ms to {} ms "
                    + "({}% of {} lines line up)", sidecar.getId(), job.filmId(), old, result.fittedOffsetMs(),
                Math.round(result.matchedShare() * 100), result.servedCount());
        }
        ForcedSubtitleAlignment row = alignments.findBySidecarId(sidecar.getId())
            .orElseGet(ForcedSubtitleAlignment::new);
        row.setSidecarId(sidecar.getId());
        row.setSidecarIdentity(job.identity());
        row.setReferenceKey(job.referenceKey());
        row.setReferenceSource(source);
        row.setReferenceOsFileId(osFileId);
        row.setVerdict(result.verdict());
        row.setFittedOffsetMs(result.fittedOffsetMs());
        row.setMatchedShare(result.matchedShare());
        row.setMatchedCount(result.matchedCount());
        row.setServedCount(result.servedCount());
        row.setMedianResidualMs(result.medianResidualMs());
        String reasons = String.join("\n", result.reasons());
        row.setReasons(reasons.length() <= 1000 ? reasons : reasons.substring(0, 1000));
        row.setApplied(source == ReferenceSource.EMBEDDED && result.verdict() == TimingFit.Verdict.ALIGNED
            && sidecar.getOffsetSource() == SubtitleSidecar.OffsetSource.AUTO
            && sidecar.getOffsetMs() == result.fittedOffsetMs());
        row.setCheckedAt(now);
        row.setStaleSince(null);
        alignments.save(row);
        return applies ? SaveOutcome.APPLIED : SaveOutcome.SAVED;
    }

    /**
     * True when any file the job read now has another version of its cues than the one read (a job that recorded none
     * is unguarded).
     */
    private static boolean cuesChanged(FitJob job, OsRefs now) {
        return job.referenceVersions().entrySet().stream().anyMatch(read -> now.usable().stream()
            .noneMatch(f -> f.osFileId() == read.getKey() && f.cuesVersion() == read.getValue()));
    }

    /**
     * Whether a fit sets the sidecar's offset: it is {@code ALIGNED}, it differs from the current offset by at least
     * {@value #APPLY_THRESHOLD_MS} ms, the owner has not verified the file (as the edition's parts are now), and the
     * offset was not set by the owner (a reset to 0 included). Pure.
     *
     * @param result the fit
     * @param sidecar the sidecar as it is now
     * @param partIds the ids of its edition's part files in play order
     * @return true when the offset should be set to the fitted one
     */
    static boolean shouldApply(TimingFit.Result result, SubtitleSidecar sidecar, List<Long> partIds) {
        return shouldApply(result, sidecar, partIds, ReferenceSource.EMBEDDED);
    }

    /**
     * As {@link #shouldApply(TimingFit.Result, SubtitleSidecar, List)}, but a fit against an OpenSubtitles file never
     * sets an offset: two files agreeing says nothing about this copy of the film.
     *
     * @param result the fit
     * @param sidecar the sidecar as it is now
     * @param partIds the ids of its edition's part files in play order
     * @param source what the fit is against
     * @return true when the offset should be set to the fitted one
     */
    static boolean shouldApply(TimingFit.Result result, SubtitleSidecar sidecar, List<Long> partIds,
                               ReferenceSource source) {
        return source == ReferenceSource.EMBEDDED && result.verdict() == TimingFit.Verdict.ALIGNED
            && Math.abs(result.fittedOffsetMs() - sidecar.getOffsetMs()) >= APPLY_THRESHOLD_MS
            && sidecar.getOffsetSource() != SubtitleSidecar.OffsetSource.OWNER
            && !sidecar.isVerifiedFor(partIds);
    }

    /**
     * The current fit of each of some served sidecars, for Admin: only a row whose file and reference still match.
     *
     * @param editionBySidecarId each sidecar's edition (its files loaded)
     * @param servedSidecars the sidecars playback serves
     * @return the fit by sidecar id
     */
    @Transactional(readOnly = true)
    public Map<Long, AlignmentDto> current(Map<Long, Edition> editionBySidecarId,
                                           Collection<SubtitleSidecar> servedSidecars) {
        if (servedSidecars.isEmpty()) {
            return Map.of();
        }
        Map<Long, ForcedSubtitleAlignment> rows = alignments
            .findBySidecarIdIn(servedSidecars.stream().map(SubtitleSidecar::getId).toList()).stream()
            .collect(Collectors.toMap(ForcedSubtitleAlignment::getSidecarId, r -> r));
        List<Served> served = servedSidecars.stream()
            .map(s -> new Served(editionBySidecarId.get(s.getId()), s, null)).toList();
        Map<Long, EmbeddedCueStarts> reads = reads(served);
        Map<Long, OsRefs> os = osRefs(served, reads);
        Map<Long, AlignmentDto> current = new HashMap<>();
        for (Served s : served) {
            ForcedSubtitleAlignment row = rows.get(s.sidecar().getId());
            if (row != null && row.isCurrent(TimingKeys.identity(s.sidecar()), referenceKey(s, reads, os))) {
                boolean embedded = row.getReferenceSource() == ReferenceSource.EMBEDDED;
                current.put(s.sidecar().getId(), new AlignmentDto(row.getVerdict().name(), row.reasonList(),
                    row.getFittedOffsetMs(), row.getMatchedShare(), row.getMatchedCount(), row.getServedCount(),
                    embedded && row.getVerdict() == TimingFit.Verdict.ALIGNED
                        && s.sidecar().getOffsetSource() == SubtitleSidecar.OffsetSource.AUTO
                        && s.sidecar().getOffsetMs() == row.getFittedOffsetMs(), row.getCheckedAt(),
                    row.getReferenceSource().name(), embedded ? null : release(s, os, row.getReferenceOsFileId())));
            }
        }
        return current;
    }

    /** What state a served sidecar's check is in. */
    private State state(Served s, Map<Long, EmbeddedCueStarts> reads, Map<Long, OsRefs> os,
                         ForcedSubtitleAlignment fit) {
        List<MediaFile> refFiles = TimingKeys.referenceFiles(s.edition(), s.sidecar());
        if (!TimingKeys.fittable(s.edition(), s.sidecar())) {
            return State.SKIP;
        }
        if (!refFiles.stream().allMatch(f -> isRead(f, reads))) {
            return State.NEEDS_READ;
        }
        String key = referenceKey(s, reads, os);
        // A row made outdated by changed cues is due again, whatever it says; until then it still decides.
        return fit != null && fit.getStaleSince() == null && fit.isCurrent(TimingKeys.identity(s.sidecar()), key)
            ? State.CURRENT : State.NEEDS_FIT;
    }

    /**
     * What a sidecar's fit is made of: the film files' embedded reads (see {@link TimingKeys#referenceKey}) and, when
     * the film has no English track of its own, the usable stored OpenSubtitles files it is fitted to, as
     * {@code |os<DownloadedFit.RULES_VERSION>:<imdbId>:<their file ids, sorted>}. A new stored file, a new IMDb id, a
     * re-rip or a change of {@link DownloadedFit#RULES_VERSION} makes the row stale.
     */
    private static String referenceKey(Served s, Map<Long, EmbeddedCueStarts> reads, Map<Long, OsRefs> os) {
        String key = TimingKeys.referenceKey(s.edition(), s.sidecar(), reads);
        List<ReferenceFacts> downloaded = key == null ? List.of() : downloadedFor(s, os);
        if (downloaded.isEmpty()) {
            return key;
        }
        String imdbId = os.get(s.edition().getId()).imdbId();
        // A retimed sidecar is compared by the rates, so each file also says whether it states one: "r" when it
        // does, "u" when it does not. A file that gains a rate turns "u" into "r" and makes the fit due again, and
        // a fit saved before the rate rule (which has neither mark) is due too, to be judged by the rule. Any other
        // sidecar's key is as it was.
        boolean ratesMatter = s.sidecar().getRetimedBy() != null;
        return key + "|os" + DownloadedFit.RULES_VERSION + ":" + imdbId + ":" + downloaded.stream()
            .sorted(Comparator.comparingLong(ReferenceFacts::osFileId))
            .map(r -> r.osFileId() + (ratesMatter ? r.timedFps() != null ? "r" : "u" : ""))
            .collect(Collectors.joining(","));
    }

    /**
     * The usable stored OpenSubtitles files for a sidecar: never its own file (it cannot vouch for itself). On a split
     * edition (several original parts) only a sidecar timed for the whole edition gets any: its cue times and the
     * stored whole-film file are on the same timeline, so neither is shifted. A per-part sidecar gets none and keeps
     * its fit to its part's embedded read.
     */
    private static List<ReferenceFacts> downloadedFor(Served s, Map<Long, OsRefs> os) {
        OsRefs refs = os.get(s.edition().getId());
        if (refs == null || s.edition().originalParts().size() > 1 && !s.sidecar().isWholeEdition()) {
            return List.of();
        }
        return refs.usable().stream()
            .filter(r -> !Objects.equals(r.osFileId(), s.sidecar().getOpenSubtitlesFileId())).toList();
    }

    private static String release(Served s, Map<Long, OsRefs> os, Long osFileId) {
        return downloadedFor(s, os).stream().filter(r -> Objects.equals(r.osFileId(), osFileId)).findFirst()
            .map(ReferenceFacts::release).orElse(null);
    }

    /**
     * For each served edition the timing check fits to OpenSubtitles files (one or more original parts, every part's
     * embedded read current and finding no English track, as {@link TimingReferenceService} requires, so a split
     * edition with a track in one part stays out; of a film the owner has not marked {@code NONE_EXIST}). A split
     * edition comes in only through a sidecar timed for the whole edition: per-part sidecars do not bring it
     * in. The result is the usable stored files: the candidates' first, then any other stored full file of the film
     * under its current IMDb id (a film with no current full search has no candidates). The same selection as
     * {@link TimingReferenceService}, through {@link TimingReferenceRule} and
     * {@link CreditsStarts}. This runs on the playback path ({@link #current}), so it reads facts only (no cue text,
     * nothing parsed) and the credits of all those editions in one query; a reference with no kept last-cue end is not
     * usable until {@link #backfillLastCueEnds} fills it in.
     */
    private Map<Long, OsRefs> osRefs(List<Served> served, Map<Long, EmbeddedCueStarts> reads) {
        Map<Long, Edition> wanted = new LinkedHashMap<>();
        for (Served s : served) {
            Edition e = s.edition();
            Film film = e.getFilm();
            List<MediaFile> parts = e.originalParts();
            if (!parts.isEmpty() && (parts.size() == 1 || s.sidecar().isWholeEdition())
                && e.getRuntimeMs() > 0 && film.getImdbId() != null
                && parts.stream().allMatch(p -> isRead(p, reads)
                    && reads.get(p.getId()).getStatus() == EmbeddedCueStarts.Status.NO_REFERENCE)) {
                wanted.putIfAbsent(e.getId(), e);
            }
        }
        if (wanted.isEmpty()) {
            return Map.of();
        }
        Map<Long, List<ReferenceFacts>> storedByFilm = new HashMap<>();
        Set<Long> filmIds = wanted.values().stream().map(e -> e.getFilm().getId()).collect(Collectors.toSet());
        for (ReferenceFacts r : references.findFactsByFilmIdIn(filmIds)) {
            storedByFilm.computeIfAbsent(r.filmId(), k -> new ArrayList<>()).add(r);
        }
        Map<Long, Long> creditsStarts = CreditsStarts.ofAll(wanted.values(), credits);
        Map<Long, OsRefs> found = new HashMap<>();
        for (Edition e : wanted.values()) {
            Film film = e.getFilm();
            // After the bulk reads so a strict-stub test can supply usable files and still prove the exclusion; costs
            // at most two batched reads, only for films searched before the owner chose NONE_EXIST.
            if (film.getFullNeedOwner() == FullNeedChoice.NONE_EXIST) {
                continue;
            }
            Map<Long, ReferenceFacts> stored = new HashMap<>();
            storedByFilm.getOrDefault(film.getId(), List.of()).stream()
                .filter(r -> film.getImdbId().equals(r.imdbId())).forEach(r -> stored.put(r.osFileId(), r));
            // Candidates only from a search of the current IMDb id; with none, stored full files are all there is.
            boolean searched = film.getOsFullCandidates() != null
                && film.getImdbId().equals(film.getOsFullSearchedImdbId());
            List<OpenSubtitlesResult> candidates = searched
                ? TimingReferenceRule.candidates(film.getOsFullCandidates(), e.getName()) : List.of();
            // The longest of ALL the film's editions, not of those served: a file is judged the same for every edition.
            Facts facts = Facts.of(film.getOriginalLanguage(), film.getSpokenLanguages(), film.getEditions());
            List<ReferenceFacts> usable = TimingReferenceRule.usableReferences(candidates, stored, e.getRuntimeMs(),
                creditsStarts.get(e.getId()), facts);
            Set<Long> unfilled = TimingReferenceRule.references(candidates, stored, ReferenceFacts::cueCount, facts)
                .stream().filter(r -> r.lastCueEndMs() == null && TimingReferenceRule.isFull(r.cueCount(), facts))
                .map(ReferenceFacts::id).collect(Collectors.toSet());
            if (!usable.isEmpty() || !unfilled.isEmpty()) {
                found.put(e.getId(), new OsRefs(film.getImdbId(), usable, unfilled));
            }
        }
        return found;
    }

    private static boolean isRead(MediaFile file, Map<Long, EmbeddedCueStarts> reads) {
        EmbeddedCueStarts read = reads.get(file.getId());
        return read != null && read.getFingerprint().equals(TimingKeys.fingerprint(file));
    }

    /** The sidecars playback serves for the editions of some films (the same pick as playback). */
    private List<Served> served(Collection<Long> filmIds) {
        if (filmIds.isEmpty()) {
            return List.of();
        }
        return servedOf(editions.findWithFilesByFilmIdIn(filmIds));
    }

    /** The sidecars playback serves for these editions (already loaded with their files). */
    private List<Served> servedOf(List<Edition> found) {
        List<Long> allIds = found.stream().flatMap(e -> partIds(e).stream()).toList();
        if (allIds.isEmpty()) {
            return List.of();
        }
        List<SubtitleSidecar> candidates = sidecars.findByMediaFileIdInAndKind(allIds, SubtitleKind.FORCED);
        List<Served> served = new ArrayList<>();
        for (Edition edition : found) {
            List<Long> partIds = partIds(edition);
            Pick pick = SidecarPrecedence.pick(partIds, candidates, SubtitleKind.FORCED);
            for (Slot slot : pick.slots()) {
                served.add(new Served(edition, slot.sidecar(), partIds));
            }
            // A download is fitted whether or not it plays now: its proof is what lets it win (the owner's file may
            // be the one playing until then), and the fit is read from the film's own track, which costs nothing more.
            for (SubtitleSidecar download : Downloads.of(edition, partIds, candidates, SubtitleKind.FORCED)) {
                served.add(new Served(edition, download, partIds));
            }
        }
        return served;
    }

    private Map<Long, EmbeddedCueStarts> reads(List<Served> served) {
        Set<Long> fileIds = served.stream()
            .flatMap(s -> TimingKeys.referenceFiles(s.edition(), s.sidecar()).stream()).map(MediaFile::getId)
            .collect(Collectors.toSet());
        Map<Long, EmbeddedCueStarts> reads = new HashMap<>();
        cache.findAllById(fileIds).forEach(r -> reads.put(r.getMediaFileId(), r));
        return reads;
    }

    private Map<Long, ForcedSubtitleAlignment> fits(List<Served> served) {
        Map<Long, ForcedSubtitleAlignment> fits = new HashMap<>();
        if (served.isEmpty()) {
            return fits;
        }
        alignments.findBySidecarIdIn(served.stream().map(s -> s.sidecar().getId()).toList())
            .forEach(a -> fits.put(a.getSidecarId(), a));
        return fits;
    }

    private static List<Long> partIds(Edition edition) {
        return edition.originalParts().stream().map(MediaFile::getId).toList();
    }
}
