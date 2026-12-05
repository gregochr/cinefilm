package gregochr.cinefilm.subtitle;

import gregochr.cinefilm.credits.CreditsDetectionRepository;
import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.film.EditionRepository;
import gregochr.cinefilm.film.Film;
import gregochr.cinefilm.film.FilmRepository;
import gregochr.cinefilm.film.FilmRepository.OsFullRef;
import gregochr.cinefilm.film.FullNeedChoice;
import gregochr.cinefilm.film.MediaFile;
import gregochr.cinefilm.film.Presence;
import gregochr.cinefilm.opensubtitles.OpenSubtitlesReference;
import gregochr.cinefilm.opensubtitles.OpenSubtitlesReferenceRepository;
import gregochr.cinefilm.opensubtitles.OpenSubtitlesReferenceRepository.ReferenceFacts;
import gregochr.cinefilm.opensubtitles.OpenSubtitlesResult;
import gregochr.cinefilm.subtitle.ForcedChoice.Source;
import gregochr.cinefilm.subtitle.ForcedResolver.DownloadState;
import gregochr.cinefilm.subtitle.ForcedResolver.Resolution;
import gregochr.cinefilm.subtitle.ForcedSized.Facts;
import gregochr.cinefilm.subtitle.SidecarPrecedence.Slot;
import gregochr.cinefilm.subtitle.TimingReferenceRule.FileFacts;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The database side of phase 3c-1: which editions get a full English timing reference
 * ({@link TimingReferenceRule#qualifies}) and what the fetch and the measurement need to know about each. Read only.
 * It does nothing while the timing check is off ({@code cinefilm.subtitles.timing-check.enabled=false}): the editions'
 * embedded tracks are not read then, so none can qualify.
 */
@Service
public class TimingReferenceService {

    private final SubtitleSidecarRepository sidecars;
    private final EditionRepository editions;
    private final EmbeddedCueStartsRepository reads;
    private final ForcedResolver resolver;
    private final FilmRepository films;
    private final OpenSubtitlesReferenceRepository references;
    private final CreditsDetectionRepository credits;
    private final boolean enabled;

    /** Creates the service. */
    public TimingReferenceService(SubtitleSidecarRepository sidecars, EditionRepository editions,
                                  EmbeddedCueStartsRepository reads, ForcedResolver resolver, FilmRepository films,
                                  OpenSubtitlesReferenceRepository references, CreditsDetectionRepository credits,
                                  @Value("${cinefilm.subtitles.timing-check.enabled:true}") boolean enabled) {
        this.sidecars = sidecars;
        this.editions = editions;
        this.reads = reads;
        this.resolver = resolver;
        this.films = films;
        this.references = references;
        this.credits = credits;
        this.enabled = enabled;
    }

    /** Where a forced file came from: the owner's file, a download, or a download the owner picked. */
    enum Origin { OWNER, DOWNLOAD, CHOSEN }

    /**
     * A forced file to measure.
     *
     * @param sidecarId its row
     * @param origin where it came from
     * @param lines its cue count
     * @param cuesText its cues as stored (the raw file: no owner offset)
     * @param osFileId the OpenSubtitles file it was downloaded from, or null for an owner's file
     * @param side what it is for the rate rule ({@link RateComparison}); when null, by its origin: the owner's
     *     file, or a download of no known rate
     */
    record File(Long sidecarId, Origin origin, int lines, String cuesText, Long osFileId, RateComparison.Side side) {

        /** A file with a known OpenSubtitles origin and nothing known of its rate. */
        File(Long sidecarId, Origin origin, int lines, String cuesText, Long osFileId) {
            this(sidecarId, origin, lines, cuesText, osFileId, null);
        }

        /** What it is for the rate rule: the side given, else by its origin. */
        RateComparison.Side rateSide() {
            if (side != null) {
                return side;
            }
            return origin == Origin.OWNER ? RateComparison.Side.file() : RateComparison.Side.download();
        }

        /** A file with no known OpenSubtitles origin. */
        File(Long sidecarId, Origin origin, int lines, String cuesText) {
            this(sidecarId, origin, lines, cuesText, null);
        }
    }

    /**
     * An edition with a timing reference to find.
     *
     * @param filmId the film
     * @param editionId the edition
     * @param editionName the edition's name (its cut tags order the candidates)
     * @param imdbId the film's current IMDb id: the full candidates (when there are any) were searched for it, and
     *     the stored references are those stored under it
     * @param runtimeMs the edition's runtime
     * @param creditsStartMs where credits detection found the credits start on the edition's timeline, or null
     * @param ownerPick true when the owner picked one of its files
     * @param files its forced files
     * @param candidates the film's single-file full candidates with a plausible frame rate, a hearing-impaired file
     *     strictly last (whatever its cut), the rest in the order for this edition's cut; empty when the film has no
     *     current full search (it is then a target only for its stored files, with nothing to fetch)
     * @param referencesKept how many of the film's stored references are among its current full candidates
     * @param stored the film's stored references for this IMDb id by OpenSubtitles file id
     * @param facts the film's facts for the forced-sized test (its longest edition's runtime, not this edition's)
     */
    record Target(Long filmId, Long editionId, String editionName, String imdbId, long runtimeMs, Long creditsStartMs,
                  boolean ownerPick, List<File> files, List<OpenSubtitlesResult> candidates, int referencesKept,
                  Map<Long, OpenSubtitlesReference> stored, Facts facts) {
    }

    /** An edition that qualifies, before the film's candidates are looked at. */
    private record Qualified(Edition edition, List<File> files, boolean ownerPick) {
    }

    /**
     * The films with an edition that qualifies: they are searched for full English subtitles as well (never one the
     * owner marked {@code NONE_EXIST}).
     *
     * @return the film ids (those with an IMDb id), empty while the timing check is off
     */
    @Transactional(readOnly = true)
    public Set<Long> filmIds() {
        return qualified().stream().map(q -> q.edition().getFilm().getId()).collect(Collectors.toSet());
    }

    /**
     * The editions to find and measure a reference for, owner's picks first, then by film and edition: those whose
     * film has full candidates from a search of its current IMDb id, or, with no current search, a stored reference
     * of 300 lines or more (not forced-sized) under its current IMDb id (the references are then the stored ones,
     * nothing is fetched).
     *
     * @return the targets
     */
    @Transactional(readOnly = true)
    public List<Target> targets() {
        List<Qualified> found = qualified();
        if (found.isEmpty()) {
            return List.of();
        }
        Map<Long, OsFullRef> candidates = new HashMap<>();
        films.findOpenSubtitlesFull().forEach(ref -> candidates.put(ref.id(), ref));
        Set<Long> filmIds = found.stream().map(q -> q.edition().getFilm().getId()).collect(Collectors.toSet());
        Map<Long, Facts> factsByFilm = factsByFilm(found);
        Set<Long> eligible = new HashSet<>(filmIds);
        eligible.retainAll(candidates.keySet());
        eligible.addAll(withStoredReference(found, candidates.keySet(), factsByFilm));
        if (eligible.isEmpty()) {
            return List.of();
        }
        Map<Long, Map<String, Map<Long, OpenSubtitlesReference>>> storedByFilm = new HashMap<>();
        references.findByFilmIdIn(eligible).forEach(r -> storedByFilm
            .computeIfAbsent(r.getFilmId(), k -> new HashMap<>())
            .computeIfAbsent(r.getImdbId(), k -> new HashMap<>()).put(r.getOsFileId(), r));
        List<Target> targets = new ArrayList<>();
        for (Qualified q : found) {
            Film film = q.edition().getFilm();
            if (!eligible.contains(film.getId())) {
                continue;
            }
            OsFullRef ref = candidates.get(film.getId());
            // No current full search: the candidates are empty, and the stored full files are all there is.
            OsFullRef used = ref != null ? ref : new OsFullRef(film.getId(), film.getImdbId(), null);
            targets.add(target(q, used, storedByFilm.getOrDefault(used.id(), Map.of())
                .getOrDefault(used.imdbId(), Map.of()), factsByFilm.get(film.getId())));
        }
        return targets;
    }

    /**
     * The qualified editions' films with no current full candidates that still have a stored reference of 300 lines or
     * more under their current IMDb id (the facts only, no cue text): they are measured against it, with nothing to
     * fetch.
     */
    private Set<Long> withStoredReference(List<Qualified> found, Set<Long> searched, Map<Long, Facts> factsByFilm) {
        Map<Long, String> imdbIds = new HashMap<>();
        found.forEach(q -> imdbIds.put(q.edition().getFilm().getId(), q.edition().getFilm().getImdbId()));
        imdbIds.keySet().removeAll(searched);
        if (imdbIds.isEmpty()) {
            return Set.of();
        }
        return references.findFactsByFilmIdIn(imdbIds.keySet()).stream()
            .filter(r -> TimingReferenceRule.isFull(r.cueCount(), factsByFilm.get(r.filmId()))
                && r.imdbId().equals(imdbIds.get(r.filmId())))
            .map(ReferenceFacts::filmId).collect(Collectors.toSet());
    }

    /** Each qualified film's facts: its stored languages and the longest of all its editions. */
    private static Map<Long, Facts> factsByFilm(List<Qualified> found) {
        Map<Long, Facts> facts = new HashMap<>();
        for (Qualified q : found) {
            Film film = q.edition().getFilm();
            facts.computeIfAbsent(film.getId(),
                id -> Facts.of(film.getOriginalLanguage(), film.getSpokenLanguages(), film.getEditions()));
        }
        return facts;
    }

    private Target target(Qualified q, OsFullRef ref, Map<Long, OpenSubtitlesReference> stored, Facts facts) {
        Edition edition = q.edition();
        List<OpenSubtitlesResult> all = ref.osFullCandidates() == null ? List.of()
            : OpenSubtitlesResult.listFromJson(ref.osFullCandidates());
        List<OpenSubtitlesResult> ranked = ref.osFullCandidates() == null ? List.of()
            : TimingReferenceRule.candidates(ref.osFullCandidates(), edition.getName());
        Set<Long> currentIds = all.stream().map(OpenSubtitlesResult::fileId).collect(Collectors.toSet());
        int kept = (int) stored.keySet().stream().filter(currentIds::contains).count();
        return new Target(ref.id(), edition.getId(), edition.getName(), ref.imdbId(), edition.getRuntimeMs(),
            CreditsStarts.of(edition, credits), q.ownerPick(), q.files(), ranked, kept, stored, facts);
    }

    /**
     * The editions that qualify, owner's picks first, then by film and edition; empty while the check is off. Films the
     * owner marked {@code NONE_EXIST} (no English subtitles exist) never qualify.
     */
    private List<Qualified> qualified() {
        if (!enabled) {
            return List.of();
        }
        Set<Long> filmIds = new HashSet<>(sidecars.findFilmIdsWithPresentSubtitle(SubtitleKind.FORCED));
        if (filmIds.isEmpty()) {
            return List.of();
        }
        // The owner said no English subtitles exist: no reference is searched for or fetched for these films either.
        filmIds.removeAll(films.findIdsByFullNeedOwner(FullNeedChoice.NONE_EXIST));
        if (filmIds.isEmpty()) {
            return List.of();
        }
        List<Edition> found = editions.findWithFilesByFilmIdIn(filmIds).stream()
            .filter(e -> e.getRuntimeMs() > 0 && e.getFilm().getImdbId() != null && !e.originalParts().isEmpty())
            .toList();
        Map<Long, EmbeddedCueStarts> readByFile = new HashMap<>();
        reads.findAllById(found.stream().flatMap(e -> e.originalParts().stream()).map(MediaFile::getId).toList())
            .forEach(r -> readByFile.put(r.getMediaFileId(), r));
        List<Edition> withoutTrack = found.stream().filter(e -> noReference(e, readByFile)).toList();
        if (withoutTrack.isEmpty()) {
            return List.of();
        }
        Map<Long, Resolution> resolved = resolver.resolve(withoutTrack);
        List<Qualified> qualified = new ArrayList<>();
        for (Edition edition : withoutTrack) {
            Resolution resolution = resolved.get(edition.getId());
            List<SubtitleSidecar> served = new ArrayList<>(resolution.filePick().slots().stream()
                .map(Slot::sidecar).toList());
            served.addAll(resolution.downloads().stream().map(DownloadState::sidecar).toList());
            List<FileFacts> facts = served.stream().map(s -> new FileFacts(s.getCueCount(),
                s.isVerifiedFor(resolution.partIds()), s.isWholeEdition())).toList();
            Film film = edition.getFilm();
            Facts filmFacts = Facts.of(film.getOriginalLanguage(), film.getSpokenLanguages(), film.getEditions());
            if (TimingReferenceRule.qualifies(facts, resolution.decision().source() == Source.EMBEDDED,
                edition.getRuntimeMs(), edition.originalParts().size(), filmFacts)) {
                List<File> files = served.stream().map(s -> new File(s.getId(), origin(s), s.getCueCount(),
                    s.getCuesText(), s.getOpenSubtitlesFileId(), RateComparison.Side.of(s))).toList();
                qualified.add(new Qualified(edition, files, files.stream().anyMatch(f -> f.origin() == Origin.CHOSEN)));
            }
        }
        qualified.sort(Comparator.comparing((Qualified q) -> !q.ownerPick())
            .thenComparing(q -> q.edition().getFilm().getId()).thenComparing(q -> q.edition().getId()));
        return qualified;
    }

    private static Origin origin(SubtitleSidecar sidecar) {
        return !sidecar.isDownload() ? Origin.OWNER : sidecar.isOwnerChosen() ? Origin.CHOSEN : Origin.DOWNLOAD;
    }

    /** True when every part is present and its embedded track was read as it is now and found no English track. */
    private static boolean noReference(Edition edition, Map<Long, EmbeddedCueStarts> readByFile) {
        return edition.originalParts().stream().allMatch(part -> {
            EmbeddedCueStarts read = readByFile.get(part.getId());
            String fingerprint = TimingKeys.fingerprint(part);
            return part.getPresence() == Presence.PRESENT && fingerprint != null && read != null
                && fingerprint.equals(read.getFingerprint())
                && read.getStatus() == EmbeddedCueStarts.Status.NO_REFERENCE;
        });
    }
}
