package gregochr.cinefilm.library;

import static gregochr.cinefilm.TestData.MIN;
import static gregochr.cinefilm.TestData.NOW;
import static gregochr.cinefilm.TestData.edition;
import static gregochr.cinefilm.TestData.file;
import static gregochr.cinefilm.TestData.film;
import static gregochr.cinefilm.TestData.key;
import static gregochr.cinefilm.TestData.state;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import gregochr.cinefilm.ApiTestBase;
import gregochr.cinefilm.auth.AppUser;
import gregochr.cinefilm.auth.Role;
import gregochr.cinefilm.config.BadRequestException;
import gregochr.cinefilm.config.ConflictException;
import gregochr.cinefilm.config.FieldError;
import gregochr.cinefilm.config.FieldErrorsException;
import gregochr.cinefilm.config.NotFoundException;
import gregochr.cinefilm.film.CreditsMarkerSource;
import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.film.EditionRepository;
import gregochr.cinefilm.film.Film;
import gregochr.cinefilm.film.FilmPreference;
import gregochr.cinefilm.film.GroupingChange;
import gregochr.cinefilm.film.GroupingChangeRepository;
import gregochr.cinefilm.film.GroupingChanges;
import gregochr.cinefilm.film.GroupingSource;
import gregochr.cinefilm.film.MatchStatus;
import gregochr.cinefilm.film.MediaFile;
import gregochr.cinefilm.film.MediaKind;
import gregochr.cinefilm.film.UserFilmChoice;
import gregochr.cinefilm.library.AdminDtos.AttentionItem;
import gregochr.cinefilm.library.EditionDtos.EditionRequest;
import gregochr.cinefilm.library.EditionDtos.EditionsView;
import gregochr.cinefilm.library.EditionDtos.FileRequest;
import gregochr.cinefilm.library.EditionDtos.SaveRequest;
import gregochr.cinefilm.library.EditionDtos.SaveResult;
import gregochr.cinefilm.playback.PlaybackState;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;

/** Edit editions over real repositories: what the panel loads and what a save does to the library. */
class EditionArrangerTest extends ApiTestBase {

    private static final String PT1 = "Towers/The Two Towers {edition-Extended Edition} - pt1.m4v";
    private static final String PT2 = "Towers/The Two Towers {edition-Extended Edition} - pt2.m4v";
    private static final String THEATRICAL = "Towers/The Two Towers {edition-Theatrical Cut}.m4v";

    private static final Instant PT1_MODIFIED = NOW.minus(Duration.ofDays(30));

    @Autowired
    private EditionArranger arranger;

    @Autowired
    private EditionRepository editions;

    @Autowired
    private GroupingChangeRepository groupingChanges;

    @Autowired
    private AdminService admin;

    @Autowired
    private LibraryLock lock;

    @AfterEach
    void releaseTheLock() {
        lock.release();
    }

    /** pt1 and pt2 each in an edition of their own (as the scan leaves them when it cannot tell) and the theatrical. */
    private Film towers() {
        Film film = film(null, "The Two Towers", 2002, NOW);
        file(edition(film, null, "Original", 114 * MIN, 5 * MIN), PT1).setModifiedAt(PT1_MODIFIED);
        file(edition(film, null, "Original", 121 * MIN, null), PT2);
        file(edition(film, null, "Original", 179 * MIN, 160 * MIN), THEATRICAL);
        return save(film);
    }

    private static Long editionId(Film film, int index) {
        return film.getEditions().get(index).getId();
    }

    private static Long fileId(Film film, int edition) {
        return film.getEditions().get(edition).getMediaFiles().get(0).getId();
    }

    private static FileRequest f(Long fileId, Integer part) {
        return new FileRequest(fileId, part);
    }

    private static EditionRequest ed(Long id, String name, boolean isDefault, FileRequest... files) {
        return new EditionRequest(id, name, isDefault, List.of(files));
    }

    private SaveRequest typical(Film film) {
        return new SaveRequest(List.of(
            ed(editionId(film, 0), "Extended Edition", false, f(fileId(film, 0), 1), f(fileId(film, 1), 2)),
            ed(editionId(film, 2), "Theatrical Cut", true, f(fileId(film, 2), null))), List.of());
    }

    // ---- what the panel loads ----

    @Test
    void theViewListsEveryFileWithItsFactsTheEditionsAndTheSuggestion() {
        Film film = towers();

        EditionsView view = arranger.view(film.getId());

        assertThat(view.files()).hasSize(3);
        assertThat(view.files().get(0)).isEqualTo(new EditionDtos.EditionFileDto(fileId(film, 0),
            "The Two Towers {edition-Extended Edition} - pt1.m4v", 114 * MIN, 1920, 1080, "HEVC", null, "PRESENT",
            editionId(film, 0), 1, PT1_MODIFIED));
        assertThat(view.files().get(1).modifiedAt()).as("a file with no known time stays null").isNull();
        assertThat(view.editions()).extracting(EditionDtos.EditionRefDto::isDefault)
            .as("the scan's pick (the first Original) until the owner chooses").containsExactly(true, false, false);
        assertThat(view.suggestion().reason()).isEqualTo("From the edition tags and part numbers");
        assertThat(view.suggestion().editions()).extracting(EditionDtos.ArrangedEdition::name)
            .containsExactly("Extended Edition", "Theatrical Cut");
        assertThat(view.suggestion().editions().get(0).id()).isEqualTo(editionId(film, 0));
        assertThat(view.suggestion().editions().get(0).files()).containsExactly(
            new EditionDtos.ArrangedFile(fileId(film, 0), 1), new EditionDtos.ArrangedFile(fileId(film, 1), 2));
        assertThat(view.suggestion().defaultName()).isEqualTo("Extended Edition");
    }

    @Test
    void theStoredDefaultIsTheCurrentDefaultWhileItExists() {
        Film film = towers();
        FilmPreference preference = new FilmPreference(film.getId());
        preference.setDefaultEditionId(editionId(film, 2));
        preferences.save(preference);

        EditionsView view = arranger.view(film.getId());

        assertThat(view.editions()).extracting(EditionDtos.EditionRefDto::isDefault)
            .containsExactly(false, false, true);
        assertThat(view.suggestion().defaultName()).isEqualTo("Theatrical Cut");
    }

    @Test
    void aStoredDefaultThatIsGoneFallsBackToTheScansPick() {
        Film film = towers();
        FilmPreference preference = new FilmPreference(film.getId());
        preference.setDefaultEditionId(-5L);
        preferences.save(preference);

        assertThat(arranger.view(film.getId()).editions()).extracting(EditionDtos.EditionRefDto::isDefault)
            .containsExactly(true, false, false);
    }

    @Test
    void aFilmTheOwnerSettledIsShownAsArranged() {
        Film film = towers();
        film.setEditionsConfirmed(true);
        films.save(film);

        EditionsView view = arranger.view(film.getId());

        assertThat(view.suggestion().reason()).isEqualTo("As you last arranged it");
        assertThat(view.suggestion().editions()).extracting(EditionDtos.ArrangedEdition::name)
            .containsExactly("Original", "Original", "Original");
    }

    @Test
    void aFilmWithoutFilesHasAnEmptyView() {
        Film film = save(film(null, "Empty", 2000, NOW));

        EditionsView view = arranger.view(film.getId());

        assertThat(view.files()).isEmpty();
        assertThat(view.editions()).isEmpty();
        assertThat(view.suggestion().editions()).isEmpty();
    }

    @Test
    void theViewOfAnUnknownFilmIsNotFound() {
        assertThatThrownBy(() -> arranger.view(9999L)).isInstanceOf(NotFoundException.class)
            .hasMessage("No film 9999");
    }

    // ---- saving ----

    @Test
    void savingJoinsThePartsKeepsTheOtherEditionAndRecordsTheOwnersChoices() {
        Film film = towers();
        Long extended = editionId(film, 0);
        Long absorbed = editionId(film, 1);
        Long theatrical = editionId(film, 2);
        Long part2 = fileId(film, 1);
        saveState(state(film.getEditions().get(0), 20 * MIN, false, NOW, null));
        saveState(state(film.getEditions().get(1), 10 * MIN, false, NOW, null));
        saveState(state(film.getEditions().get(2), 0, true, NOW, NOW));

        SaveResult result = arranger.save(film.getId(), typical(film));

        assertThat(result).isEqualTo(new SaveResult(film.getId(), List.of()));
        Film saved = films.findById(film.getId()).orElseThrow();
        assertThat(saved.isEditionsConfirmed()).isTrue();
        assertThat(saved.getEditions()).extracting(Edition::getId).containsExactly(extended, theatrical);
        Edition joined = saved.getEditions().get(0);
        assertThat(joined.getName()).isEqualTo("Extended Edition");
        assertThat(joined.getGroupingSource()).isEqualTo(GroupingSource.OWNER);
        assertThat(joined.originalParts()).extracting(MediaFile::getId).contains(part2).hasSize(2);
        assertThat(joined.originalParts()).extracting(MediaFile::getPartNumber).containsExactly(1, 2);
        assertThat(joined.getRuntimeMs()).isEqualTo(235 * MIN);
        assertThat(joined.getCreditsMarkerMs()).as("a time on the old timeline").isNull();
        assertThat(joined.getCreditsMarkerSource()).as("cleared with the marker").isNull();
        Edition other = saved.getEditions().get(1);
        assertThat(other.getName()).isEqualTo("Theatrical Cut");
        assertThat(other.getCreditsMarkerMs()).as("its files did not change").isEqualTo(160 * MIN);
        assertThat(other.getCreditsMarkerSource()).isEqualTo(CreditsMarkerSource.AUTO);
        assertThat(other.originalParts().get(0).getPartNumber()).isEqualTo(1);
        assertThat(states.findById(key(extended))).get().extracting(PlaybackState::getPositionMs).isEqualTo(20 * MIN);
        assertThat(states.findById(key(theatrical))).get().extracting(PlaybackState::isWatched).isEqualTo(true);
        assertThat(states.findById(key(absorbed))).as("an edition left with no files goes with its state").isEmpty();
        assertThat(editions.findById(absorbed)).isEmpty();
        FilmPreference preference = preferences.findById(film.getId()).orElseThrow();
        assertThat(preference.getDefaultEditionId()).isEqualTo(theatrical);
        assertThat(preference.isDefaultEditionChosen()).isTrue();
        assertThat(lock.holder()).isNull();
        assertThat(GroupingChanges.all(groupingChanges)).singleElement().satisfies(change -> {
            assertThat(change.getKind()).isEqualTo(GroupingChange.JOIN);
            assertThat(change.getSummary())
                .isEqualTo("You arranged \"The Two Towers\" into 2 editions with Edit editions");
            assertThat(change.getHappenedAt()).isEqualTo(NOW);
        });
    }

    @Test
    void aRenamedEditionKeepsItsResumePositionAndWatchedState() {
        Film built = film(null, "Heat", 1995, NOW);
        file(edition(built, null, "Original", 170 * MIN, null), "Heat.m4v");
        Film film = save(built);
        Long id = editionId(film, 0);
        saveState(state(film.getEditions().get(0), 90 * MIN, false, NOW, null));

        arranger.save(film.getId(), new SaveRequest(List.of(ed(id, "  Director's Cut ", true,
            f(fileId(film, 0), null))), null));

        Edition renamed = editions.findById(id).orElseThrow();
        assertThat(renamed.getName()).isEqualTo("Director's Cut");
        assertThat(states.findById(key(id))).get().satisfies(state -> {
            assertThat(state.getPositionMs()).isEqualTo(90 * MIN);
            assertThat(state.isWatched()).isFalse();
        });
    }

    @Test
    void aFileNotThisFilmBecomesAnUnmatchedFilmAndTheKeptFileKeepsItsResumePosition() {
        Film built = film(null, "Rocky IV", 1985, NOW);
        built.setTmdbId(1001L);
        Edition both = edition(built, null, "Original", 91 * MIN, null);
        file(both, "Rocky IV.m4v");
        MediaFile intruder = file(both, "Rocky V (1990).m4v");
        intruder.setPartNumber(2);
        intruder.setDurationMs(104 * MIN);
        Film film = save(built);
        Long id = editionId(film, 0);
        Long rocky = film.getEditions().get(0).originalParts().get(0).getId();
        Long rockyV = film.getEditions().get(0).originalParts().get(1).getId();
        saveState(state(film.getEditions().get(0), 60 * MIN, false, NOW, null));

        SaveResult result = arranger.save(film.getId(), new SaveRequest(
            List.of(ed(id, "Original", true, f(rocky, null))), List.of(rockyV)));

        assertThat(editions.findById(id).orElseThrow().getRuntimeMs()).isEqualTo(91 * MIN);
        assertThat(states.findById(key(id))).get().extracting(PlaybackState::getPositionMs).isEqualTo(60 * MIN);
        assertThat(result.newFilmIds()).hasSize(1);
        Film split = films.findById(result.newFilmIds().get(0)).orElseThrow();
        assertThat(split.getMatchStatus()).isEqualTo(MatchStatus.NEEDS_MATCH);
        assertThat(split.getTitle()).isEqualTo("Rocky V");
        assertThat(split.getYear()).isEqualTo(1990);
        assertThat(split.getMatchCandidates()).isEqualTo("[]");
        assertThat(split.isEditionsConfirmed()).isFalse();
        assertThat(split.getEditions()).singleElement().satisfies(edition -> {
            assertThat(edition.getName()).isEqualTo("Original");
            assertThat(edition.getGroupingSource()).isEqualTo(GroupingSource.OWNER);
            assertThat(edition.getRuntimeMs()).isEqualTo(104 * MIN);
            assertThat(edition.originalParts()).singleElement().satisfies(file -> {
                assertThat(file.getId()).as("the file keeps its id").isEqualTo(rockyV);
                assertThat(file.getPartNumber()).isEqualTo(1);
            });
            assertThat(states.findById(key(edition.getId()))).isEmpty();
        });
        assertThat(admin.attention().items()).filteredOn(i -> i.kind().equals("needs-match"))
            .extracting(AttentionItem::filmId).containsExactly(split.getId());
        assertThat(GroupingChanges.all(groupingChanges)).singleElement().satisfies(change -> {
            assertThat(change.getKind()).isEqualTo(GroupingChange.SPLIT);
            assertThat(change.getSummary()).isEqualTo(
                "You moved 1 file out of \"Rocky IV\" and arranged it into 1 edition with Edit editions");
        });
    }

    @Test
    void aNewEditionStartsFreshAndTheEditionItReplacesIsDeleted() {
        Film film = towers();
        Long first = editionId(film, 0);
        Long second = editionId(film, 1);
        saveState(state(film.getEditions().get(0), 20 * MIN, false, NOW, null));

        arranger.save(film.getId(), new SaveRequest(List.of(
            ed(first, "Original", true, f(fileId(film, 0), null)),
            ed(null, "Second Copy", false, f(fileId(film, 1), null)),
            ed(editionId(film, 2), "Theatrical Cut", false, f(fileId(film, 2), null))), List.of()));

        Film saved = films.findById(film.getId()).orElseThrow();
        assertThat(saved.getEditions()).extracting(Edition::getName)
            .containsExactlyInAnyOrder("Original", "Second Copy", "Theatrical Cut");
        Edition created = saved.getEditions().stream().filter(e -> e.getName().equals("Second Copy")).findFirst()
            .orElseThrow();
        assertThat(created.getId()).isNotEqualTo(second);
        assertThat(created.getGroupingSource()).isEqualTo(GroupingSource.OWNER);
        assertThat(created.getRuntimeMs()).isEqualTo(121 * MIN);
        assertThat(states.findById(key(created.getId()))).as("a new edition has no history").isEmpty();
        assertThat(editions.findById(second)).isEmpty();
        assertThat(states.findById(key(second))).isEmpty();
        assertThat(states.findById(key(first))).isPresent();
    }

    @Test
    void anEmptiedEditionTakesItsRenditionsAndTheRememberedChoicesFollowTheDefault() {
        Film built = film(null, "Heat", 1995, NOW);
        file(edition(built, null, "Original", 170 * MIN, null), "Heat - pt1.m4v");
        Edition b = edition(built, null, "Original 2", 170 * MIN, null);
        file(b, "Heat - pt2.m4v");
        MediaFile rendition = file(b, "Heat - pt2 - 720.m4v");
        rendition.setKind(MediaKind.PREMADE_720);
        Film film = save(built);
        Long first = editionId(film, 0);
        Long emptied = editionId(film, 1);
        MediaFile pt2 = film.getEditions().get(1).originalParts().get(0);
        Long streamInPart2 = pt2.getAudioStreams().get(0).getId();
        Long streamInPart1 = film.getEditions().get(0).originalParts().get(0).getAudioStreams().get(0).getId();
        FilmPreference preference = new FilmPreference(film.getId());
        preference.setDefaultEditionId(emptied);
        preferences.save(preference);
        UserFilmChoice own = ownerChoice(film.getId());
        own.setLastEditionId(emptied);
        own.setAudioStreamId(streamInPart2);
        choices.save(own);
        Long viewer = createViewer();
        UserFilmChoice theirs = new UserFilmChoice(viewer, film.getId());
        theirs.setLastEditionId(emptied);
        theirs.setAudioStreamId(streamInPart2);
        choices.save(theirs);
        saveState(state(film.getEditions().get(1), 5 * MIN, false, NOW, null));

        arranger.save(film.getId(), new SaveRequest(List.of(ed(first, "Heat", true,
            f(film.getEditions().get(0).originalParts().get(0).getId(), 1), f(pt2.getId(), 2))), List.of()));

        assertThat(editions.findById(emptied)).isEmpty();
        assertThat(states.findById(key(emptied))).isEmpty();
        assertThat(preferences.findById(film.getId()).orElseThrow().getDefaultEditionId()).isEqualTo(first);
        for (UserFilmChoice after : choices.findByFilmId(film.getId())) {
            assertThat(after.getLastEditionId()).isEqualTo(first);
            assertThat(after.getAudioStreamId()).as("part 2's stream becomes part 1's").isEqualTo(streamInPart1);
        }
        assertThat(choices.findByFilmId(film.getId())).extracting(UserFilmChoice::getUserId)
            .containsExactlyInAnyOrder(AppUser.OWNER_ID, viewer);
    }

    @Test
    void aFilmWithoutRememberedChoicesGetsThemFromTheSave() {
        Film built = film(null, "Heat", 1995, NOW);
        file(edition(built, null, "Original", 170 * MIN, null), "Heat.m4v");
        Film film = save(built);
        assertThat(preferences.findById(film.getId())).isEmpty();

        arranger.save(film.getId(), new SaveRequest(List.of(ed(editionId(film, 0), "Original", true,
            f(fileId(film, 0), 1))), List.of()));

        FilmPreference preference = preferences.findById(film.getId()).orElseThrow();
        assertThat(preference.getDefaultEditionId()).isEqualTo(editionId(film, 0));
        assertThat(preference.isDefaultEditionChosen()).isTrue();
        assertThat(choices.findByFilmId(film.getId())).isEmpty();
    }

    @Test
    void aSaveDuringAScanIs409AndChangesNothing() {
        Film film = towers();
        lock.tryAcquire(LibraryLock.SCAN);

        assertThatThrownBy(() -> arranger.save(film.getId(), typical(film))).isInstanceOf(ConflictException.class)
            .hasMessage("A scan is running");

        assertThat(lock.holder()).as("the scan keeps its lock").isEqualTo(LibraryLock.SCAN);
        assertThat(films.findById(film.getId()).orElseThrow().getEditions()).hasSize(3);
    }

    @Test
    void aBrokenArrangementIs400WithFieldErrorsAndChangesNothing() {
        Film film = towers();
        SaveRequest broken = new SaveRequest(List.of(
            ed(editionId(film, 0), "Extended Edition", false, f(fileId(film, 0), 1), f(fileId(film, 1), 3)),
            ed(editionId(film, 2), "Theatrical Cut", true, f(fileId(film, 2), null))), List.of());

        assertThatThrownBy(() -> arranger.save(film.getId(), broken)).isInstanceOfSatisfying(
            FieldErrorsException.class, e -> assertThat(e.errors()).containsExactly(
                new FieldError("editions[0].parts", "Parts 1 and 3 — part 2 is missing.")));

        assertThat(films.findById(film.getId()).orElseThrow().getEditions()).hasSize(3);
        assertThat(films.findById(film.getId()).orElseThrow().isEditionsConfirmed()).isFalse();
        assertThat(lock.holder()).isNull();
    }

    @Test
    void anEditionThatIsNotTheFilmsOrIsListedTwiceIs400() {
        Film film = towers();
        Long stranger = editionId(towers(), 0);
        SaveRequest foreign = new SaveRequest(List.of(
            ed(stranger, "Extended Edition", true, f(fileId(film, 0), 1), f(fileId(film, 1), 2)),
            ed(editionId(film, 2), "Theatrical Cut", false, f(fileId(film, 2), null))), List.of());
        SaveRequest twice = new SaveRequest(List.of(
            ed(editionId(film, 0), "A", true, f(fileId(film, 0), 1), f(fileId(film, 1), 2)),
            ed(editionId(film, 0), "B", false, f(fileId(film, 2), null))), List.of());

        assertThatThrownBy(() -> arranger.save(film.getId(), foreign)).isInstanceOf(BadRequestException.class)
            .hasMessage("Edition " + stranger + " is not an edition of this film");
        assertThatThrownBy(() -> arranger.save(film.getId(), twice)).isInstanceOf(BadRequestException.class)
            .hasMessage("Edition " + editionId(film, 0) + " is listed twice");
    }

    @Test
    void savingAnUnknownFilmIs404AndReleasesTheLock() {
        assertThatThrownBy(() -> arranger.save(9999L, new SaveRequest(List.of(), List.of())))
            .isInstanceOf(NotFoundException.class).hasMessage("No film 9999");
        assertThat(lock.holder()).isNull();
    }

    @Test
    void severalFilesCanLeaveAtOnceAndAKeptEditionKeepsItsRenditions() {
        Film built = film(null, "Heat", 1995, NOW);
        Edition only = edition(built, null, "Original", 170 * MIN, null);
        file(only, "Heat.m4v");
        file(only, "Heat (1995).m4v").setPartNumber(2);
        file(only, "Heat - HD.m4v").setPartNumber(3);
        MediaFile rendition = file(only, "Heat-720.m4v");
        rendition.setKind(MediaKind.PREMADE_720);
        Film film = save(built);
        List<MediaFile> parts = film.getEditions().get(0).originalParts();

        SaveResult result = arranger.save(film.getId(), new SaveRequest(
            List.of(ed(editionId(film, 0), "Original", true, f(parts.get(0).getId(), null))),
            List.of(parts.get(1).getId(), parts.get(2).getId())));

        assertThat(result.newFilmIds()).hasSize(2);
        assertThat(GroupingChanges.all(groupingChanges)).singleElement().extracting(
            GroupingChange::getSummary).isEqualTo(
            "You moved 2 files out of \"Heat\" and arranged it into 1 edition with Edit editions");
        assertThat(editions.findById(editionId(film, 0)).orElseThrow().getMediaFiles()).hasSize(2);
    }

    @Test
    void aResumePositionIsLeftAloneWhenTheRuntimeIsUnknown() {
        Film built = film(null, "Heat", 1995, NOW);
        MediaFile unknown = file(edition(built, null, "Original", 0, null), "Heat.m4v");
        unknown.setDurationMs(null);
        Film film = save(built);
        saveState(state(film.getEditions().get(0), 5 * MIN, false, NOW, null));

        arranger.save(film.getId(), new SaveRequest(List.of(ed(editionId(film, 0), "Original", true,
            f(fileId(film, 0), null))), List.of()));

        assertThat(states.findById(key(editionId(film, 0)))).get().extracting(PlaybackState::getPositionMs)
            .isEqualTo(5 * MIN);
    }

    /** pt1 and pt2 each alone in an edition, as the scan leaves them; pt1 114 min, pt2 121 min. */
    private Film twoParts() {
        Film built = film(null, "The Two Towers", 2002, NOW);
        file(edition(built, null, "Original", 114 * MIN, null), PT1);
        file(edition(built, null, "Original", 121 * MIN, 100 * MIN), PT2);
        return save(built);
    }

    private SaveRequest joined(Film film) {
        return new SaveRequest(List.of(ed(editionId(film, 0), "Extended Edition", true,
            f(fileId(film, 0), 1), f(fileId(film, 1), 2))), List.of());
    }

    @Test
    void joiningTwoEditionsPlacesTheResumePositionOfPart2AfterPart1() {
        Film film = twoParts();
        saveState(state(film.getEditions().get(0), 0, false, NOW.minusSeconds(3600), null));
        saveState(state(film.getEditions().get(1), 5 * MIN, false, NOW, null));

        arranger.save(film.getId(), joined(film));

        assertThat(states.findById(key(editionId(film, 0)))).get().satisfies(state -> {
            assertThat(state.getPositionMs()).as("partStart + 5 min").isEqualTo(114 * MIN + 5 * MIN);
            assertThat(state.isWatched()).isFalse();
            assertThat(state.getLastPlayedAt()).isEqualTo(NOW);
        });
        assertThat(states.findById(key(editionId(film, 1)))).isEmpty();
    }

    @Test
    void joiningMergesWatchedByTheEditionHoldingTheLastPart() {
        Film both = twoParts();
        saveState(state(both.getEditions().get(0), 0, true, NOW.minusSeconds(60), NOW.minusSeconds(60)));
        saveState(state(both.getEditions().get(1), 0, true, NOW, NOW));
        Film first = twoParts();
        saveState(state(first.getEditions().get(0), 0, true, NOW, NOW));

        arranger.save(both.getId(), joined(both));
        arranger.save(first.getId(), joined(first));

        assertThat(states.findById(key(editionId(both, 0)))).get().extracting(PlaybackState::isWatched)
            .isEqualTo(true);
        assertThat(states.findById(key(editionId(first, 0)))).get().satisfies(state -> {
            assertThat(state.isWatched()).as("only part 1 was watched").isFalse();
            assertThat(state.getPositionMs()).as("resume at the start of part 2").isEqualTo(114 * MIN);
        });
    }

    @Test
    void aCreditsMarkerInPart2IsShiftedByPart1() {
        Film film = twoParts();

        arranger.save(film.getId(), joined(film));

        Edition joined = editions.findById(editionId(film, 0)).orElseThrow();
        assertThat(joined.getCreditsMarkerMs()).isEqualTo(114 * MIN + 100 * MIN);
        assertThat(joined.getCreditsMarkerSource()).isEqualTo(CreditsMarkerSource.AUTO);
    }

    @Test
    void splittingOneEditionRelocatesItsStateAndMarkerToTheEditionHoldingThatPart() {
        Film built = film(null, "The Two Towers", 2002, NOW);
        Edition whole = edition(built, null, "Extended", 235 * MIN, 200 * MIN);
        whole.setCreditsMarkerSource(CreditsMarkerSource.OWNER);
        file(whole, PT1).setDurationMs(114 * MIN);
        MediaFile second = file(whole, PT2);
        second.setDurationMs(121 * MIN);
        second.setPartNumber(2);
        Film film = save(built);
        saveState(state(film.getEditions().get(0), 150 * MIN, false, NOW, null));
        List<MediaFile> parts = film.getEditions().get(0).originalParts();

        arranger.save(film.getId(), new SaveRequest(List.of(
            ed(editionId(film, 0), "Part One", true, f(parts.get(0).getId(), null)),
            ed(null, "Part Two", false, f(parts.get(1).getId(), null))), List.of()));

        Film saved = films.findById(film.getId()).orElseThrow();
        Edition one = saved.getEditions().stream().filter(e -> e.getName().equals("Part One")).findFirst()
            .orElseThrow();
        Edition two = saved.getEditions().stream().filter(e -> e.getName().equals("Part Two")).findFirst()
            .orElseThrow();
        assertThat(states.findById(key(one.getId()))).as("the position was in part 2").isEmpty();
        assertThat(states.findById(key(two.getId()))).get().extracting(PlaybackState::getPositionMs)
            .isEqualTo(36 * MIN);
        assertThat(one.getCreditsMarkerMs()).isNull();
        assertThat(one.getCreditsMarkerSource()).as("no marker, no source").isNull();
        assertThat(two.getCreditsMarkerMs()).isEqualTo(86 * MIN);
        assertThat(two.getCreditsMarkerSource()).as("the source follows the marker")
            .isEqualTo(CreditsMarkerSource.OWNER);
    }

    @Test
    void anEditionWhoseFilesAllGoToNotThisFilmLosesItsState() {
        Film film = twoParts();
        saveState(state(film.getEditions().get(1), 5 * MIN, false, NOW, null));

        SaveResult result = arranger.save(film.getId(), new SaveRequest(List.of(ed(editionId(film, 0), "Original",
            true, f(fileId(film, 0), null))), List.of(fileId(film, 1))));

        assertThat(states.findById(key(editionId(film, 1)))).isEmpty();
        assertThat(result.newFilmIds()).hasSize(1);
        assertThat(films.findById(result.newFilmIds().get(0)).orElseThrow().getEditions()).singleElement()
            .satisfies(e -> assertThat(states.findById(key(e.getId()))).isEmpty());
    }

    private static MediaFile timed(Edition edition, String path, long minutes, int part) {
        MediaFile file = file(edition, path);
        file.setDurationMs(minutes * MIN);
        file.setPartNumber(part);
        return file;
    }

    @Test
    void swappingThePartNumbersKeepsAResumePositionInItsFile() {
        Film built = film(null, "Heat", 1995, NOW);
        Edition whole = edition(built, null, "Original", 150 * MIN, null);
        timed(whole, "Heat - pt1.m4v", 100, 1);
        timed(whole, "Heat - pt2.m4v", 50, 2);
        Film film = save(built);
        saveState(state(film.getEditions().get(0), 120 * MIN, false, NOW, null));
        List<MediaFile> parts = film.getEditions().get(0).originalParts();

        arranger.save(film.getId(), new SaveRequest(List.of(ed(editionId(film, 0), "Original", true,
            f(parts.get(1).getId(), 1), f(parts.get(0).getId(), 2))), List.of()));

        assertThat(states.findById(key(editionId(film, 0)))).get().extracting(PlaybackState::getPositionMs)
            .as("20 min into the file that now comes first").isEqualTo(20 * MIN);
    }

    @Test
    void filesInterleavedFromTwoEditionsKeepTheirPositionsAndTheLaterPlayWins() {
        Film built = film(null, "Heat", 1995, NOW);
        Edition first = edition(built, null, "Original", 150 * MIN, null);
        timed(first, "Heat - pt1.m4v", 100, 1);
        timed(first, "Heat - pt3.m4v", 50, 2);
        Edition second = edition(built, null, "Original", 80 * MIN, null);
        timed(second, "Heat - pt2.m4v", 80, 1);
        Film film = save(built);
        saveState(state(film.getEditions().get(0), 120 * MIN, false, NOW, null));
        saveState(state(film.getEditions().get(1), 10 * MIN, false, NOW.minusSeconds(60), null));
        List<MediaFile> a = film.getEditions().get(0).originalParts();
        Long b = fileId(film, 1);

        arranger.save(film.getId(), new SaveRequest(List.of(ed(editionId(film, 0), "Original", true,
            f(a.get(0).getId(), 1), f(b, 2), f(a.get(1).getId(), 3))), List.of()));

        assertThat(states.findById(key(editionId(film, 0)))).get().extracting(PlaybackState::getPositionMs)
            .as("the third file now starts at 180 min").isEqualTo(200 * MIN);
        assertThat(states.findById(key(editionId(film, 1)))).isEmpty();
    }

    @Test
    void aCreditsMarkerInAMovedFileFollowsItToThePartStartOfTheLastPart() {
        Film built = film(null, "Heat", 1995, NOW);
        timed(edition(built, null, "Original", 100 * MIN, null), "Heat - pt1.m4v", 100, 1);
        Edition last = edition(built, null, "Original", 80 * MIN, 70 * MIN);
        last.setCreditsMarkerSource(CreditsMarkerSource.PLEX);
        timed(last, "Heat - pt2.m4v", 80, 1);
        Film film = save(built);

        arranger.save(film.getId(), new SaveRequest(List.of(ed(editionId(film, 0), "Original", true,
            f(fileId(film, 0), 1), f(fileId(film, 1), 2))), List.of()));

        Edition joined = editions.findById(editionId(film, 0)).orElseThrow();
        assertThat(joined.getCreditsMarkerMs()).isEqualTo(170 * MIN);
        assertThat(joined.getCreditsMarkerSource()).as("the source follows the marker")
            .isEqualTo(CreditsMarkerSource.PLEX);
    }

    @Test
    void aResumePositionOnTheJoinBetweenTwoPartsSurvivesAnUnchangedSave() {
        Film built = film(null, "Heat", 1995, NOW);
        Edition whole = edition(built, null, "Original", 150 * MIN, null);
        timed(whole, "Heat - pt1.m4v", 100, 1);
        timed(whole, "Heat - pt2.m4v", 50, 2);
        Film film = save(built);
        saveState(state(film.getEditions().get(0), 100 * MIN, false, NOW, null));
        List<MediaFile> parts = film.getEditions().get(0).originalParts();

        arranger.save(film.getId(), new SaveRequest(List.of(ed(editionId(film, 0), "Original", true,
            f(parts.get(0).getId(), 1), f(parts.get(1).getId(), 2))), List.of()));

        assertThat(states.findById(key(editionId(film, 0)))).get().extracting(PlaybackState::getPositionMs)
            .isEqualTo(100 * MIN);
    }

    private PlaybackState viewers(Long userId, Long editionId, long positionMs, boolean hidden) {
        PlaybackState state = new PlaybackState(userId, editionId);
        state.setPositionMs(positionMs);
        state.setLastPlayedAt(NOW.minusSeconds(60));
        state.setHiddenFromContinueWatching(hidden);
        state.setHiddenAt(hidden ? NOW : null);
        return saveState(state);
    }

    @Test
    void eachUsersResumePositionIsCarriedIntoTheArrangementOnItsOwn() {
        Film film = twoParts();
        Long viewer = createViewer();
        saveState(state(film.getEditions().get(1), 5 * MIN, false, NOW, null));
        viewers(viewer, editionId(film, 0), 30 * MIN, true);

        arranger.save(film.getId(), joined(film));

        assertThat(states.findAll()).extracting(PlaybackState::getUserId, PlaybackState::getEditionId,
            PlaybackState::getPositionMs, PlaybackState::isHiddenFromContinueWatching).containsExactlyInAnyOrder(
                org.assertj.core.groups.Tuple.tuple(AppUser.OWNER_ID, editionId(film, 0), 119 * MIN, false),
                org.assertj.core.groups.Tuple.tuple(viewer, editionId(film, 0), 30 * MIN, true));
    }

    @Test
    void eachUsersResumePositionFollowsItsFileWhenAnEditionIsSplitAndTheOtherUserKeepsNone() {
        Film built = film(null, "Heat", 1995, NOW);
        Edition whole = edition(built, null, "Original", 150 * MIN, null);
        timed(whole, "Heat - pt1.m4v", 100, 1);
        timed(whole, "Heat - pt2.m4v", 50, 2);
        Film film = save(built);
        Long viewer = createViewer();
        saveState(state(film.getEditions().get(0), 0, true, NOW, NOW));
        viewers(viewer, editionId(film, 0), 500 * MIN, false);
        List<MediaFile> parts = film.getEditions().get(0).originalParts();

        arranger.save(film.getId(), new SaveRequest(List.of(
            ed(editionId(film, 0), "One", true, f(parts.get(0).getId(), null)),
            ed(null, "Two", false, f(parts.get(1).getId(), null))), List.of()));

        Long two = films.findById(film.getId()).orElseThrow().getEditions().get(1).getId();
        assertThat(states.findAll()).extracting(PlaybackState::getUserId, PlaybackState::getEditionId,
            PlaybackState::getPositionMs, PlaybackState::isWatched).containsExactlyInAnyOrder(
                org.assertj.core.groups.Tuple.tuple(AppUser.OWNER_ID, two, 0L, true),
                org.assertj.core.groups.Tuple.tuple(viewer, two, 50 * MIN, false));
    }

    @Test
    void withAFileOfUnknownDurationEachUsersPositionIsClampedOrKeptOnItsOwn() {
        Film film = partlyUnknown(300);
        Long viewer = createViewer();
        viewers(viewer, editionId(film, 0), 200 * MIN, false);
        Long third = users.saveAndFlush(new AppUser("Another viewer", Role.VIEWER, "{bcrypt}hash", null, false,
            NOW)).getId();
        viewers(third, editionId(film, 0), 40 * MIN, false);

        arrangeAsTwoParts(film);

        assertThat(states.findAll()).extracting(PlaybackState::getUserId, PlaybackState::getPositionMs)
            .containsExactlyInAnyOrder(org.assertj.core.groups.Tuple.tuple(AppUser.OWNER_ID, 100 * MIN),
                org.assertj.core.groups.Tuple.tuple(viewer, 100 * MIN),
                org.assertj.core.groups.Tuple.tuple(third, 40 * MIN));
    }

    /** A = [pt1 100 min, pt2 of no known duration] and B = [pt3 80 min], with the owner's marker at 70 min on B. */
    private Film unknownAndMarked() {
        Film built = film(null, "Heat", 1995, NOW);
        Edition a = edition(built, null, "Original", 100 * MIN, null);
        timed(a, "Heat - pt1.m4v", 100, 1);
        timed(a, "Heat - pt2.m4v", 50, 2).setDurationMs(null);
        Edition b = edition(built, null, "Cut", 80 * MIN, 70 * MIN);
        b.setCreditsMarkerSource(CreditsMarkerSource.OWNER);
        timed(b, "Heat - pt3.m4v", 80, 1);
        return save(built);
    }

    /** Saves B = [pt1, pt3] and A = [pt2]. */
    private void movePartOneInFrontOfPartThree(Film film) {
        List<MediaFile> a = film.getEditions().get(0).originalParts();
        arranger.save(film.getId(), new SaveRequest(List.of(
            ed(editionId(film, 1), "Cut", true, f(a.get(0).getId(), 1), f(fileId(film, 1), 2)),
            ed(editionId(film, 0), "Original", false, f(a.get(1).getId(), null))), List.of()));
    }

    @ParameterizedTest
    @ValueSource(strings = {"nobody", "owner", "viewer"})
    void theCreditsMarkerDependsOnTheFilesAndNotOnWhoHasWatched(String watcher) {
        Film film = unknownAndMarked();
        if ("owner".equals(watcher)) {
            saveState(state(film.getEditions().get(0), 20 * MIN, false, NOW, null));
        } else if ("viewer".equals(watcher)) {
            viewers(createViewer(), editionId(film, 0), 20 * MIN, false);
        }

        movePartOneInFrontOfPartThree(film);

        Edition cut = editions.findById(editionId(film, 1)).orElseThrow();
        assertThat(cut.getCreditsMarkerMs()).isEqualTo(170 * MIN);
        assertThat(cut.getCreditsMarkerSource()).isEqualTo(CreditsMarkerSource.OWNER);
    }

    @Test
    void aMarkedEditionOfUnknownLengthClearsTheMarkerOfTheEditionItsFileJoins() {
        Film film = unknownAndMarked();
        film.getEditions().get(0).setCreditsMarkerMs(90 * MIN);
        films.saveAndFlush(film);

        movePartOneInFrontOfPartThree(film);

        assertThat(editions.findById(editionId(film, 1)).orElseThrow().getCreditsMarkerMs()).isNull();
    }

    @Test
    void oneUsersPositionThatCannotBeCarriedDoesNotStopAnothersBeingCarried() {
        Film film = unknownAndMarked();
        Long viewer = createViewer();
        saveState(state(film.getEditions().get(0), 20 * MIN, false, NOW, null));
        saveState(state(film.getEditions().get(1), 30 * MIN, false, NOW, null));
        viewers(viewer, editionId(film, 1), 10 * MIN, false);

        movePartOneInFrontOfPartThree(film);

        Long cut = editionId(film, 1);
        assertThat(states.findById(key(cut)).orElseThrow().getPositionMs()).as("only clamped").isEqualTo(30 * MIN);
        assertThat(states.findById(new PlaybackState.Key(viewer, cut)).orElseThrow().getPositionMs())
            .as("carried past part 1").isEqualTo(110 * MIN);
    }

    private Film partlyUnknown(long positionMin) {
        Film built = film(null, "Heat", 1995, NOW);
        Edition whole = edition(built, null, "Original", 100 * MIN, null);
        timed(whole, "Heat - pt1.m4v", 100, 1);
        MediaFile unknown = timed(whole, "Heat - pt2.m4v", 50, 2);
        unknown.setDurationMs(null);
        Film film = save(built);
        saveState(state(film.getEditions().get(0), positionMin * MIN, false, NOW, null));
        return film;
    }

    private void arrangeAsTwoParts(Film film) {
        List<MediaFile> parts = film.getEditions().get(0).originalParts();
        arranger.save(film.getId(), new SaveRequest(List.of(ed(editionId(film, 0), "Original", true,
            f(parts.get(0).getId(), 1), f(parts.get(1).getId(), 2))), List.of()));
    }

    @Test
    void withAFileOfUnknownDurationAPositionBeyondTheKnownRuntimeIsClamped() {
        Film film = partlyUnknown(300);

        arrangeAsTwoParts(film);

        assertThat(states.findById(key(editionId(film, 0)))).get().extracting(PlaybackState::getPositionMs)
            .isEqualTo(100 * MIN);
    }

    @Test
    void withAFileOfUnknownDurationAPositionWithinTheKnownRuntimeIsKept() {
        Film film = partlyUnknown(40);

        arrangeAsTwoParts(film);

        assertThat(states.findById(key(editionId(film, 0)))).get().extracting(PlaybackState::getPositionMs)
            .isEqualTo(40 * MIN);
    }

    @Test
    void theKeptFileOfAnEditionWithAnUnknownDurationFileKeepsItsResumePosition() {
        Film film = partlyUnknown(40);
        List<MediaFile> parts = film.getEditions().get(0).originalParts();

        arranger.save(film.getId(), new SaveRequest(List.of(ed(editionId(film, 0), "Original", true,
            f(parts.get(0).getId(), null))), List.of(parts.get(1).getId())));

        assertThat(states.findById(key(editionId(film, 0)))).get().extracting(PlaybackState::getPositionMs)
            .isEqualTo(40 * MIN);
    }

    @Test
    void anEmptiedEditionWithAnUnknownDurationStillDropsItsStateWhileTheSurvivorKeepsItsOwn() {
        Film built = film(null, "Heat", 1995, NOW);
        timed(edition(built, null, "Original", 100 * MIN, null), "Heat - pt1.m4v", 100, 1);
        MediaFile unknown = timed(edition(built, null, "Original", 50 * MIN, null), "Heat - pt2.m4v", 50, 1);
        unknown.setDurationMs(null);
        Film film = save(built);
        saveState(state(film.getEditions().get(0), 30 * MIN, false, NOW, null));
        saveState(state(film.getEditions().get(1), 20 * MIN, false, NOW, null));

        arranger.save(film.getId(), new SaveRequest(List.of(ed(editionId(film, 0), "Original", true,
            f(fileId(film, 0), 1), f(fileId(film, 1), 2))), List.of()));

        assertThat(editions.findById(editionId(film, 1))).isEmpty();
        assertThat(states.findById(key(editionId(film, 1)))).isEmpty();
        assertThat(states.findById(key(editionId(film, 0)))).get().extracting(PlaybackState::getPositionMs)
            .isEqualTo(30 * MIN);
    }

    /** Theatrical (the default, one file) and Extended (two French-first parts). */
    private Film withFrenchExtended() {
        Film built = film(null, "Heat", 1995, NOW);
        file(edition(built, null, "Theatrical", 100 * MIN, null), "Heat {edition-Theatrical}.m4v");
        Edition extended = edition(built, null, "Extended", 150 * MIN, null);
        timed(extended, "Heat {edition-Extended} - pt1.m4v", 100, 1);
        timed(extended, "Heat {edition-Extended} - pt2.m4v", 50, 2);
        extended.getMediaFiles().forEach(m -> {
            m.getAudioStreams().get(0).setLanguage("French");
            m.getSubtitleStreams().get(0).setLanguage("French");
        });
        return save(built);
    }

    private SaveRequest swappedExtended(Film film) {
        List<MediaFile> parts = film.getEditions().get(1).originalParts();
        return new SaveRequest(List.of(
            ed(editionId(film, 0), "Theatrical", true, f(fileId(film, 0), null)),
            ed(editionId(film, 1), "Extended", false, f(parts.get(1).getId(), 1), f(parts.get(0).getId(), 2))),
            List.of());
    }

    @Test
    void swappingThePartsOfANonDefaultEditionKeepsItsFrenchAudioAndSubtitles() {
        Film film = withFrenchExtended();
        List<MediaFile> parts = film.getEditions().get(1).originalParts();
        FilmPreference preference = new FilmPreference(film.getId());
        preference.setDefaultEditionId(editionId(film, 0));
        preferences.save(preference);
        UserFilmChoice own = ownerChoice(film.getId());
        own.setAudioStreamId(parts.get(0).getAudioStreams().get(0).getId());
        own.setSubtitle(String.valueOf(parts.get(0).getSubtitleStreams().get(0).getId()));
        choices.save(own);

        arranger.save(film.getId(), swappedExtended(film));

        UserFilmChoice after = findOwnerChoice(film.getId()).orElseThrow();
        assertThat(after.getAudioStreamId()).as("the French track of the new first part")
            .isEqualTo(parts.get(1).getAudioStreams().get(0).getId());
        assertThat(after.getSubtitle()).isEqualTo(String.valueOf(parts.get(1).getSubtitleStreams().get(0).getId()));
        assertThat(preferences.findById(film.getId()).orElseThrow().getDefaultEditionId())
            .isEqualTo(editionId(film, 0));
    }

    @Test
    void aChoiceInTheDefaultEditionStillMovesToItsNewFirstPart() {
        Film film = withFrenchExtended();
        List<MediaFile> parts = film.getEditions().get(1).originalParts();
        UserFilmChoice preference = ownerChoice(film.getId());
        preference.setAudioStreamId(parts.get(0).getAudioStreams().get(0).getId());
        choices.save(preference);
        SaveRequest request = new SaveRequest(List.of(
            ed(editionId(film, 0), "Theatrical", false, f(fileId(film, 0), null)),
            ed(editionId(film, 1), "Extended", true, f(parts.get(1).getId(), 1), f(parts.get(0).getId(), 2))),
            List.of());

        arranger.save(film.getId(), request);

        assertThat(findOwnerChoice(film.getId()).orElseThrow().getAudioStreamId())
            .isEqualTo(parts.get(1).getAudioStreams().get(0).getId());
    }

    @Test
    void aChoiceInAFileThatIsNotThisFilmIsReset() {
        Film film = withFrenchExtended();
        List<MediaFile> parts = film.getEditions().get(1).originalParts();
        UserFilmChoice preference = ownerChoice(film.getId());
        preference.setAudioStreamId(parts.get(1).getAudioStreams().get(0).getId());
        preference.setSubtitle(String.valueOf(parts.get(1).getSubtitleStreams().get(0).getId()));
        choices.save(preference);

        arranger.save(film.getId(), new SaveRequest(List.of(
            ed(editionId(film, 0), "Theatrical", true, f(fileId(film, 0), null)),
            ed(editionId(film, 1), "Extended", false, f(parts.get(0).getId(), null))),
            List.of(parts.get(1).getId())));

        UserFilmChoice after = findOwnerChoice(film.getId()).orElseThrow();
        assertThat(after.getAudioStreamId()).isNull();
        assertThat(after.getSubtitle()).isNull();
    }

    @Test
    void aChoiceInAKeptFileIsLeftAloneWhenAnotherFileLeaves() {
        Film film = withFrenchExtended();
        List<MediaFile> parts = film.getEditions().get(1).originalParts();
        Long keep = parts.get(0).getAudioStreams().get(0).getId();
        UserFilmChoice preference = ownerChoice(film.getId());
        preference.setAudioStreamId(keep);
        preference.setSubtitle("off");
        choices.save(preference);

        arranger.save(film.getId(), new SaveRequest(List.of(
            ed(editionId(film, 0), "Theatrical", true, f(fileId(film, 0), null)),
            ed(editionId(film, 1), "Extended", false, f(parts.get(0).getId(), null))),
            List.of(parts.get(1).getId())));

        UserFilmChoice after = findOwnerChoice(film.getId()).orElseThrow();
        assertThat(after.getAudioStreamId()).isEqualTo(keep);
        assertThat(after.getSubtitle()).isEqualTo("off");
    }

    @Test
    void anEditionWithARowInThePreV44TableCanBeEmptiedAndTakesEveryUsersState() {
        Film film = towers();
        Long absorbed = editionId(film, 1);
        Long kept = editionId(film, 0);
        insertLegacyState(absorbed);
        insertLegacyState(kept);
        saveState(new PlaybackState(createViewer(), absorbed));

        arranger.save(film.getId(), typical(film));

        assertThat(editions.findById(absorbed)).isEmpty();
        assertThat(legacyStates(absorbed)).isZero();
        assertThat(legacyStates(kept)).isOne();
        assertThat(states.findAll()).extracting(PlaybackState::getEditionId).doesNotContain(absorbed);
    }

    private PlaybackState rewatching(Edition edition, long positionMin) {
        PlaybackState state = state(edition, positionMin * MIN, true, NOW, NOW.minusSeconds(3600));
        return saveState(state);
    }

    @Test
    void anUnchangedSaveKeepsWatchedTogetherWithARewatchPosition() {
        Film built = film(null, "Heat", 1995, NOW);
        file(edition(built, null, "Original", 100 * MIN, 90 * MIN), "Heat.m4v");
        Film film = save(built);
        rewatching(film.getEditions().get(0), 40);

        arranger.save(film.getId(), new SaveRequest(List.of(ed(editionId(film, 0), "Original", true,
            f(fileId(film, 0), null))), List.of()));

        assertThat(states.findById(key(editionId(film, 0)))).get().satisfies(state -> {
            assertThat(state.isWatched()).isTrue();
            assertThat(state.getPositionMs()).isEqualTo(40 * MIN);
            assertThat(state.getWatchedAt()).isEqualTo(NOW.minusSeconds(3600));
        });
        Edition kept = editions.findById(editionId(film, 0)).orElseThrow();
        assertThat(kept.getCreditsMarkerMs()).isEqualTo(90 * MIN);
        assertThat(kept.getCreditsMarkerSource()).isEqualTo(CreditsMarkerSource.AUTO);
    }

    @Test
    void renamingAWatchedEditionKeepsItsRewatchPosition() {
        Film built = film(null, "Heat", 1995, NOW);
        file(edition(built, null, "Original", 100 * MIN, null), "Heat.m4v");
        Film film = save(built);
        rewatching(film.getEditions().get(0), 40);

        arranger.save(film.getId(), new SaveRequest(List.of(ed(editionId(film, 0), "Director's Cut", true,
            f(fileId(film, 0), null))), List.of()));

        assertThat(states.findById(key(editionId(film, 0)))).get().satisfies(state -> {
            assertThat(state.isWatched()).isTrue();
            assertThat(state.getPositionMs()).isEqualTo(40 * MIN);
        });
    }

    @Test
    void swappingThePartsOfAWatchedEditionMapsTheRewatchPositionPerFileAndKeepsWatched() {
        Film built = film(null, "Heat", 1995, NOW);
        Edition whole = edition(built, null, "Original", 150 * MIN, null);
        timed(whole, "Heat - pt1.m4v", 100, 1);
        timed(whole, "Heat - pt2.m4v", 50, 2);
        Film film = save(built);
        rewatching(film.getEditions().get(0), 120);
        List<MediaFile> parts = film.getEditions().get(0).originalParts();

        arranger.save(film.getId(), new SaveRequest(List.of(ed(editionId(film, 0), "Original", true,
            f(parts.get(1).getId(), 1), f(parts.get(0).getId(), 2))), List.of()));

        assertThat(states.findById(key(editionId(film, 0)))).get().satisfies(state -> {
            assertThat(state.isWatched()).isTrue();
            assertThat(state.getPositionMs()).as("20 min into the file that now comes first").isEqualTo(20 * MIN);
        });
    }

    @Test
    void aWatchedEditionWithNoRewatchPositionStaysAtZero() {
        Film built = film(null, "Heat", 1995, NOW);
        Edition whole = edition(built, null, "Original", 150 * MIN, null);
        timed(whole, "Heat - pt1.m4v", 100, 1);
        timed(whole, "Heat - pt2.m4v", 50, 2);
        Film film = save(built);
        rewatching(film.getEditions().get(0), 0);
        List<MediaFile> parts = film.getEditions().get(0).originalParts();

        arranger.save(film.getId(), new SaveRequest(List.of(ed(editionId(film, 0), "Original", true,
            f(parts.get(1).getId(), 1), f(parts.get(0).getId(), 2))), List.of()));

        assertThat(states.findById(key(editionId(film, 0)))).get().satisfies(state -> {
            assertThat(state.isWatched()).isTrue();
            assertThat(state.getPositionMs()).isZero();
        });
    }
}
