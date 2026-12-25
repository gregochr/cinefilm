package gregochr.cinefilm.library;

import gregochr.cinefilm.config.BadRequestException;
import gregochr.cinefilm.config.ConflictException;
import gregochr.cinefilm.config.FieldError;
import gregochr.cinefilm.config.FieldErrorsException;
import gregochr.cinefilm.config.NotFoundException;
import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.film.EditionRepository;
import gregochr.cinefilm.film.Film;
import gregochr.cinefilm.film.FilmPreference;
import gregochr.cinefilm.film.FilmPreferenceRepository;
import gregochr.cinefilm.film.FilmRepository;
import gregochr.cinefilm.film.GroupingChange;
import gregochr.cinefilm.film.GroupingChangeRepository;
import gregochr.cinefilm.film.GroupingSource;
import gregochr.cinefilm.film.MatchStatus;
import gregochr.cinefilm.film.MediaFile;
import gregochr.cinefilm.film.MediaFileRepository;
import gregochr.cinefilm.film.UserFilmChoice;
import gregochr.cinefilm.film.UserFilmChoiceRepository;
import gregochr.cinefilm.library.EditionDtos.ArrangedEdition;
import gregochr.cinefilm.library.EditionDtos.ArrangedFile;
import gregochr.cinefilm.library.EditionDtos.EditionFileDto;
import gregochr.cinefilm.library.EditionDtos.EditionRefDto;
import gregochr.cinefilm.library.EditionDtos.EditionRequest;
import gregochr.cinefilm.library.EditionDtos.EditionsView;
import gregochr.cinefilm.library.EditionDtos.FileRequest;
import gregochr.cinefilm.library.EditionDtos.SaveRequest;
import gregochr.cinefilm.library.EditionDtos.SaveResult;
import gregochr.cinefilm.library.EditionDtos.SuggestionDto;
import gregochr.cinefilm.library.EditionSuggester.SuggestFile;
import gregochr.cinefilm.library.EditionSuggester.Suggestion;
import gregochr.cinefilm.library.FileNameParser.ParsedName;
import gregochr.cinefilm.library.StateFolding.State;
import gregochr.cinefilm.playback.PlaybackState;
import gregochr.cinefilm.playback.PlaybackStateRepository;
import gregochr.cinefilm.search.LibraryChanged;
import java.time.Clock;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.function.Supplier;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Edit editions: shows a film's files with the suggested arrangement, and saves the arrangement the owner made.
 *
 * <p>A save takes the {@link LibraryLock} (a scan rewrites films too) and answers a 409 when it cannot, then runs in
 * one transaction. It follows the {@link EditionJoin} rules for moving files: bulk updates that keep every file's id
 * (and so its streams and keyframe index), the persistence context reloaded after each, the emptied editions' playback
 * state and then the editions deleted by id, and the remembered choices repointed. An edition the owner keeps (its id
 * is in the request) keeps each user's resume position and watched state, clamped to its new runtime, whatever it is
 * renamed to; a new edition starts fresh; an edition left with no files goes with its state. Each user's state is
 * carried on its own ({@link StateCarry}); a user with no row on any of the film's editions gets none. Files marked
 * Not this film each become a film of their own that needs a match.
 */
@Service
public class EditionArranger {

    private static final int TITLE_MAX = 255;
    private static final int SUMMARY_MAX = 500;
    private static final String ORIGINAL = "Original";

    private final FilmRepository films;
    private final EditionRepository editions;
    private final MediaFileRepository files;
    private final PlaybackStateRepository states;
    private final FilmPreferenceRepository preferences;
    private final UserFilmChoiceRepository choices;
    private final GroupingChangeRepository changes;
    private final EditionJoin join;
    private final LibraryLock lock;
    private final TransactionTemplate tx;
    private final Clock clock;
    private final ApplicationEventPublisher events;

    /** Creates the service over the repositories, the join (whose choice-repointing it reuses) and the lock. */
    public EditionArranger(FilmRepository films, EditionRepository editions, MediaFileRepository files,
                           PlaybackStateRepository states, FilmPreferenceRepository preferences,
                           UserFilmChoiceRepository choices, GroupingChangeRepository changes, EditionJoin join,
                           LibraryLock lock, PlatformTransactionManager transactions, Clock clock,
                           ApplicationEventPublisher events) {
        this.films = films;
        this.editions = editions;
        this.files = files;
        this.states = states;
        this.preferences = preferences;
        this.choices = choices;
        this.changes = changes;
        this.join = join;
        this.lock = lock;
        this.tx = new TransactionTemplate(transactions);
        this.clock = clock;
        this.events = events;
    }

    /**
     * What the panel loads: every original file of the film, its editions, and the suggested arrangement.
     *
     * @param filmId the film
     * @return the files, editions and suggestion
     * @throws NotFoundException when there is no such film
     */
    @Transactional(readOnly = true)
    public EditionsView view(Long filmId) {
        Film film = films.findById(filmId).orElseThrow(() -> new NotFoundException("No film " + filmId));
        List<Edition> all = film.getEditions();
        Long currentDefault = currentDefault(film);
        List<EditionFileDto> fileDtos = new ArrayList<>();
        List<SuggestFile> suggestFiles = new ArrayList<>();
        for (Edition edition : all) {
            for (MediaFile file : edition.originalParts()) {
                fileDtos.add(new EditionFileDto(file.getId(), fileName(file.getPath()), file.getDurationMs(),
                    file.getWidth(), file.getHeight(), file.getVideoCodec(), file.getSizeBytes(),
                    file.getPresence().name(), edition.getId(), file.getPartNumber(),
                    file.getModifiedAt()));
                suggestFiles.add(new SuggestFile(file.getId(), file.getPath(), file.getDurationMs(), edition.getId(),
                    edition.getName(), file.getPartNumber()));
            }
        }
        List<EditionRefDto> refs = all.stream()
            .map(e -> new EditionRefDto(e.getId(), e.getName(), e.getId().equals(currentDefault))).toList();
        Suggestion suggestion = EditionSuggester.suggest(film.getTitle(), film.isEditionsConfirmed(), currentDefault,
            suggestFiles);
        List<ArrangedEdition> arranged = suggestion.editions().stream()
            .map(g -> new ArrangedEdition(g.editionId(), g.name(),
                g.files().stream().map(s -> new ArrangedFile(s.fileId(), s.part())).toList())).toList();
        return new EditionsView(fileDtos, refs,
            new SuggestionDto(suggestion.reason(), arranged, suggestion.notThisFilm(), suggestion.defaultName()));
    }

    /**
     * Saves the owner's arrangement of a film's files.
     *
     * @param filmId the film
     * @param request the editions the film ends up with and the files that are not this film
     * @return the film and the new films created for the files marked Not this film
     * @throws ConflictException when a scan, an import or a match holds the library lock
     * @throws NotFoundException when there is no such film
     * @throws FieldErrorsException when the arrangement breaks a rule
     * @throws BadRequestException when the request names an edition that is not the film's, or names one twice
     */
    public SaveResult save(Long filmId, SaveRequest request) {
        return locked(() -> {
            SaveResult result = tx.execute(status -> arrange(filmId, request));
            // After the commit (a refused or failed save never gets here): the search index and anything cached on
            // library state must see the new films and editions.
            events.publishEvent(new LibraryChanged());
            events.publishEvent(new EditionsArranged());
            return result;
        });
    }

    private SaveResult arrange(Long filmId, SaveRequest request) {
        Film film = films.findById(filmId).orElseThrow(() -> new NotFoundException("No film " + filmId));
        Map<Long, MediaFile> originals = new LinkedHashMap<>();
        Map<Long, List<Long>> filesBefore = new HashMap<>();
        Map<Long, Long> editionOfFile = new HashMap<>();
        Map<Long, Long> timelineMs = new HashMap<>();
        Set<Long> leavingAudio = new HashSet<>();
        Set<String> leavingSubtitles = new HashSet<>();
        Map<Long, StateCarry.Old> olds = new LinkedHashMap<>(); // by edition, with no user's state
        for (Edition edition : film.getEditions()) {
            List<Long> ids = new ArrayList<>();
            List<Long> durations = new ArrayList<>();
            for (MediaFile file : edition.originalParts()) {
                originals.put(file.getId(), file);
                editionOfFile.put(file.getId(), edition.getId());
                timelineMs.put(file.getId(), file.timelineDurationMs());
                ids.add(file.getId());
                durations.add(file.timelineDurationMs());
            }
            filesBefore.put(edition.getId(), ids);
            olds.put(edition.getId(), new StateCarry.Old(ids, durations, null, edition.getCreditsMarkerMs(),
                edition.getCreditsMarkerSource()));
        }
        List<FieldError> errors = EditionRules.validate(request, originals.keySet());
        if (!errors.isEmpty()) {
            throw new FieldErrorsException(errors);
        }
        Map<Long, List<StateCarry.Old>> oldsByUser = oldsByUser(olds);
        List<Long> notThis = request.notThisFilm() == null ? List.of() : request.notThisFilm();
        Set<Long> kept = keptEditionIds(film, request);
        Set<Long> emptied = new LinkedHashSet<>(filesBefore.keySet());
        emptied.removeAll(kept);
        String title = film.getTitle();
        int editionCount = request.editions().size();

        // Everything new is created first: each bulk update below clears the persistence context.
        List<Long> targets = new ArrayList<>();
        for (EditionRequest edition : request.editions()) {
            targets.add(edition.id() != null ? edition.id() : createEdition(film, edition.name().strip()));
        }
        List<Long> newFilmIds = new ArrayList<>();
        List<Long> newEditionIds = new ArrayList<>();
        for (Long fileId : notThis) {
            originals.get(fileId).getAudioStreams().forEach(a -> leavingAudio.add(a.getId()));
            originals.get(fileId).getSubtitleStreams().forEach(t -> leavingSubtitles.add(String.valueOf(t.getId())));
            Film split = createFilm(originals.get(fileId));
            newFilmIds.add(split.getId());
            newEditionIds.add(createEdition(split, ORIGINAL));
        }

        Map<Long, List<Long>> moves = new LinkedHashMap<>();
        Map<Long, Integer> partOf = new HashMap<>();
        Map<Long, Long> targetOfFile = new HashMap<>();
        Map<Long, List<Long>> newFiles = new HashMap<>();
        for (int i = 0; i < editionCount; i++) {
            for (FileRequest file : request.editions().get(i).files()) {
                partOf.put(file.fileId(), file.part() == null ? 1 : file.part());
                targetOfFile.put(file.fileId(), targets.get(i));
                newFiles.computeIfAbsent(targets.get(i), k -> new ArrayList<>()).add(file.fileId());
                if (!targets.get(i).equals(editionOfFile.get(file.fileId()))) {
                    moves.computeIfAbsent(targets.get(i), k -> new ArrayList<>()).add(file.fileId());
                }
            }
        }
        for (int i = 0; i < notThis.size(); i++) {
            partOf.put(notThis.get(i), 1);
            moves.computeIfAbsent(newEditionIds.get(i), k -> new ArrayList<>()).add(notThis.get(i));
        }
        // The marker is the edition's, so it is carried once, by the files and markers alone: nobody's watching
        // changes it. Each user's state is carried on its own.
        Carry markers = Carry.of(List.copyOf(olds.values()), targetOfFile);
        Map<Long, Carry> byUser = new TreeMap<>();
        oldsByUser.forEach((userId, own) -> byUser.put(userId, Carry.of(own, targetOfFile)));
        moves.forEach((target, ids) -> files.moveToEdition(ids, editions.getReferenceById(target)));

        List<Long> touched = new ArrayList<>(targets);
        touched.addAll(newEditionIds);
        Map<Long, Map<Long, PlaybackState>> rows = EditionJoin.rowsByEdition(states, touched);
        for (int i = 0; i < touched.size(); i++) {
            String name = i < editionCount ? request.editions().get(i).name().strip() : ORIGINAL;
            Long id = touched.get(i);
            List<Long> order = i < editionCount ? StateCarry.inPlayOrder(partOf, newFiles.get(id)) : null;
            // An edition with exactly the files it had, in the order it had them, keeps its state row and marker as
            // they are (a rename, a new default, or nothing changed): folding would reset a watched edition's
            // position.
            boolean changed = i < editionCount && !order.equals(filesBefore.get(id));
            StateCarry.Result marker = changed && !markers.uncarried().contains(id)
                ? markers.land(id, order, timelineMs) : null;
            Map<Long, StateCarry.Result> carried = new HashMap<>();
            byUser.forEach((userId, carry) -> {
                if (changed && !carry.uncarried().contains(id)) {
                    carried.put(userId, carry.land(id, order, timelineMs));
                }
            });
            long runtime = settle(id, name, partOf, filesBefore.get(id), marker);
            settleStates(id, runtime, byUser.keySet(), rows.getOrDefault(id, Map.of()), carried);
        }
        for (Long editionId : emptied) {
            dropRenditions(editionId);
        }
        if (!emptied.isEmpty()) {
            // Every user's state of an emptied edition goes: what of it lives on was carried above.
            states.deleteLegacyByEditionIds(emptied);
            states.deleteByEditionIds(emptied);
            editions.deleteByIds(emptied);
        }

        Long defaultId = defaultEditionId(request, targets);
        FilmPreference preference = preferences.findById(filmId).orElseGet(() -> new FilmPreference(filmId));
        preference.setDefaultEditionId(defaultId);
        preference.setDefaultEditionChosen(true);
        preferences.save(preference);
        List<UserFilmChoice> remembered = choices.findByFilmId(filmId);
        for (UserFilmChoice choice : remembered) {
            if (emptied.contains(choice.getLastEditionId())) {
                choice.setLastEditionId(defaultId);
            }
            if (leavingAudio.contains(choice.getAudioStreamId())) {
                choice.setAudioStreamId(null);
            }
            if (leavingSubtitles.contains(choice.getSubtitle())) {
                choice.setSubtitle(null);
            }
        }
        choices.saveAll(remembered);
        // A remembered stream is the film's, not an edition's: wherever it now sits in a later part of an edition it
        // moves to that edition's new first part.
        for (Long editionId : targets) {
            join.repoint(filmId, editionId, emptied);
        }

        Film settled = films.findById(filmId).orElseThrow();
        settled.setEditionsConfirmed(true);
        films.save(settled);
        report(title, editionCount, notThis.size());
        return new SaveResult(filmId, newFilmIds);
    }

    /** The edition ids the request keeps; each must be one of this film's editions, and named once. */
    private static Set<Long> keptEditionIds(Film film, SaveRequest request) {
        Set<Long> own = new HashSet<>();
        film.getEditions().forEach(e -> own.add(e.getId()));
        Set<Long> kept = new LinkedHashSet<>();
        for (EditionRequest edition : request.editions()) {
            if (edition.id() == null) {
                continue;
            }
            if (!own.contains(edition.id())) {
                throw new BadRequestException("Edition " + edition.id() + " is not an edition of this film");
            }
            if (!kept.add(edition.id())) {
                throw new BadRequestException("Edition " + edition.id() + " is listed twice");
            }
        }
        return kept;
    }

    private Long createEdition(Film film, String name) {
        Edition edition = new Edition();
        edition.setFilm(film);
        edition.setName(name);
        edition.setYear(film.getYear());
        edition.setGroupingSource(GroupingSource.OWNER);
        return editions.saveAndFlush(edition).getId();
    }

    /** A film of its own for a file that is not this film: titled from the file name, unmatched, for Fix match. */
    private Film createFilm(MediaFile file) {
        ParsedName parsed = FileNameParser.parse(file.getPath());
        // The parser always carries a title (as in LibraryIngest).
        String title = parsed.title();
        Film film = new Film();
        film.setTitleAndSort(title.substring(0, Math.min(title.length(), TITLE_MAX)));
        film.setYear(parsed.year());
        film.setAddedAt(file.getAddedAt());
        film.setMatchStatus(MatchStatus.NEEDS_MATCH);
        film.setMatchCandidates("[]");
        return films.saveAndFlush(film);
    }

    /** What the old editions, holding one user's state (or none), hand to the new ones. */
    private record Carry(Map<Long, List<StateCarry.Piece>> pieces, Set<Long> uncarried) {

        static Carry of(List<StateCarry.Old> olds, Map<Long, Long> targetOfFile) {
            return new Carry(StateCarry.split(olds, targetOfFile), StateCarry.uncarried(olds, targetOfFile));
        }

        /** What one new edition ends up with, or null when a file of it has no known duration. */
        StateCarry.Result land(Long editionId, List<Long> order, Map<Long, Long> timelineMs) {
            return StateCarry.land(pieces.getOrDefault(editionId, List.of()), order, timelineMs);
        }
    }

    /** The old editions as each user with a row on any of them had them, read with one query before anything moves. */
    private Map<Long, List<StateCarry.Old>> oldsByUser(Map<Long, StateCarry.Old> olds) {
        Map<Long, Map<Long, PlaybackState>> rows = EditionJoin.rowsByEdition(states, olds.keySet());
        Map<Long, List<StateCarry.Old>> byUser = new TreeMap<>();
        rows.values().forEach(ofEdition -> ofEdition.keySet().forEach(userId -> byUser.computeIfAbsent(userId,
            user -> olds.entrySet().stream()
                .map(e -> e.getValue().withState(EditionJoin.stateOf(rows, e.getKey(), user))).toList())));
        return byUser;
    }

    /**
     * Names the edition, numbers its parts and recomputes its runtime. Its credits marker is the one carried from the
     * old editions ({@link StateCarry}); when nothing can be carried it is cleared if the files changed. Returns the
     * new runtime.
     */
    private long settle(Long editionId, String name, Map<Long, Integer> partOf, List<Long> before,
                        StateCarry.Result marker) {
        Edition edition = editions.findById(editionId).orElseThrow();
        edition.setName(name);
        edition.setGroupingSource(GroupingSource.OWNER);
        for (MediaFile file : edition.getMediaFiles()) {
            Integer part = partOf.get(file.getId());
            if (part != null) {
                file.setPartNumber(part);
            }
        }
        edition.recomputeRuntime();
        if (marker != null) {
            edition.setCreditsMarkerMs(marker.markerMs());
            edition.setCreditsMarkerSource(marker.markerSource());
        } else {
            List<Long> after = edition.originalParts().stream().map(MediaFile::getId).toList();
            if (!after.equals(before == null ? List.of() : before)) {
                edition.setCreditsMarkerMs(null);
                edition.setCreditsMarkerSource(null);
            }
        }
        editions.save(edition);
        return edition.getRuntimeMs();
    }

    /**
     * Writes each user's state of one edition: the one carried to it, or, when nothing can be carried for that user
     * (the same files, or a file of no known duration), the one it has, its resume position clamped to the new runtime.
     * A row first written while the save ran (its user is not among {@code userIds}) is clamped too.
     */
    private void settleStates(Long editionId, long runtime, Set<Long> userIds, Map<Long, PlaybackState> rows,
                              Map<Long, StateCarry.Result> carried) {
        Set<Long> everyone = new TreeSet<>(userIds);
        everyone.addAll(rows.keySet());
        for (Long userId : everyone) {
            PlaybackState row = rows.get(userId);
            StateCarry.Result landed = carried.get(userId);
            if (landed == null) {
                if (row != null) {
                    clamp(row, runtime);
                }
                continue;
            }
            State state = landed.state();
            if (state != null) {
                states.save(EditionJoin.apply(row != null ? row : new PlaybackState(userId, editionId), state));
            } else if (row != null) {
                states.deleteById(new PlaybackState.Key(userId, editionId));
            }
        }
    }

    private void clamp(PlaybackState state, long runtimeMs) {
        if (runtimeMs > 0 && state.getPositionMs() > runtimeMs) {
            state.setPositionMs(runtimeMs);
            states.save(state);
        }
    }

    /** An emptied edition may still hold pre-made renditions of its old file: they go before it does. */
    private void dropRenditions(Long editionId) {
        Edition edition = editions.findById(editionId).orElseThrow();
        if (!edition.getMediaFiles().isEmpty()) {
            edition.getMediaFiles().clear();
            editions.saveAndFlush(edition);
        }
    }

    private static Long defaultEditionId(SaveRequest request, List<Long> targets) {
        EditionRequest chosen = request.editions().stream().filter(EditionRequest::isDefault).findFirst()
            .orElseThrow(() -> new IllegalStateException("Validation guarantees one default edition"));
        return targets.get(request.editions().indexOf(chosen));
    }

    private void report(String title, int editionCount, int movedOut) {
        String editionsText = editionCount + (editionCount == 1 ? " edition" : " editions");
        String summary = movedOut == 0
            ? "You arranged \"" + title + "\" into " + editionsText + " with Edit editions"
            : "You moved " + movedOut + (movedOut == 1 ? " file" : " files") + " out of \"" + title
                + "\" and arranged it into " + editionsText + " with Edit editions";
        changes.save(new GroupingChange(clock.instant(), movedOut == 0 ? GroupingChange.JOIN : GroupingChange.SPLIT,
            summary.substring(0, Math.min(summary.length(), SUMMARY_MAX))));
    }

    /** The edition the film opens on: the stored default while it is there, else the scan's pick. */
    private Long currentDefault(Film film) {
        Long stored = preferences.findById(film.getId()).map(FilmPreference::getDefaultEditionId).orElse(null);
        return DefaultEdition.current(film.getEditions(), stored).map(Edition::getId).orElse(null);
    }

    private static String fileName(String path) {
        return path.substring(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
    }

    private <T> T locked(Supplier<T> work) {
        if (!lock.tryAcquire(LibraryLock.EDIT)) {
            throw new ConflictException(lock.busyText());
        }
        try {
            return work.get();
        } finally {
            lock.release();
        }
    }
}
