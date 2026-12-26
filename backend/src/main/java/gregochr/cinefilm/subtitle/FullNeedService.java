package gregochr.cinefilm.subtitle;

import static java.util.Comparator.naturalOrder;

import gregochr.cinefilm.config.BadRequestException;
import gregochr.cinefilm.config.ConflictException;
import gregochr.cinefilm.config.NotFoundException;
import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.film.EditionRepository;
import gregochr.cinefilm.film.Film;
import gregochr.cinefilm.film.FilmDtos.FullSubtitleDto;
import gregochr.cinefilm.film.FilmRepository;
import gregochr.cinefilm.film.FilmRepository.FullNeedRow;
import gregochr.cinefilm.film.FilmRepository.OsFullState;
import gregochr.cinefilm.film.FullNeedChoice;
import gregochr.cinefilm.film.MediaFileRepository;
import gregochr.cinefilm.film.MediaFileRepository.AudioRow;
import gregochr.cinefilm.film.Presence;
import gregochr.cinefilm.film.SpokenLanguages;
import gregochr.cinefilm.library.LibraryLock;
import gregochr.cinefilm.opensubtitles.OpenSubtitlesApi;
import gregochr.cinefilm.subtitle.ForcedNeed.Languages;
import gregochr.cinefilm.subtitle.ForcedNeedDtos.ChoiceRequest;
import gregochr.cinefilm.subtitle.FullNeed.Decision;
import gregochr.cinefilm.subtitle.FullNeed.Need;
import gregochr.cinefilm.subtitle.FullNeed.Track;
import gregochr.cinefilm.subtitle.FullNeedDtos.EditionAudioDto;
import gregochr.cinefilm.subtitle.FullNeedDtos.FullNeedCountsDto;
import gregochr.cinefilm.subtitle.FullNeedDtos.FullNeedFilmDto;
import gregochr.cinefilm.subtitle.FullNeedDtos.FullNeedListDto;
import gregochr.cinefilm.subtitle.FullNeedDtos.FullSubtitleStateDto;
import gregochr.cinefilm.subtitle.PendingDownloads.Pending;
import gregochr.cinefilm.todo.AdminTodoRules;
import gregochr.cinefilm.todo.AdminTodoRules.FullFacts;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.BinaryOperator;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Admin's view of which films need full English subtitles, and the owner's say on it. The need is worked out when read
 * ({@link FullNeed}) from TMDB's languages and the audio of each present edition, never stored itself. The list is
 * built from a fixed number of queries (the rows, their audio, their editions with files, their full subtitle rows),
 * never one per film.
 */
@Service
public class FullNeedService {

    private static final String ENGLISH = "en";
    private static final String NO_LANGUAGE = "xx";

    private final FilmRepository films;
    private final MediaFileRepository files;
    private final EditionRepository editions;
    private final FullSubtitleService fullSubtitles;
    private final PendingDownloads pending;
    private final OpenSubtitlesApi api;
    private final LibraryLock lock;
    private final TransactionTemplate tx;

    /** Creates the service. */
    public FullNeedService(FilmRepository films, MediaFileRepository files, EditionRepository editions,
                           FullSubtitleService fullSubtitles, PendingDownloads pending, OpenSubtitlesApi api,
                           LibraryLock lock,
                           PlatformTransactionManager transactions) {
        this.films = films;
        this.files = files;
        this.editions = editions;
        this.fullSubtitles = fullSubtitles;
        this.pending = pending;
        this.api = api;
        this.lock = lock;
        this.tx = new TransactionTemplate(transactions);
    }

    /** One present edition's audio: its name and the label of part 1's default (else first) audio track. */
    private record EditionAudio(Long id, String name, String label) {
    }

    /**
     * The films in scope (TMDB's original language is not English, {@code xx} or missing, or the owner chose) by sort
     * title, with their need and the counts.
     */
    @Transactional(readOnly = true)
    public FullNeedListDto list() {
        List<FullNeedRow> every = films.findFullNeedRows();
        List<FullNeedRow> inScope = every.stream().filter(FullNeedService::inScope).toList();
        Map<Long, List<EditionAudio>> audio = inScope.isEmpty() ? Map.of()
            : editionAudio(files.findAudioRows(inScope.stream().map(FullNeedRow::id).toList()));
        Map<Long, FullSubtitleStateDto> playing = inScope.isEmpty() ? Map.of()
            : playing(inScope.stream().map(FullNeedRow::id).toList());
        Map<Long, OsFullState> search = new HashMap<>();
        if (!inScope.isEmpty()) {
            films.findOpenSubtitlesFullStates().forEach(state -> search.put(state.id(), state));
        }
        List<Eval> evals = new ArrayList<>();
        for (FullNeedRow row : inScope) {
            evals.add(eval(row, audio.getOrDefault(row.id(), List.of()), playing.get(row.id()), search.get(row.id())));
        }
        Pending due = pendingFor(evals);
        List<FullNeedFilmDto> dtos = new ArrayList<>();
        Set<Long> hidden = hiddenFromBrowse();
        int inEnglish = 0;
        for (Eval eval : evals) {
            boolean browsable = !hidden.contains(eval.row().id());
            dtos.add(dto(eval, due, browsable));
            if (browsable && eval.decision().need() == Need.NOT_NEEDED) {
                inEnglish++;
            }
        }
        // Films out of scope are never listed, but an English original (or `xx`) is not needed either: they count as
        // English too. The owner's choice puts a film in scope, so every film here has none.
        Set<Long> listed = new HashSet<>(evals.stream().map(e -> e.row().id()).toList());
        for (FullNeedRow row : every) {
            if (!listed.contains(row.id()) && !hidden.contains(row.id())
                && decide(row, List.of()).need() == Need.NOT_NEEDED) {
                inEnglish++;
            }
        }
        return new FullNeedListDto(dtos, counts(dtos, inEnglish));
    }

    /**
     * How many films are {@code unresolved} in {@link #list}'s counts (the Admin summary polls this every 30 seconds).
     * The answer is the same, but it is read more cheaply: a film that is not {@code NEEDED} can never be unresolved,
     * so only the needed films' editions are loaded, and the whole-library edition read that only the {@code subtitled}
     * and {@code inEnglish} figures use is skipped.
     */
    @Transactional(readOnly = true)
    public int unresolvedCount() {
        List<FullNeedRow> inScope = films.findFullNeedRows().stream().filter(FullNeedService::inScope).toList();
        if (inScope.isEmpty()) {
            return 0;
        }
        Map<Long, List<EditionAudio>> audio = editionAudio(
            files.findAudioRows(inScope.stream().map(FullNeedRow::id).toList()));
        List<FullNeedRow> needed = inScope.stream()
            .filter(row -> decide(row, audio.getOrDefault(row.id(), List.of())).need() == Need.NEEDED).toList();
        if (needed.isEmpty()) {
            return 0;
        }
        Map<Long, FullSubtitleStateDto> playing = playing(needed.stream().map(FullNeedRow::id).toList());
        Map<Long, OsFullState> search = new HashMap<>();
        films.findOpenSubtitlesFullStates().forEach(state -> search.put(state.id(), state));
        List<Eval> evals = new ArrayList<>();
        for (FullNeedRow row : needed) {
            evals.add(eval(row, audio.getOrDefault(row.id(), List.of()), playing.get(row.id()), search.get(row.id())));
        }
        Pending due = pendingFor(evals);
        return (int) evals.stream().filter(eval -> AdminTodoRules.unresolvedFull(facts(eval, due))).count();
    }

    /**
     * The films that do not show in browse ({@link Film#browsable(Collection)}: every one of their editions is missing
     * or cannot be played), from one read of every edition. A film with no edition shows, so it is never here.
     */
    private Set<Long> hiddenFromBrowse() {
        Map<Long, List<Edition>> byFilm = new HashMap<>();
        for (Edition edition : editions.findAllWithFilesIncludingEmpty()) {
            byFilm.computeIfAbsent(edition.getFilm().getId(), id -> new ArrayList<>()).add(edition);
        }
        Set<Long> hidden = new HashSet<>();
        byFilm.forEach((id, all) -> {
            if (!Film.browsable(all)) {
                hidden.add(id);
            }
        });
        return hidden;
    }

    /**
     * Sets or clears the owner's choice for a film. A scan rewrites films, so the change is refused (409) while one
     * runs, as the other Admin changes are. The lock is taken outside the transaction and given back only after it
     * has committed.
     *
     * @param filmId the film
     * @param request the choice: {@code NEEDED}, {@code NOT_NEEDED}, {@code NONE_EXIST}, or null for
     *     automatic
     * @return the film's row afterwards
     * @throws ConflictException when a scan or another change holds the library lock
     * @throws NotFoundException when there is no such film
     * @throws BadRequestException when the choice is any other value
     */
    public FullNeedFilmDto choose(Long filmId, ChoiceRequest request) {
        FullNeedChoice choice = parse(request);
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
     * The need of one film, as {@link #list} would say it (the film's detail page uses it): one extra query for the
     * film's audio.
     *
     * @param film the film, with its stored languages and owner's choice
     * @return the need value: {@code NEEDED}, {@code NOT_NEEDED}, {@code UNSURE} or {@code UNKNOWN}
     */
    @Transactional(readOnly = true)
    public String needOf(Film film) {
        FullNeedRow row = row(film, film.getFullNeedOwner());
        return decide(row, inScope(row) ? editionAudio(files.findAudioRows(List.of(film.getId())))
            .getOrDefault(film.getId(), List.of()) : List.of()).need().name();
    }

    /**
     * The ids of the films whose full-subtitle need is {@code NEEDED} (the films in {@link #list}'s scope: the rest
     * are never needed), the owner's {@code NONE_EXIST} films included. It reads only what the need depends on: not
     * what each film plays, not the search state, and nothing from {@link PendingDownloads}. The caller may change
     * the set.
     */
    @Transactional(readOnly = true)
    public Set<Long> neededFilmIds() {
        return neededIds(false);
    }

    /**
     * The ids of the films to search and download full subtitles for automatically: {@link #neededFilmIds} without
     * the films the owner marked {@code NONE_EXIST}. The owner's own searches and files are not affected. The caller
     * may change the set.
     */
    @Transactional(readOnly = true)
    public Set<Long> searchFilmIds() {
        return neededIds(true);
    }

    private Set<Long> neededIds(boolean skipNoneExist) {
        List<FullNeedRow> inScope = films.findFullNeedRows().stream().filter(FullNeedService::inScope).toList();
        Map<Long, List<EditionAudio>> audio = inScope.isEmpty() ? Map.of()
            : editionAudio(files.findAudioRows(inScope.stream().map(FullNeedRow::id).toList()));
        Set<Long> ids = new HashSet<>();
        for (FullNeedRow row : inScope) {
            if (!(skipNoneExist && row.owner() == FullNeedChoice.NONE_EXIST)
                && decide(row, audio.getOrDefault(row.id(), List.of())).need() == Need.NEEDED) {
                ids.add(row.id());
            }
        }
        return ids;
    }

    /**
     * Whether the scheduler may add an automatic full download for a film: its need is {@code NEEDED} and the owner
     * has not marked it {@code NONE_EXIST} (read under the library lock before a download is
     * added, so an owner's "not needed" that landed meanwhile is seen).
     *
     * @param filmId the film
     * @return true when needed and not marked {@code NONE_EXIST}; false for any other need and for a film that is
     *     gone
     */
    @Transactional(readOnly = true)
    public boolean isNeeded(Long filmId) {
        Film film = films.findById(filmId).orElse(null);
        return film != null && film.getFullNeedOwner() != FullNeedChoice.NONE_EXIST
            && Need.NEEDED.name().equals(needOf(film));
    }

    private FullNeedFilmDto chooseLocked(Long filmId, FullNeedChoice choice) {
        Film film = films.findByIdForUpdate(filmId).orElseThrow(() -> new NotFoundException("No such film"));
        film.setFullNeedOwner(choice);
        FullNeedRow row = row(film, choice);
        OsFullState state = new OsFullState(filmId, film.getImdbId(), film.getOsFullSearchedImdbId(),
            film.getOsFullCandidates() != null);
        Eval eval = eval(row, editionAudio(files.findAudioRows(List.of(filmId))).getOrDefault(filmId, List.of()),
            playing(List.of(filmId)).get(filmId), state);
        return dto(eval, pendingFor(List.of(eval)), film.browsable());
    }

    /**
     * What each of these films plays as full English subtitles, by film id (a film that plays none is absent): the
     * same code the film page uses ({@link FullSubtitleService#forEditions}) over the films' editions fetched together,
     * so the cost does not grow with the number of films. The owner's file wins over a download on any edition.
     */
    private Map<Long, FullSubtitleStateDto> playing(Collection<Long> filmIds) {
        List<Edition> fetched = editions.findWithFilesByFilmIdIn(filmIds);
        Map<Long, FullSubtitleDto> byEdition = fullSubtitles.forEditions(fetched);
        Map<Long, String> sources = new HashMap<>();
        for (Edition edition : fetched) {
            FullSubtitleDto subtitle = byEdition.get(edition.getId());
            if (subtitle != null) {
                // "SIDECAR" sorts after "DOWNLOAD", so the larger one is the owner's file when any edition has one.
                sources.merge(edition.getFilm().getId(), subtitle.source(), BinaryOperator.maxBy(naturalOrder()));
            }
        }
        Map<Long, FullSubtitleStateDto> states = new HashMap<>();
        sources.forEach((id, source) -> states.put(id, new FullSubtitleStateDto(source)));
        return states;
    }

    private static FullNeedRow row(Film film, FullNeedChoice choice) {
        return new FullNeedRow(film.getId(), film.getTitle(), film.getYear(), film.getTmdbId(),
            film.getOriginalLanguage(), film.getSpokenLanguages(), film.getLanguagesFetchedAt(), choice,
            film.getPosterPath());
    }

    /** A film is in scope when the owner chose for it, or TMDB says it was made in a language other than English. */
    private static boolean inScope(FullNeedRow row) {
        if (row.owner() != null) {
            return true;
        }
        String original = SpokenLanguages.code(row.originalLanguage());
        return original != null && !ENGLISH.equals(original) && !NO_LANGUAGE.equals(original);
    }

    /**
     * Each film's present editions with their audio label, from the audio rows (ordered by edition, part, track). An
     * edition counts when its part 1 (its first original file) is present; its label is that file's default audio
     * track's, else its first track's.
     */
    private static Map<Long, List<EditionAudio>> editionAudio(List<AudioRow> rows) {
        Map<Long, List<EditionAudio>> byFilm = new LinkedHashMap<>();
        Long edition = null;
        Long part1 = null;
        List<Track> tracks = new ArrayList<>();
        AudioRow first = null;
        for (AudioRow row : rows) {
            if (!row.editionId().equals(edition)) {
                flush(byFilm, first, tracks);
                edition = row.editionId();
                part1 = row.fileId();
                first = row;
                tracks = new ArrayList<>();
            }
            if (row.fileId().equals(part1) && row.isDefault() != null) {
                tracks.add(new Track(row.language(), row.isDefault()));
            }
        }
        flush(byFilm, first, tracks);
        return byFilm;
    }

    private static void flush(Map<Long, List<EditionAudio>> byFilm, AudioRow part1, List<Track> tracks) {
        if (part1 != null && part1.presence() == Presence.PRESENT) {
            byFilm.computeIfAbsent(part1.filmId(), id -> new ArrayList<>())
                .add(new EditionAudio(part1.editionId(), part1.editionName(), FullNeed.audioLanguage(tracks)));
        }
    }

    private static FullNeedChoice parse(ChoiceRequest request) {
        if (request == null || request.choice() == null) {
            return null;
        }
        try {
            return FullNeedChoice.valueOf(request.choice());
        } catch (IllegalArgumentException e) {
            throw new BadRequestException("The choice must be NEEDED, NOT_NEEDED, NONE_EXIST or null");
        }
    }

    private static Decision decide(FullNeedRow row, List<EditionAudio> editions) {
        // TMDB counts as asked once stamped and while the film still has an id; a film it no longer has has no
        // languages at all (the same test as forced need).
        boolean known = row.tmdbId() != null && row.languagesFetchedAt() != null
            && (row.originalLanguage() != null || row.spokenLanguages() != null);
        Languages languages = known
            ? new Languages(row.originalLanguage(), SpokenLanguages.parse(row.spokenLanguages())) : null;
        return FullNeed.decide(row.owner(), languages, editions.stream().map(EditionAudio::label).toList());
    }

    /** One film's need worked out, before the flags that need the download pipeline's facts. */
    private record Eval(FullNeedRow row, Decision decision, List<EditionAudio> editions, FullSubtitleStateDto playing,
                        OsFullState search) {

        boolean needed() {
            return decision.need() == Need.NEEDED;
        }

        boolean noneExist() {
            return row.owner() == FullNeedChoice.NONE_EXIST;
        }

        boolean hasImdbId() {
            return search != null && search.imdbId() != null;
        }

        boolean searched() {
            return search != null && search.searched();
        }
    }

    private static Eval eval(FullNeedRow row, List<EditionAudio> editions, FullSubtitleStateDto playing,
                             OsFullState search) {
        return new Eval(row, decide(row, editions), editions, playing, search);
    }

    /**
     * The pipeline's facts for the films that could be "being checked" by a download: shown, no full subtitle playing
     * and searched for under their current IMDb id. Only those need the editions looked at (one bulk read).
     */
    private Pending pendingFor(List<Eval> evals) {
        Map<Long, String> imdbIds = new LinkedHashMap<>();
        for (Eval eval : evals) {
            if (eval.needed() && !eval.noneExist() && eval.playing() == null && eval.searched()) {
                imdbIds.put(eval.row().id(), eval.search().imdbId());
            }
        }
        return imdbIds.isEmpty() ? Pending.NONE : pending.full(imdbIds);
    }

    private FullFacts facts(Eval eval, Pending due) {
        return new FullFacts(eval.needed(), eval.noneExist(), eval.playing() != null, eval.hasImdbId(),
            eval.searched(), due.due().contains(eval.row().id()), api.enabled(), api.downloadsEnabled());
    }

    private FullNeedFilmDto dto(Eval eval, Pending due, boolean browsable) {
        FullNeedRow row = eval.row();
        FullFacts facts = facts(eval, due);
        EditionAudio picker = pickerEdition(eval.editions());
        return new FullNeedFilmDto(row.id(), row.title(), row.year(), eval.decision().need().name(),
            eval.decision().reason().name(), row.owner() == null ? null : row.owner().name(),
            eval.editions().stream().map(e -> new EditionAudioDto(e.name(), e.label())).toList(), eval.playing(),
            row.originalLanguage(), AdminTodoRules.unresolvedFull(facts), AdminTodoRules.beingCheckedFull(facts),
            browsable && AdminTodoRules.subtitledFull(facts),
            picker == null ? null : picker.id(),
            picker == null || eval.editions().size() < 2 ? null : picker.name(), row.posterPath());
    }

    /** The edition the picker searches: {@link FullNeed#pickerIndex} over the editions' audio labels, or null. */
    private static EditionAudio pickerEdition(List<EditionAudio> editions) {
        int at = FullNeed.pickerIndex(editions.stream().map(EditionAudio::label).toList());
        return at < 0 ? null : editions.get(at);
    }

    private static FullNeedCountsDto counts(List<FullNeedFilmDto> rows, int inEnglish) {
        return new FullNeedCountsDto(count(rows, Need.NEEDED), count(rows, Need.UNSURE), count(rows, Need.UNKNOWN),
            count(rows, Need.NOT_NEEDED), (int) rows.stream().filter(FullNeedFilmDto::unresolved).count(),
            (int) rows.stream().filter(FullNeedFilmDto::beingChecked).count(),
            (int) rows.stream().filter(FullNeedFilmDto::subtitled).count(), inEnglish);
    }

    private static int count(List<FullNeedFilmDto> rows, Need need) {
        return (int) rows.stream().filter(row -> row.need().equals(need.name())).count();
    }
}
