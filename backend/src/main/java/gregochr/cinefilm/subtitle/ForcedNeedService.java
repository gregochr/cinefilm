package gregochr.cinefilm.subtitle;

import gregochr.cinefilm.config.BadRequestException;
import gregochr.cinefilm.config.ConflictException;
import gregochr.cinefilm.config.NotFoundException;
import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.film.EditionRepository;
import gregochr.cinefilm.film.Film;
import gregochr.cinefilm.film.FilmRepository;
import gregochr.cinefilm.film.FilmRepository.NeedRow;
import gregochr.cinefilm.film.ForcedNeedChoice;
import gregochr.cinefilm.film.MediaFileRepository;
import gregochr.cinefilm.film.MediaFileRepository.AudioRow;
import gregochr.cinefilm.film.Presence;
import gregochr.cinefilm.film.SpokenLanguages;
import gregochr.cinefilm.library.LibraryLock;
import gregochr.cinefilm.opensubtitles.OpenSubtitlesApi;
import gregochr.cinefilm.subtitle.ForcedNeed.Decision;
import gregochr.cinefilm.subtitle.ForcedNeed.Languages;
import gregochr.cinefilm.subtitle.ForcedNeed.Need;
import gregochr.cinefilm.subtitle.ForcedNeedDtos.ChoiceRequest;
import gregochr.cinefilm.subtitle.ForcedNeedDtos.CountsDto;
import gregochr.cinefilm.subtitle.ForcedNeedDtos.FilmNeedDto;
import gregochr.cinefilm.subtitle.ForcedNeedDtos.NeedListDto;
import gregochr.cinefilm.subtitle.PendingDownloads.Pending;
import gregochr.cinefilm.todo.AdminTodoRules;
import gregochr.cinefilm.todo.AdminTodoRules.ForcedFacts;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Admin's view of which films need forced subtitles, and the owner's say on it. The need is worked out when read
 * ({@link ForcedNeed}) from stored inputs, never stored itself, so attaching or moving a subtitle file changes it at
 * once. The list is built from three queries, never one per film.
 */
@Service
public class ForcedNeedService {

    private final FilmRepository films;
    private final SubtitleSidecarRepository sidecars;
    private final MediaFileRepository files;
    private final EditionRepository editions;
    private final ForcedSubtitleService forcedSubtitles;
    private final PendingDownloads pending;
    private final OpenSubtitlesApi api;
    private final LibraryLock lock;
    private final TransactionTemplate tx;

    /** Creates the service. */
    public ForcedNeedService(FilmRepository films, SubtitleSidecarRepository sidecars, MediaFileRepository files,
                             EditionRepository editions, ForcedSubtitleService forcedSubtitles,
                             PendingDownloads pending, OpenSubtitlesApi api, LibraryLock lock,
                             PlatformTransactionManager transactions) {
        this.films = films;
        this.sidecars = sidecars;
        this.files = files;
        this.editions = editions;
        this.forcedSubtitles = forcedSubtitles;
        this.pending = pending;
        this.api = api;
        this.lock = lock;
        this.tx = new TransactionTemplate(transactions);
    }

    /**
     * Every film by sort title, with its need, the unresolved and being-checked flags, and the counts. The flags ask
     * the download pipeline's facts ({@link PendingDownloads}), so only Admin's list and the owner's choice pay for
     * them.
     */
    @Transactional(readOnly = true)
    public NeedListDto list() {
        List<Eval> evals = evaluate(true);
        Pending due = pendingFor(evals);
        Map<Long, PickerEdition> pickerEditions = pickerEditions(evals);
        List<FilmNeedDto> dtos = new ArrayList<>();
        for (Eval eval : evals) {
            dtos.add(dto(eval, due, pickerEditions.get(eval.row().id())));
        }
        return new NeedListDto(dtos, counts(dtos));
    }

    /**
     * How many films are {@code unresolved} in {@link #list}'s counts (the Admin summary polls this every 30 seconds).
     * The answer is the same, but it is read more cheaply: a film that is not {@code NEEDED} can never be unresolved
     * (and its need does not depend on what playback serves), so only the needed films are asked what playback would
     * serve, and the edition-picker query the list's rows use is skipped.
     */
    @Transactional(readOnly = true)
    public int unresolvedCount() {
        Set<Long> withSidecar = new HashSet<>(sidecars.findFilmIdsWithPresentSidecar(SubtitleKind.FORCED));
        Set<Long> withEmbedded = new HashSet<>(files.findFilmIdsWithEmbeddedForced());
        List<Eval> needed = new ArrayList<>();
        for (NeedRow row : films.findNeedRows()) {
            Eval eval = eval(row, withSidecar.contains(row.id()), false, withEmbedded.contains(row.id()));
            if (eval.decision().need() == Need.NEEDED) {
                needed.add(eval);
            }
        }
        if (needed.isEmpty()) {
            return 0;
        }
        Set<Long> toAsk = new HashSet<>(sidecars.findFilmIdsWithPresentSubtitle(SubtitleKind.FORCED));
        toAsk.addAll(withEmbedded);
        toAsk.retainAll(needed.stream().map(eval -> eval.row().id()).collect(java.util.stream.Collectors.toSet()));
        Set<Long> served = toAsk.isEmpty() ? Set.of() : servedFilmIds(toAsk);
        List<Eval> evals = needed.stream().map(eval -> new Eval(eval.row(), eval.decision(), eval.spoken(),
            eval.openSubtitles(), eval.openSubtitlesAt(), served.contains(eval.row().id()))).toList();
        Pending due = pendingFor(evals);
        return (int) evals.stream().filter(eval -> AdminTodoRules.unresolvedForced(facts(eval, due))).count();
    }

    /**
     * The ids of the films whose forced-subtitle need is {@code NEEDED}, as {@link #list} would say, for the download
     * scheduler. It does not work out the unresolved and being-checked flags (nothing there uses them). The caller may
     * change the set.
     */
    @Transactional(readOnly = true)
    public Set<Long> neededFilmIds() {
        Set<Long> ids = new HashSet<>();
        for (Eval eval : evaluate(false)) {
            if (eval.decision().need() == Need.NEEDED) {
                ids.add(eval.row().id());
            }
        }
        return ids;
    }

    /**
     * Every film's need, worked out without the pipeline's facts. {@code withServed} also asks what playback would
     * serve (one more query and one bounded fetch), which only the list's {@code hasForcedSubtitle} and the flags
     * need: the need itself reads owner's files and embedded tracks, not what is served.
     */
    private List<Eval> evaluate(boolean withServed) {
        List<NeedRow> rows = films.findNeedRows();
        // Evidence of need (rule 2) is an owner's file only: a download exists because the need was already shown.
        Set<Long> withSidecar = new HashSet<>(sidecars.findFilmIdsWithPresentSidecar(SubtitleKind.FORCED));
        Set<Long> withSubtitle = withServed
            ? new HashSet<>(sidecars.findFilmIdsWithPresentSubtitle(SubtitleKind.FORCED)) : Set.of();
        Set<Long> withEmbedded = new HashSet<>(files.findFilmIdsWithEmbeddedForced());
        // Only the films with a subtitle of their own or an embedded forced track (a couple of dozen) are asked what
        // playback would serve.
        Set<Long> toAsk = new HashSet<>(withSubtitle);
        if (withServed) {
            toAsk.addAll(withEmbedded);
        }
        Set<Long> served = toAsk.isEmpty() ? Set.of() : servedFilmIds(toAsk);
        List<Eval> evals = new ArrayList<>();
        for (NeedRow row : rows) {
            evals.add(eval(row, withSidecar.contains(row.id()), served.contains(row.id()),
                withEmbedded.contains(row.id())));
        }
        return evals;
    }

    /**
     * Sets or clears the owner's choice for a film. A scan rewrites films, so the change is refused (409) while one
     * runs, as the other Admin changes are. The lock is taken outside the transaction and given back only after it
     * has committed.
     *
     * @param filmId the film
     * @param request the choice: {@code NEEDED}, {@code NOT_NEEDED}, or null for automatic
     * @return the film's row afterwards
     * @throws ConflictException when a scan or another change holds the library lock
     * @throws NotFoundException when there is no such film
     * @throws BadRequestException when the choice is any other value
     */
    public FilmNeedDto choose(Long filmId, ChoiceRequest request) {
        ForcedNeedChoice choice = parse(request);
        if (!lock.tryAcquire(LibraryLock.SUBTITLE)) {
            throw new ConflictException(lock.busyText());
        }
        try {
            return tx.execute(status -> chooseLocked(filmId, choice));
        } finally {
            lock.release();
        }
    }

    /**
     * Whether a film's need is shown right now (the owner's choice and the rule, as {@link #list} would say), read from
     * the stored inputs.
     *
     * @param filmId the film
     * @return true when its need is {@code NEEDED}; false for any other need and for a film that is gone
     */
    @Transactional(readOnly = true)
    public boolean isNeeded(Long filmId) {
        Film film = films.findById(filmId).orElse(null);
        return film != null && eval(row(film, film.getForcedNeedOwner()),
            sidecars.countPresentForFilm(filmId, SubtitleKind.FORCED) > 0, false,
            files.countEmbeddedForcedForFilm(filmId) > 0).decision().need() == Need.NEEDED;
    }

    private static NeedRow row(Film film, ForcedNeedChoice choice) {
        return new NeedRow(film.getId(), film.getTitle(), film.getYear(), film.getTmdbId(),
            film.getOriginalLanguage(), film.getSpokenLanguages(), film.getLanguagesFetchedAt(), choice,
            film.getImdbId(), film.getOsForcedCount(), film.getOsSearchedAt(), film.getOsSearchedImdbId(),
            film.getOsCandidates() == null, "[]".equals(film.getOsCandidates()), film.getPosterPath());
    }

    private FilmNeedDto chooseLocked(Long filmId, ForcedNeedChoice choice) {
        Film film = films.findByIdForUpdate(filmId).orElseThrow(() -> new NotFoundException("No such film"));
        film.setForcedNeedOwner(choice);
        NeedRow row = row(film, choice);
        boolean hasSidecar = sidecars.countPresentForFilm(filmId, SubtitleKind.FORCED) > 0;
        boolean embedded = files.countEmbeddedForcedForFilm(filmId) > 0;
        boolean served = (sidecars.countPresentSubtitlesForFilm(filmId, SubtitleKind.FORCED) > 0 || embedded)
            && !servedFilmIds(List.of(filmId)).isEmpty();
        Eval eval = eval(row, hasSidecar, served, embedded);
        return dto(eval, pendingFor(List.of(eval)), pickerEditions(List.of(eval)).get(filmId));
    }

    /**
     * The films among these with an edition that playback would show a forced subtitle for: the same code playback
     * uses decides ({@link ForcedSubtitleService#playableEditionIds}, which is {@link ForcedChoice}), so an empty file,
     * a conflict, a file that failed its checks with full subtitles in it and a download that failed are not counted. A
     * film whose forced subtitle is its own embedded track counts. Their editions and files come in one fetch and
     * playback's own queries run once, so the cost does not grow with the number of films.
     */
    private Set<Long> servedFilmIds(Collection<Long> filmIds) {
        List<Edition> fetched = editions.findWithFilesByFilmIdIn(filmIds);
        Set<Long> servedEditions = forcedSubtitles.playableEditionIds(fetched);
        Set<Long> served = new HashSet<>();
        for (Edition edition : fetched) {
            if (servedEditions.contains(edition.getId())) {
                served.add(edition.getFilm().getId());
            }
        }
        return served;
    }

    private static ForcedNeedChoice parse(ChoiceRequest request) {
        if (request == null || request.choice() == null) {
            return null;
        }
        try {
            return ForcedNeedChoice.valueOf(request.choice());
        } catch (IllegalArgumentException e) {
            throw new BadRequestException("The choice must be NEEDED, NOT_NEEDED or null");
        }
    }

    /** One film's need worked out, before the flags that need the download pipeline's facts. */
    private record Eval(NeedRow row, Decision decision, List<String> spoken, Integer openSubtitles,
                        Instant openSubtitlesAt, boolean served) {
    }

    private static Eval eval(NeedRow row, boolean hasSidecar, boolean served, boolean hasEmbeddedForced) {
        List<String> spoken = SpokenLanguages.parse(row.spokenLanguages());
        // TMDB counts as asked once stamped and while the film still has an id; a film it no longer has has no
        // languages at all.
        boolean known = row.tmdbId() != null && row.languagesFetchedAt() != null
            && (row.originalLanguage() != null || row.spokenLanguages() != null);
        Languages languages = known ? new Languages(row.originalLanguage(), spoken) : null;
        // A search counts only while it was for the film's current IMDb id: a stale one (the id changed and the reset
        // did not reach the row) is as good as no search, so null, "not asked".
        boolean searched = row.imdbId() != null && row.imdbId().equals(row.osSearchedImdbId());
        Integer openSubtitles = searched ? row.osForcedCount() : null;
        Instant openSubtitlesAt = searched ? row.osSearchedAt() : null;
        Decision decision = ForcedNeed.decide(row.owner(), hasSidecar, hasEmbeddedForced, openSubtitles, languages);
        return new Eval(row, decision, spoken, openSubtitles, openSubtitlesAt, served);
    }

    /**
     * The pipeline's facts for the films that could be "being checked" by a download: shown, no forced subtitle served
     * and OpenSubtitles had files for them. Only those need the editions looked at (one bulk read).
     */
    private Pending pendingFor(List<Eval> evals) {
        Map<Long, String> imdbIds = new LinkedHashMap<>();
        for (Eval eval : evals) {
            Integer count = eval.openSubtitles();
            if (eval.decision().need() == Need.NEEDED && !eval.served() && eval.row().imdbId() != null
                && count != null && count > 0) {
                imdbIds.put(eval.row().id(), eval.row().imdbId());
            }
        }
        return imdbIds.isEmpty() ? Pending.NONE : pending.forced(imdbIds);
    }

    /** The edition the picker searches for a film, and its name when the film has more than one present edition. */
    private record PickerEdition(Long id, String name) {
    }

    /**
     * The edition the picker searches for each film that is {@code NEEDED} with no forced subtitle served: its first
     * present edition (lowest id, as the audio rows come), present meaning the edition's part 1 file is. One query for
     * all of those films, none when there are none. A film with no present edition is absent; the name is set only
     * when the film has more than one present edition.
     */
    private Map<Long, PickerEdition> pickerEditions(List<Eval> evals) {
        List<Long> filmIds = evals.stream()
            .filter(eval -> eval.decision().need() == Need.NEEDED && !eval.served())
            .map(eval -> eval.row().id()).toList();
        if (filmIds.isEmpty()) {
            return Map.of();
        }
        Map<Long, List<AudioRow>> present = new LinkedHashMap<>();
        Long edition = null;
        for (AudioRow row : files.findAudioRows(filmIds)) {
            if (!row.editionId().equals(edition)) {
                edition = row.editionId();
                if (row.presence() == Presence.PRESENT) {
                    present.computeIfAbsent(row.filmId(), id -> new ArrayList<>()).add(row);
                }
            }
        }
        Map<Long, PickerEdition> first = new HashMap<>();
        present.forEach((filmId, rows) -> first.put(filmId,
            new PickerEdition(rows.get(0).editionId(), rows.size() > 1 ? rows.get(0).editionName() : null)));
        return first;
    }

    private ForcedFacts facts(Eval eval, Pending due) {
        NeedRow row = eval.row();
        return new ForcedFacts(eval.decision().need() == Need.NEEDED, eval.served(), row.imdbId() != null,
            eval.openSubtitles(), row.osCandidatesMissing(), due.due().contains(row.id()), api.enabled(),
            api.downloadsEnabled());
    }

    private FilmNeedDto dto(Eval eval, Pending due, PickerEdition picker) {
        NeedRow row = eval.row();
        ForcedFacts facts = facts(eval, due);
        return new FilmNeedDto(row.id(), row.title(), row.year(), eval.decision().need().name(),
            eval.decision().reason().name(), row.owner() == null ? null : row.owner().name(), row.originalLanguage(),
            eval.spoken(), eval.served(), eval.openSubtitles(), eval.openSubtitlesAt(),
            AdminTodoRules.unresolvedForced(facts), AdminTodoRules.beingCheckedForced(facts),
            picker == null ? null : picker.id(), picker == null ? null : picker.name(), onlyInParts(eval),
            row.posterPath());
    }

    /**
     * True when OpenSubtitles has forced files for the film (a count above 0 for its current IMDb id) but the search
     * kept no single-file candidate: every file comes in parts, which CineFilm cannot use.
     */
    private static boolean onlyInParts(Eval eval) {
        Integer count = eval.openSubtitles();
        return count != null && count > 0 && eval.row().osCandidatesEmpty();
    }

    private static CountsDto counts(List<FilmNeedDto> rows) {
        int needed = 0;
        int neededMissing = 0;
        int unsure = 0;
        int unknown = 0;
        int notNeeded = 0;
        int unresolved = 0;
        int beingChecked = 0;
        for (FilmNeedDto row : rows) {
            unresolved += row.unresolved() ? 1 : 0;
            beingChecked += row.beingChecked() ? 1 : 0;
            switch (Need.valueOf(row.need())) {
                case NEEDED -> {
                    needed++;
                    if (!row.hasForcedSubtitle()) {
                        neededMissing++;
                    }
                }
                case UNSURE -> unsure++;
                case UNKNOWN -> unknown++;
                case NOT_NEEDED -> notNeeded++;
            }
        }
        return new CountsDto(needed, neededMissing, unsure, unknown, notNeeded, unresolved, beingChecked);
    }
}
