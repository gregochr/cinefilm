package gregochr.cinefilm.subtitle;

import static gregochr.cinefilm.TestData.MIN;
import static gregochr.cinefilm.TestData.NOW;
import static gregochr.cinefilm.TestData.edition;
import static gregochr.cinefilm.TestData.film;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mockingDetails;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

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
import gregochr.cinefilm.library.LibraryLock;
import gregochr.cinefilm.subtitle.ForcedNeedDtos.ChoiceRequest;
import gregochr.cinefilm.subtitle.ForcedNeedDtos.CountsDto;
import gregochr.cinefilm.subtitle.ForcedNeedDtos.FilmNeedDto;
import gregochr.cinefilm.subtitle.ForcedNeedDtos.NeedListDto;
import gregochr.cinefilm.subtitle.PendingDownloads.Pending;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.support.SimpleTransactionStatus;

/** The forced-need service: the three-query read, the counts, and the owner's choice under the library lock. */
@ExtendWith(MockitoExtension.class)
class ForcedNeedServiceTest {

    private static final Instant ASKED = NOW.minusSeconds(3600);

    @Mock
    private FilmRepository films;

    @Mock
    private SubtitleSidecarRepository sidecars;

    @Mock
    private MediaFileRepository files;

    @Mock
    private EditionRepository editions;

    @Mock
    private ForcedSubtitleService forcedSubtitles;

    @Mock
    private PendingDownloads pending;

    private final LibraryLock lock = new LibraryLock();
    private final List<String> events = new ArrayList<>();
    private ForcedNeedService service;
    private PlatformTransactionManager manager;

    @BeforeEach
    void setUp() {
        manager = new PlatformTransactionManager() {
            @Override
            public TransactionStatus getTransaction(TransactionDefinition definition) {
                events.add("begin, lock " + lock.holder());
                return new SimpleTransactionStatus();
            }

            @Override
            public void commit(TransactionStatus status) {
                events.add("commit, lock " + lock.holder());
            }

            @Override
            public void rollback(TransactionStatus status) {
                events.add("rollback, lock " + lock.holder());
            }
        };
        service = withSwitches(OpenSubtitlesSwitches.on());
    }

    private ForcedNeedService withSwitches(OpenSubtitlesSwitches switches) {
        return new ForcedNeedService(films, sidecars, files, editions, forcedSubtitles, pending, switches, lock,
            manager);
    }

    private static NeedRow row(long id, String title, Long tmdbId, String original, String spoken, Instant asked,
                               ForcedNeedChoice owner) {
        return new NeedRow(id, title, 2000, tmdbId, original, spoken, asked, owner, null, null, null, null, false,
            false, null);
    }

    private static NeedRow english(long id, String title) {
        return row(id, title, id * 10, "en", "en", ASKED, null);
    }

    private static Film stored(long id, String original, String spoken, ForcedNeedChoice owner) {
        Film film = film(id, "Taken", 2008, NOW);
        film.setTmdbId(8681L);
        film.setOriginalLanguage(original);
        film.setSpokenLanguages(spoken);
        film.setLanguagesFetchedAt(ASKED);
        film.setForcedNeedOwner(owner);
        return film;
    }

    /** A film with one edition (id {@code filmId * 10}), as playback sees it. */
    private static Film withEdition(Film film) {
        edition(film, film.getId() * 10, "Original", 90 * MIN, null);
        return film;
    }

    /** What playback says it serves for the film's editions: its first edition has a subtitle, or nothing does. */
    private void playbackServes(Film film, boolean serves) {
        Set<Long> served = serves ? Set.of(film.getEditions().get(0).getId()) : Set.of();
        when(forcedSubtitles.playableEditionIds(film.getEditions())).thenReturn(served);
    }

    @Test
    void theListIsBuiltFromExactlyThreeQueriesInTheRepositoriesOrder() {
        when(films.findNeedRows()).thenReturn(List.of(english(1, "A"), english(2, "B"), english(3, "C")));
        when(sidecars.findFilmIdsWithPresentSidecar(SubtitleKind.FORCED)).thenReturn(List.of(2L));
        when(sidecars.findFilmIdsWithPresentSubtitle(SubtitleKind.FORCED)).thenReturn(List.of(2L));
        when(files.findFilmIdsWithEmbeddedForced()).thenReturn(List.of(3L));
        Film two = withEdition(stored(2L, "en", "en", null));
        Film three = withEdition(stored(3L, "en", "en", null));
        List<Edition> both = List.of(two.getEditions().get(0), three.getEditions().get(0));
        when(editions.findWithFilesByFilmIdIn(Set.of(2L, 3L))).thenReturn(both);
        when(forcedSubtitles.playableEditionIds(both))
            .thenReturn(Set.of(both.get(0).getId(), both.get(1).getId()));

        NeedListDto list = service.list();

        assertThat(list.films()).extracting(FilmNeedDto::filmId).containsExactly(1L, 2L, 3L);
        // The embedded forced track of film 3 counts as a subtitle playback serves, as the contract says.
        assertThat(list.films()).extracting(FilmNeedDto::hasForcedSubtitle).containsExactly(false, true, true);
        assertThat(list.films()).extracting(FilmNeedDto::reason)
            .containsExactly("ENGLISH_ONLY", "SIDECAR", "EMBEDDED_FORCED");
        verify(films).findNeedRows();
        verify(sidecars).findFilmIdsWithPresentSidecar(SubtitleKind.FORCED);
        verify(sidecars).findFilmIdsWithPresentSubtitle(SubtitleKind.FORCED);
        verify(files).findFilmIdsWithEmbeddedForced();
        verify(editions).findWithFilesByFilmIdIn(Set.of(2L, 3L));
        verifyNoMoreInteractions(films, sidecars, files);
    }

    @Test
    void aListedRowCarriesTheFilmsPosterAndNullWhenItHasNone() {
        NeedRow bare = english(2, "B");
        NeedRow pictured = new NeedRow(1L, "A", 2000, 10L, "en", "en", ASKED, null, null, null, null, null, true,
            false, "/a.jpg");
        when(films.findNeedRows()).thenReturn(List.of(pictured, bare));
        when(sidecars.findFilmIdsWithPresentSidecar(SubtitleKind.FORCED)).thenReturn(List.of());
        when(sidecars.findFilmIdsWithPresentSubtitle(SubtitleKind.FORCED)).thenReturn(List.of());
        when(files.findFilmIdsWithEmbeddedForced()).thenReturn(List.of());

        assertThat(service.list().films()).extracting(FilmNeedDto::posterPath).containsExactly("/a.jpg", null);
    }

    @Test
    void aRowCarriesItsTitleYearOwnerChoiceLanguagesAndWhetherAFileIsAttached() {
        when(films.findNeedRows()).thenReturn(List.of(
            row(1, "Taken", 8681L, "en", "en,fr,sq", ASKED, ForcedNeedChoice.NOT_NEEDED)));
        when(sidecars.findFilmIdsWithPresentSidecar(SubtitleKind.FORCED)).thenReturn(List.of(1L));
        when(sidecars.findFilmIdsWithPresentSubtitle(SubtitleKind.FORCED)).thenReturn(List.of(1L));
        when(files.findFilmIdsWithEmbeddedForced()).thenReturn(List.of());
        Film taken = withEdition(stored(1L, "en", "en", null));
        when(editions.findWithFilesByFilmIdIn(Set.of(1L))).thenReturn(taken.getEditions());
        playbackServes(taken, true);

        FilmNeedDto dto = service.list().films().get(0);

        assertThat(dto).isEqualTo(new FilmNeedDto(1L, "Taken", 2000, "NOT_NEEDED", "OWNER", "NOT_NEEDED", "en",
            List.of("en", "fr", "sq"), true, null, null, false, false, null, null, false, null));
    }

    @Test
    void aFilmWithNoAttachedFileAndNoOwnerChoiceHasANullChoiceAndNoSubtitle() {
        when(films.findNeedRows()).thenReturn(List.of(row(1, "Taken", 8681L, "en", "en,fr", ASKED, null)));
        when(sidecars.findFilmIdsWithPresentSidecar(SubtitleKind.FORCED)).thenReturn(List.of());
        when(sidecars.findFilmIdsWithPresentSubtitle(SubtitleKind.FORCED)).thenReturn(List.of());
        when(files.findFilmIdsWithEmbeddedForced()).thenReturn(List.of());

        FilmNeedDto dto = service.list().films().get(0);

        assertThat(dto.ownerChoice()).isNull();
        assertThat(dto.hasForcedSubtitle()).isFalse();
        assertThat(dto.need()).isEqualTo("UNSURE");
        assertThat(dto.reason()).isEqualTo("OTHER_LANGUAGES");
    }

    @Test
    void anEmbeddedTrackNeedsASubtitleButDoesNotCountAsAnAttachedFile() {
        when(films.findNeedRows()).thenReturn(List.of(english(1, "A")));
        when(sidecars.findFilmIdsWithPresentSidecar(SubtitleKind.FORCED)).thenReturn(List.of());
        when(sidecars.findFilmIdsWithPresentSubtitle(SubtitleKind.FORCED)).thenReturn(List.of());
        when(files.findFilmIdsWithEmbeddedForced()).thenReturn(List.of(1L));

        FilmNeedDto dto = service.list().films().get(0);

        assertThat(dto.need()).isEqualTo("NEEDED");
        assertThat(dto.hasForcedSubtitle()).isFalse();
    }

    @Test
    void filmsTmdbHasNotBeenAskedAboutOrHasNoMatchForAreUnknown() {
        when(films.findNeedRows()).thenReturn(List.of(
            row(1, "Not asked", 10L, null, null, null, null),
            row(2, "No match", null, "en", "en", ASKED, null),
            row(3, "Gone from TMDB", 30L, null, null, ASKED, null)));
        when(sidecars.findFilmIdsWithPresentSidecar(SubtitleKind.FORCED)).thenReturn(List.of());
        when(sidecars.findFilmIdsWithPresentSubtitle(SubtitleKind.FORCED)).thenReturn(List.of());
        when(files.findFilmIdsWithEmbeddedForced()).thenReturn(List.of());

        List<FilmNeedDto> rows = service.list().films();

        assertThat(rows).extracting(FilmNeedDto::need).containsOnly("UNKNOWN");
        assertThat(rows).extracting(FilmNeedDto::reason).containsOnly("NO_LANGUAGES");
        assertThat(rows.get(2).spokenLanguages()).isEmpty();
        assertThat(rows.get(2).originalLanguage()).isNull();
    }

    @Test
    void whatTmdbDidGiveIsReadEvenWhenOnlyOneOfTheTwoFieldsIsThere() {
        when(films.findNeedRows()).thenReturn(List.of(
            row(1, "Only spoken", 10L, null, "en", ASKED, null),
            row(2, "Only original", 20L, "en", null, ASKED, null),
            row(3, "None listed", 30L, "en", "", ASKED, null),
            row(4, "Foreign", 40L, "fr", "fr", ASKED, null)));
        when(sidecars.findFilmIdsWithPresentSidecar(SubtitleKind.FORCED)).thenReturn(List.of());
        when(sidecars.findFilmIdsWithPresentSubtitle(SubtitleKind.FORCED)).thenReturn(List.of());
        when(files.findFilmIdsWithEmbeddedForced()).thenReturn(List.of());

        List<FilmNeedDto> rows = service.list().films();

        assertThat(rows).extracting(FilmNeedDto::reason).containsExactly("ENGLISH_ONLY", "NO_SPOKEN_LANGUAGES",
            "NO_SPOKEN_LANGUAGES", "FOREIGN_LANGUAGE_FILM");
        assertThat(rows).extracting(FilmNeedDto::need).containsExactly("NOT_NEEDED", "UNSURE", "UNSURE", "NOT_NEEDED");
    }

    @Test
    void theCountsSplitNeededIntoThoseWithAndWithoutAnAttachedFile() {
        when(sidecars.findFilmIdsWithPresentSidecar(SubtitleKind.FORCED)).thenReturn(List.of(1L));
        when(sidecars.findFilmIdsWithPresentSubtitle(SubtitleKind.FORCED)).thenReturn(List.of(1L));
        when(files.findFilmIdsWithEmbeddedForced()).thenReturn(List.of(2L));
        Film hasFile = withEdition(stored(1L, "en", "en", null));
        Film embeddedOnly = withEdition(stored(2L, "en", "en", null));
        List<Edition> asked = List.of(hasFile.getEditions().get(0), embeddedOnly.getEditions().get(0));
        when(editions.findWithFilesByFilmIdIn(Set.of(1L, 2L))).thenReturn(asked);
        when(forcedSubtitles.playableEditionIds(asked)).thenReturn(Set.of(asked.get(0).getId(), asked.get(1).getId()));
        when(films.findNeedRows()).thenReturn(List.of(
            english(1, "Has file"), english(2, "Embedded only"),
            row(3, "Chosen needed", 30L, "en", "en", ASKED, ForcedNeedChoice.NEEDED),
            row(4, "Unsure", 40L, "en", "en,fr", ASKED, null), row(5, "Unknown", 50L, null, null, null, null),
            row(6, "Unknown too", null, null, null, null, null),
            row(7, "Not needed", 70L, "en", "en", ASKED, null),
            row(8, "Chosen not needed", 80L, "en", "en,fr", ASKED, ForcedNeedChoice.NOT_NEEDED),
            row(9, "Foreign", 90L, "ja", "ja", ASKED, null)));

        CountsDto counts = service.list().counts();

        assertThat(counts).isEqualTo(new CountsDto(3, 1, 1, 2, 3, 1, 0));
    }

    @Test
    void filmsWithSidecarEvidenceThatPlaybackWouldNotServeStayNeededButCountAsMissing() {
        when(films.findNeedRows()).thenReturn(List.of(english(1, "Conflict"), english(2, "Fine")));
        when(sidecars.findFilmIdsWithPresentSidecar(SubtitleKind.FORCED)).thenReturn(List.of(1L, 2L));
        when(sidecars.findFilmIdsWithPresentSubtitle(SubtitleKind.FORCED)).thenReturn(List.of(1L, 2L));
        when(files.findFilmIdsWithEmbeddedForced()).thenReturn(List.of());
        Film conflict = withEdition(stored(1L, "en", "en", null));
        Film fine = withEdition(stored(2L, "en", "en", null));
        when(editions.findWithFilesByFilmIdIn(Set.of(1L, 2L)))
            .thenReturn(List.of(conflict.getEditions().get(0), fine.getEditions().get(0)));
        when(forcedSubtitles.playableEditionIds(List.of(conflict.getEditions().get(0), fine.getEditions().get(0))))
            .thenReturn(Set.of(fine.getEditions().get(0).getId()));

        NeedListDto list = service.list();

        assertThat(list.films()).extracting(FilmNeedDto::need).containsExactly("NEEDED", "NEEDED");
        assertThat(list.films()).extracting(FilmNeedDto::reason).containsExactly("SIDECAR", "SIDECAR");
        assertThat(list.films()).extracting(FilmNeedDto::hasForcedSubtitle).containsExactly(false, true);
        assertThat(list.counts()).isEqualTo(new CountsDto(2, 1, 0, 0, 0, 1, 0));
    }

    @Test
    void aFilmWithOnlyADownloadIsAskedWhatPlaybackServesButItIsNotEvidenceOfAnOwnersFile() {
        when(films.findNeedRows()).thenReturn(List.of(english(1, "Downloaded")));
        when(sidecars.findFilmIdsWithPresentSidecar(SubtitleKind.FORCED)).thenReturn(List.of());
        when(sidecars.findFilmIdsWithPresentSubtitle(SubtitleKind.FORCED)).thenReturn(List.of(1L));
        when(files.findFilmIdsWithEmbeddedForced()).thenReturn(List.of());
        Film downloaded = withEdition(stored(1L, "en", "en", null));
        when(editions.findWithFilesByFilmIdIn(Set.of(1L))).thenReturn(downloaded.getEditions());
        playbackServes(downloaded, true);

        FilmNeedDto dto = service.list().films().get(0);

        assertThat(dto.hasForcedSubtitle()).isTrue();
        assertThat(dto.reason()).isEqualTo("ENGLISH_ONLY");
        assertThat(dto.need()).isEqualTo("NOT_NEEDED");
    }

    @Test
    void theAnsweredRowOfAFilmWithOnlyADownloadSaysItIsServed() {
        Film taken = withEdition(stored(7L, "en", "en", ForcedNeedChoice.NEEDED));
        when(films.findByIdForUpdate(7L)).thenReturn(Optional.of(taken));
        when(sidecars.countPresentForFilm(7L, SubtitleKind.FORCED)).thenReturn(0L);
        when(sidecars.countPresentSubtitlesForFilm(7L, SubtitleKind.FORCED)).thenReturn(1L);
        when(editions.findWithFilesByFilmIdIn(List.of(7L))).thenReturn(taken.getEditions());
        playbackServes(taken, true);
        when(files.countEmbeddedForcedForFilm(7L)).thenReturn(0L);

        FilmNeedDto dto = service.choose(7L, new ChoiceRequest("NEEDED"));

        assertThat(dto.reason()).isEqualTo("OWNER");
        assertThat(dto.hasForcedSubtitle()).isTrue();
    }

    @Test
    void theAnsweredRowOfAFilmWhosePlaybackServesNothingHasNoForcedSubtitleButStillSaysSidecar() {
        Film taken = withEdition(stored(7L, "en", "en", null));
        when(films.findByIdForUpdate(7L)).thenReturn(Optional.of(taken));
        when(sidecars.countPresentForFilm(7L, SubtitleKind.FORCED)).thenReturn(2L);
        when(sidecars.countPresentSubtitlesForFilm(7L, SubtitleKind.FORCED)).thenReturn(2L);
        when(editions.findWithFilesByFilmIdIn(List.of(7L))).thenReturn(taken.getEditions());
        when(files.countEmbeddedForcedForFilm(7L)).thenReturn(0L);
        playbackServes(taken, false);

        FilmNeedDto dto = service.choose(7L, new ChoiceRequest(null));

        assertThat(dto.need()).isEqualTo("NEEDED");
        assertThat(dto.reason()).isEqualTo("SIDECAR");
        assertThat(dto.hasForcedSubtitle()).isFalse();
    }

    @Test
    void aFilmsNeedIsReadFromItsStoredInputsForTheDownloadRunsRecheck() {
        Film shown = stored(7L, "en", "en", ForcedNeedChoice.NEEDED);
        Film notNeeded = stored(8L, "en", "en", ForcedNeedChoice.NOT_NEEDED);
        Film automatic = stored(9L, "en", "en", null);
        when(films.findById(7L)).thenReturn(Optional.of(shown));
        when(films.findById(8L)).thenReturn(Optional.of(notNeeded));
        when(films.findById(9L)).thenReturn(Optional.of(automatic));
        when(films.findById(10L)).thenReturn(Optional.empty());

        assertThat(service.isNeeded(7L)).isTrue();
        assertThat(service.isNeeded(8L)).isFalse();
        assertThat(service.isNeeded(9L)).isFalse();
        assertThat(service.isNeeded(10L)).isFalse();

    }

    @Test
    void anEmbeddedForcedTrackShowsTheNeedForTheRecheck() {
        Film embedded = stored(11L, "en", "en", null);
        when(films.findById(11L)).thenReturn(Optional.of(embedded));
        when(files.countEmbeddedForcedForFilm(11L)).thenReturn(1L);

        assertThat(service.isNeeded(11L)).isTrue();
    }

    @Test
    void anAttachedFileShowsTheNeedForTheRecheck() {
        Film attached = stored(12L, "en", "en", null);
        when(films.findById(12L)).thenReturn(Optional.of(attached));
        when(sidecars.countPresentForFilm(12L, SubtitleKind.FORCED)).thenReturn(1L);

        assertThat(service.isNeeded(12L)).isTrue();
    }

    @Test
    void anAutomaticNotNeededForAForeignFilmDoesNotHideAnOwnersSidecarOrTheDownloadRecheck() {
        Film foreign = stored(13L, "fr", "fr", null);
        Film foreignWithFile = stored(14L, "fr", "fr", null);
        when(films.findById(13L)).thenReturn(Optional.of(foreign));
        when(films.findById(14L)).thenReturn(Optional.of(foreignWithFile));
        when(sidecars.countPresentForFilm(13L, SubtitleKind.FORCED)).thenReturn(0L);
        when(sidecars.countPresentForFilm(14L, SubtitleKind.FORCED)).thenReturn(1L);

        assertThat(service.isNeeded(13L)).isFalse();
        assertThat(service.isNeeded(14L)).isTrue();
    }

    @Test
    void aForeignFilmWithAnOwnersSidecarStaysNeededAndServedInTheList() {
        Film served = withEdition(stored(1L, "fr", "fr", null));
        when(films.findNeedRows()).thenReturn(List.of(row(1, "Amelie", 10L, "fr", "fr", ASKED, null),
            row(2, "Oldboy", 20L, "ko", "ko", ASKED, null)));
        when(sidecars.findFilmIdsWithPresentSidecar(SubtitleKind.FORCED)).thenReturn(List.of(1L));
        when(sidecars.findFilmIdsWithPresentSubtitle(SubtitleKind.FORCED)).thenReturn(List.of(1L));
        when(files.findFilmIdsWithEmbeddedForced()).thenReturn(List.of());
        when(editions.findWithFilesByFilmIdIn(Set.of(1L))).thenReturn(served.getEditions());
        playbackServes(served, true);

        List<FilmNeedDto> rows = service.list().films();

        assertThat(rows.get(0).need()).isEqualTo("NEEDED");
        assertThat(rows.get(0).reason()).isEqualTo("SIDECAR");
        assertThat(rows.get(0).hasForcedSubtitle()).isTrue();
        assertThat(rows.get(1).need()).isEqualTo("NOT_NEEDED");
        assertThat(rows.get(1).reason()).isEqualTo("FOREIGN_LANGUAGE_FILM");
    }

    @Test
    void anEmptyLibraryHasEmptyCounts() {
        when(films.findNeedRows()).thenReturn(List.of());
        when(sidecars.findFilmIdsWithPresentSidecar(SubtitleKind.FORCED)).thenReturn(List.of());
        when(sidecars.findFilmIdsWithPresentSubtitle(SubtitleKind.FORCED)).thenReturn(List.of());
        when(files.findFilmIdsWithEmbeddedForced()).thenReturn(List.of());

        NeedListDto list = service.list();

        assertThat(list.films()).isEmpty();
        assertThat(list.counts()).isEqualTo(new CountsDto(0, 0, 0, 0, 0, 0, 0));
    }

    /** An English-only film (rule 7 says NOT_NEEDED) with an OpenSubtitles search of {@code searchedFor}. */
    private static NeedRow searched(String imdbId, Integer count, String searchedFor) {
        return new NeedRow(1L, "Taken", 2008, 8681L, "en", "en", ASKED, null, imdbId, count, NOW, searchedFor, false,
            false, null);
    }

    private static NeedRow otherLanguages(String imdbId, Integer count, String searchedFor) {
        return new NeedRow(1L, "Taken", 2008, 8681L, "en", "en,fr", ASKED, null, imdbId, count, NOW, searchedFor,
            false, false, null);
    }

    @Test
    void aFilmWithOtherLanguagesSearchedWithNoForcedFilesOnlineIsNotNeededAndItsCountSaysSo() {
        FilmNeedDto dto = listed(otherLanguages("tt0936501", 0, "tt0936501"));

        assertThat(dto.need()).isEqualTo("NOT_NEEDED");
        assertThat(dto.reason()).isEqualTo("NO_FORCED_ONLINE");
        assertThat(service.list().counts()).isEqualTo(new CountsDto(0, 0, 0, 0, 1, 0, 0));
    }

    @Test
    void aFilmWithOtherLanguagesNotSearchedYetOrSearchedUnderAnotherIdIsUnsure() {
        assertThat(listed(otherLanguages("tt0936501", null, null)).need()).isEqualTo("UNSURE");
        FilmNeedDto stale = listed(otherLanguages("tt0936501", 0, "tt0000001"));
        assertThat(stale.need()).isEqualTo("UNSURE");
        assertThat(stale.reason()).isEqualTo("OTHER_LANGUAGES");
    }

    private FilmNeedDto listed(NeedRow row) {
        when(films.findNeedRows()).thenReturn(List.of(row));
        when(sidecars.findFilmIdsWithPresentSidecar(SubtitleKind.FORCED)).thenReturn(List.of());
        when(sidecars.findFilmIdsWithPresentSubtitle(SubtitleKind.FORCED)).thenReturn(List.of());
        when(files.findFilmIdsWithEmbeddedForced()).thenReturn(List.of());
        return service.list().films().get(0);
    }

    @Test
    void aCountAboveZeroFromASearchOfTheCurrentImdbIdMakesTheFilmNeededAndIsReported() {
        when(pending.forced(Map.of(1L, "tt0936501"))).thenReturn(Pending.NONE);

        FilmNeedDto dto = listed(searched("tt0936501", 7, "tt0936501"));

        assertThat(dto.need()).isEqualTo("NEEDED");
        assertThat(dto.reason()).isEqualTo("OPENSUBTITLES");
        assertThat(dto.openSubtitlesForcedCount()).isEqualTo(7);
        assertThat(dto.openSubtitlesSearchedAt()).isEqualTo(NOW);
    }

    private static NeedRow inParts(String imdbId, Integer count, String searchedFor) {
        return new NeedRow(1L, "Taken", 2008, 8681L, "en", "en", ASKED, null, imdbId, count, NOW, searchedFor, false,
            true, null);
    }

    @Test
    void aCountAboveZeroWithNoSingleFileCandidateMeansOpenSubtitlesHasItOnlyInParts() {
        when(pending.forced(Map.of(1L, "tt0936501"))).thenReturn(Pending.NONE);

        FilmNeedDto dto = listed(inParts("tt0936501", 1, "tt0936501"));

        assertThat(dto.need()).isEqualTo("NEEDED");
        assertThat(dto.openSubtitlesOnlyInParts()).isTrue();
    }

    @Test
    void theOnlyInPartsFlagIsOffWhenASingleFileCandidateIsStoredOrTheCandidatesAreNotStoredYet() {
        when(pending.forced(Map.of(1L, "tt0936501"))).thenReturn(Pending.NONE);
        when(pending.forced(Map.of(1L, "tt1"))).thenReturn(Pending.NONE);

        assertThat(listed(searched("tt0936501", 7, "tt0936501")).openSubtitlesOnlyInParts()).isFalse();
        assertThat(listed(legacy()).openSubtitlesOnlyInParts()).isFalse();
    }

    @Test
    void theOnlyInPartsFlagIsOffWhenTheCountIsZeroNullOrFromASearchOfAnotherImdbId() {
        assertThat(listed(inParts("tt0936501", 0, "tt0936501")).openSubtitlesOnlyInParts()).isFalse();
        assertThat(listed(inParts("tt0936501", null, null)).openSubtitlesOnlyInParts()).isFalse();
        assertThat(listed(inParts("tt0936501", 7, "tt0000001")).openSubtitlesOnlyInParts()).isFalse();
    }

    @Test
    void aCountOfOneIsEnough() {
        when(pending.forced(Map.of(1L, "tt0936501"))).thenReturn(Pending.NONE);
        assertThat(listed(searched("tt0936501", 1, "tt0936501")).reason()).isEqualTo("OPENSUBTITLES");
    }

    @Test
    void aCountOfZeroFallsThroughToTheLanguagesButIsStillReported() {
        FilmNeedDto dto = listed(searched("tt0936501", 0, "tt0936501"));

        assertThat(dto.need()).isEqualTo("NOT_NEEDED");
        assertThat(dto.reason()).isEqualTo("ENGLISH_ONLY");
        assertThat(dto.openSubtitlesForcedCount()).isZero();
        assertThat(dto.openSubtitlesSearchedAt()).isEqualTo(NOW);
    }

    @Test
    void aCountFromASearchOfAnotherImdbIdIsIgnoredAndNotReported() {
        FilmNeedDto dto = listed(searched("tt0936501", 7, "tt0000001"));

        assertThat(dto.need()).isEqualTo("NOT_NEEDED");
        assertThat(dto.reason()).isEqualTo("ENGLISH_ONLY");
        assertThat(dto.openSubtitlesForcedCount()).isNull();
        assertThat(dto.openSubtitlesSearchedAt()).isNull();
    }

    @Test
    void aCountWithNoSearchedImdbIdOrNoImdbIdIsIgnored() {
        FilmNeedDto noSearchedId = listed(searched("tt0936501", 7, null));
        FilmNeedDto noImdbId = listed(searched(null, 7, "tt0936501"));

        assertThat(noSearchedId.reason()).isEqualTo("ENGLISH_ONLY");
        assertThat(noSearchedId.openSubtitlesForcedCount()).isNull();
        assertThat(noImdbId.reason()).isEqualTo("ENGLISH_ONLY");
        assertThat(noImdbId.openSubtitlesForcedCount()).isNull();
    }

    @Test
    void aFilmNeverSearchedHasNoCount() {
        FilmNeedDto dto = listed(searched("tt0936501", null, null));

        assertThat(dto.openSubtitlesForcedCount()).isNull();
        assertThat(dto.openSubtitlesSearchedAt()).isNull();
    }

    @Test
    void theOwnersChoiceAndAFileStillBeatAnOpenSubtitlesCount() {
        NeedRow owner = new NeedRow(1L, "Taken", 2008, 8681L, "en", "en", ASKED, ForcedNeedChoice.NOT_NEEDED,
            "tt0936501", 7, NOW, "tt0936501", false, false, null);

        FilmNeedDto dto = listed(owner);

        assertThat(dto.reason()).isEqualTo("OWNER");
        assertThat(dto.need()).isEqualTo("NOT_NEEDED");
        assertThat(dto.openSubtitlesForcedCount()).isEqualTo(7);
    }

    @Test
    void choosingAnswersTheRowWithTheFilmsOpenSubtitlesCount() {
        Film taken = stored(7L, "en", "en", null);
        taken.setImdbId("tt0936501");
        taken.setOsForcedCount(3);
        taken.setOsSearchedAt(NOW);
        taken.setOsSearchedImdbId("tt0936501");
        when(films.findByIdForUpdate(7L)).thenReturn(Optional.of(taken));
        when(sidecars.countPresentForFilm(7L, SubtitleKind.FORCED)).thenReturn(0L);
        when(files.countEmbeddedForcedForFilm(7L)).thenReturn(0L);
        when(pending.forced(Map.of(7L, "tt0936501"))).thenReturn(Pending.NONE);

        FilmNeedDto dto = service.choose(7L, new ChoiceRequest(null));

        assertThat(dto.reason()).isEqualTo("OPENSUBTITLES");
        assertThat(dto.openSubtitlesForcedCount()).isEqualTo(3);
        assertThat(dto.openSubtitlesSearchedAt()).isEqualTo(NOW);
    }

    @Test
    void choosingStoresTheChoiceAndAnswersTheFilmsRowWithTheLockHeldUntilTheCommit() {
        Film taken = withEdition(stored(7L, "en", "en,fr", null));
        taken.setPosterPath("/taken.jpg");
        when(films.findByIdForUpdate(7L)).thenReturn(Optional.of(taken));
        when(sidecars.countPresentForFilm(7L, SubtitleKind.FORCED)).thenReturn(1L);
        when(sidecars.countPresentSubtitlesForFilm(7L, SubtitleKind.FORCED)).thenReturn(1L);
        when(editions.findWithFilesByFilmIdIn(List.of(7L))).thenReturn(taken.getEditions());
        playbackServes(taken, true);
        when(files.countEmbeddedForcedForFilm(7L)).thenReturn(0L);

        FilmNeedDto dto = service.choose(7L, new ChoiceRequest("NOT_NEEDED"));

        assertThat(taken.getForcedNeedOwner()).isEqualTo(ForcedNeedChoice.NOT_NEEDED);
        assertThat(dto).isEqualTo(new FilmNeedDto(7L, "Taken", 2008, "NOT_NEEDED", "OWNER", "NOT_NEEDED", "en",
            List.of("en", "fr"), true, null, null, false, false, null, null, false, "/taken.jpg"));
        assertThat(events).containsExactly("begin, lock subtitle", "commit, lock subtitle");
        assertThat(lock.holder()).isNull();
    }

    @Test
    void clearingTheChoiceGivesTheAutomaticAnswerBack() {
        Film taken = stored(7L, "en", "en", ForcedNeedChoice.NEEDED);
        when(films.findByIdForUpdate(7L)).thenReturn(Optional.of(taken));
        when(sidecars.countPresentForFilm(7L, SubtitleKind.FORCED)).thenReturn(0L);
        when(files.countEmbeddedForcedForFilm(7L)).thenReturn(0L);

        FilmNeedDto dto = service.choose(7L, new ChoiceRequest(null));

        assertThat(taken.getForcedNeedOwner()).isNull();
        assertThat(dto.ownerChoice()).isNull();
        assertThat(dto.need()).isEqualTo("NOT_NEEDED");
        assertThat(dto.reason()).isEqualTo("ENGLISH_ONLY");
        assertThat(dto.hasForcedSubtitle()).isFalse();
    }

    @Test
    void anEmbeddedForcedTrackShowsInTheRowOfTheChosenFilmToo() {
        Film taken = stored(7L, "en", "en", null);
        when(films.findByIdForUpdate(7L)).thenReturn(Optional.of(taken));
        when(sidecars.countPresentForFilm(7L, SubtitleKind.FORCED)).thenReturn(0L);
        when(files.countEmbeddedForcedForFilm(7L)).thenReturn(2L);
        Film withEdition = withEdition(taken);
        when(editions.findWithFilesByFilmIdIn(List.of(7L))).thenReturn(withEdition.getEditions());
        playbackServes(withEdition, true);

        FilmNeedDto dto = service.choose(7L, null);

        assertThat(dto.need()).isEqualTo("NEEDED");
        assertThat(dto.reason()).isEqualTo("EMBEDDED_FORCED");
        assertThat(dto.hasForcedSubtitle()).isTrue();
        assertThat(dto.unresolved()).isFalse();
        assertThat(dto.beingChecked()).isFalse();
    }

    @Test
    void anEmbeddedOnlyFilmIsNotInPlayAndHasNeitherFlag() {
        when(films.findNeedRows()).thenReturn(List.of(english(1, "Embedded only")));
        when(sidecars.findFilmIdsWithPresentSidecar(SubtitleKind.FORCED)).thenReturn(List.of());
        when(sidecars.findFilmIdsWithPresentSubtitle(SubtitleKind.FORCED)).thenReturn(List.of());
        when(files.findFilmIdsWithEmbeddedForced()).thenReturn(List.of(1L));
        Film embedded = withEdition(stored(1L, "en", "en", null));
        when(editions.findWithFilesByFilmIdIn(Set.of(1L))).thenReturn(embedded.getEditions());
        playbackServes(embedded, true);

        NeedListDto list = service.list();

        FilmNeedDto dto = list.films().get(0);
        assertThat(dto.need()).isEqualTo("NEEDED");
        assertThat(dto.reason()).isEqualTo("EMBEDDED_FORCED");
        assertThat(dto.hasForcedSubtitle()).isTrue();
        assertThat(dto.unresolved()).isFalse();
        assertThat(dto.beingChecked()).isFalse();
        assertThat(list.counts().neededMissing()).isZero();
        assertThat(list.counts().unresolved()).isZero();
        assertThat(list.counts().beingChecked()).isZero();
    }

    @Test
    void theSchedulersNeededIdsAreOnlyTheNeededFilmsAndNeverTouchThePipelineFacts() {
        when(films.findNeedRows()).thenReturn(List.of(english(1, "Heat"),
            row(2, "Chosen", 20L, "en", "en", ASKED, ForcedNeedChoice.NEEDED),
            row(3, "Not", 30L, "en", "en", ASKED, ForcedNeedChoice.NOT_NEEDED)));
        when(sidecars.findFilmIdsWithPresentSidecar(SubtitleKind.FORCED)).thenReturn(List.of());
        when(files.findFilmIdsWithEmbeddedForced()).thenReturn(List.of());

        Set<Long> ids = service.neededFilmIds();

        assertThat(ids).containsExactly(2L);
        ids.add(9L);
        // No pipeline facts, and nothing about what playback serves: no subtitle query, no editions, no playback.
        verifyNoInteractions(pending, editions, forcedSubtitles);
        verify(sidecars).findFilmIdsWithPresentSidecar(SubtitleKind.FORCED);
        verifyNoMoreInteractions(sidecars);
    }

    @Test
    void aSubtitleChangeHoldingTheLockIsNotCalledAScan() {
        lock.tryAcquire(LibraryLock.SUBTITLE);

        assertThatThrownBy(() -> service.choose(7L, new ChoiceRequest("NEEDED")))
            .isInstanceOf(ConflictException.class)
            .hasMessage("Subtitles are being changed or checked; try again in a moment");

        assertThat(lock.holder()).isEqualTo(LibraryLock.SUBTITLE);
    }

    @Test
    void aBusyLibraryLockIsAConflictAndTheHoldersLockIsNotTakenOverOrReleased() {
        lock.tryAcquire(LibraryLock.SCAN);

        assertThatThrownBy(() -> service.choose(7L, new ChoiceRequest("NEEDED")))
            .isInstanceOf(ConflictException.class).hasMessage("A scan is running");

        assertThat(lock.holder()).isEqualTo(LibraryLock.SCAN);
        assertThat(events).isEmpty();
        verifyNoInteractions(films, sidecars, files);
    }

    @Test
    void anUnknownFilmIs404AndTheLockIsFreedAfterTheRollback() {
        when(films.findByIdForUpdate(9L)).thenReturn(Optional.empty());

        assertThatThrownBy(() -> service.choose(9L, new ChoiceRequest("NEEDED")))
            .isInstanceOf(NotFoundException.class).hasMessage("No such film");

        assertThat(events).containsExactly("begin, lock subtitle", "rollback, lock subtitle");
        assertThat(lock.holder()).isNull();
    }

    @Test
    void anyOtherValueIs400BeforeTheLockIsTaken() {
        for (String bad : List.of("MAYBE", "needed", "", "UNSURE")) {
            assertThatThrownBy(() -> service.choose(7L, new ChoiceRequest(bad)))
                .isInstanceOf(BadRequestException.class)
                .hasMessage("The choice must be NEEDED, NOT_NEEDED or null");
        }

        assertThat(lock.holder()).isNull();
        assertThat(events).isEmpty();
        verifyNoInteractions(films);
    }

    private static NeedRow needed(long id, String title, String imdbId, Integer count, String searchedFor) {
        return new NeedRow(id, title, 2000, id * 10, "en", "en", ASKED, ForcedNeedChoice.NEEDED, imdbId, count, NOW,
            searchedFor, false, false, null);
    }

    /** Seven films in every state the rule tells apart; film 6 has a forced subtitle served. */
    private void sevenFilmsInEveryState() {
        when(films.findNeedRows()).thenReturn(List.of(
            needed(1, "NoImdb", null, null, null),
            needed(2, "NotSearched", "tt2", null, null),
            needed(3, "SearchedNone", "tt3", 0, "tt3"),
            needed(4, "Coming", "tt4", 5, "tt4"),
            needed(5, "Stuck", "tt5", 5, "tt5"),
            needed(6, "Plays", "tt6", 5, "tt6"),
            new NeedRow(7L, "Heat", 2000, 70L, "en", "en", ASKED, ForcedNeedChoice.NOT_NEEDED, "tt7", 5, NOW, "tt7",
                false, false, null)));
        when(sidecars.findFilmIdsWithPresentSidecar(SubtitleKind.FORCED)).thenReturn(List.of(6L));
        when(sidecars.findFilmIdsWithPresentSubtitle(SubtitleKind.FORCED)).thenReturn(List.of(6L));
        when(files.findFilmIdsWithEmbeddedForced()).thenReturn(List.of());
        Film plays = withEdition(stored(6L, "en", "en", null));
        when(editions.findWithFilesByFilmIdIn(Set.of(6L))).thenReturn(plays.getEditions());
        playbackServes(plays, true);
    }

    @Test
    void theFlagsAndCountsComeFromTheRuleForEveryState() {
        sevenFilmsInEveryState();
        when(pending.forced(Map.of(4L, "tt4", 5L, "tt5"))).thenReturn(new Pending(Set.of(4L)));

        NeedListDto list = service.list();

        // 1: no IMDb id, unresolved. 2: not searched, being checked. 3: searched, no files, unresolved. 4: files and
        // a due edition, being checked. 5: files, no due edition, unresolved. 6: a subtitle plays. 7: not needed.
        assertThat(list.films()).extracting(FilmNeedDto::unresolved)
            .containsExactly(true, false, true, false, true, false, false);
        assertThat(list.films()).extracting(FilmNeedDto::beingChecked)
            .containsExactly(false, true, false, true, false, false, false);
        assertThat(list.counts().unresolved()).isEqualTo(3);
        assertThat(list.counts().beingChecked()).isEqualTo(2);
        verify(pending).forced(Map.of(4L, "tt4", 5L, "tt5"));
    }

    @Test
    void aNeededFilmWithNoSubtitleCarriesItsFirstPresentEditionForThePickerAndEveryOtherRowCarriesNone() {
        when(films.findNeedRows()).thenReturn(List.of(
            row(1, "First", 10L, "en", "en", ASKED, ForcedNeedChoice.NEEDED),
            row(2, "Gone", 20L, "en", "en", ASKED, ForcedNeedChoice.NEEDED),
            row(3, "Served", 30L, "en", "en", ASKED, ForcedNeedChoice.NEEDED),
            english(4, "English")));
        when(sidecars.findFilmIdsWithPresentSidecar(SubtitleKind.FORCED)).thenReturn(List.of());
        when(sidecars.findFilmIdsWithPresentSubtitle(SubtitleKind.FORCED)).thenReturn(List.of(3L));
        when(files.findFilmIdsWithEmbeddedForced()).thenReturn(List.of());
        Film served = withEdition(stored(3L, "en", "en", null));
        when(editions.findWithFilesByFilmIdIn(Set.of(3L))).thenReturn(served.getEditions());
        playbackServes(served, true);
        // Film 1: edition 11 is missing, edition 12 is present (its second file is ignored), so 12.
        // Film 2: nothing is present.
        when(files.findAudioRows(List.of(1L, 2L))).thenReturn(List.of(
            new AudioRow(1L, 11L, "Cut", 110L, 1, Presence.MISSING, null, null),
            new AudioRow(1L, 12L, "Original", 120L, 1, Presence.PRESENT, "English", true),
            new AudioRow(1L, 12L, "Original", 121L, 2, Presence.MISSING, "English", true),
            new AudioRow(1L, 13L, "Later", 130L, 1, Presence.PRESENT, "English", true),
            new AudioRow(2L, 21L, "Only", 210L, 1, Presence.MISSING, null, null)));

        List<FilmNeedDto> list = service.list().films();

        assertThat(list).extracting(FilmNeedDto::editionId).containsExactly(12L, null, null, null);
        // Film 1 has two present editions, so the dialog is told which cut; the others have none to name.
        assertThat(list).extracting(FilmNeedDto::editionName).containsExactly("Original", null, null, null);
        verify(files).findAudioRows(List.of(1L, 2L));
    }

    @Test
    void theOwnersChoiceAnswersTheRowWithItsPickerEdition() {
        Film taken = withEdition(stored(7L, "en", "en", null));
        when(films.findByIdForUpdate(7L)).thenReturn(Optional.of(taken));
        when(sidecars.countPresentForFilm(7L, SubtitleKind.FORCED)).thenReturn(0L);
        when(files.countEmbeddedForcedForFilm(7L)).thenReturn(0L);
        when(files.findAudioRows(List.of(7L))).thenReturn(List.of(
            new AudioRow(7L, 70L, "Original", 700L, 1, Presence.PRESENT, "English", true)));

        FilmNeedDto dto = service.choose(7L, new ChoiceRequest("NEEDED"));

        assertThat(dto.need()).isEqualTo("NEEDED");
        assertThat(dto.editionId()).isEqualTo(70L);
        assertThat(dto.editionName()).isNull();
    }

    @Test
    void noPickerEditionIsLookedUpWhenNoRowIsNeededWithNoSubtitleServed() {
        when(films.findNeedRows()).thenReturn(List.of(english(1, "A"), english(2, "B")));
        when(sidecars.findFilmIdsWithPresentSidecar(SubtitleKind.FORCED)).thenReturn(List.of());
        when(sidecars.findFilmIdsWithPresentSubtitle(SubtitleKind.FORCED)).thenReturn(List.of());
        when(files.findFilmIdsWithEmbeddedForced()).thenReturn(List.of());

        List<FilmNeedDto> list = service.list().films();

        assertThat(list).extracting(FilmNeedDto::need).doesNotContain("NEEDED");
        assertThat(list).extracting(FilmNeedDto::editionId).containsOnlyNulls();
        assertThat(audioReads()).isZero();
    }

    @Test
    void choosingNotNeededLooksUpNoPickerEdition() {
        Film taken = withEdition(stored(7L, "en", "en", null));
        when(films.findByIdForUpdate(7L)).thenReturn(Optional.of(taken));
        when(sidecars.countPresentForFilm(7L, SubtitleKind.FORCED)).thenReturn(0L);
        when(files.countEmbeddedForcedForFilm(7L)).thenReturn(0L);

        FilmNeedDto dto = service.choose(7L, new ChoiceRequest("NOT_NEEDED"));

        assertThat(dto.need()).isEqualTo("NOT_NEEDED");
        assertThat(dto.editionId()).isNull();
        assertThat(audioReads()).isZero();
    }

    /** How many times the audio rows were read (the picker's one query), counted without a verify on the repository. */
    private long audioReads() {
        return mockingDetails(files).getInvocations().stream()
            .filter(call -> "findAudioRows".equals(call.getMethod().getName())).count();
    }

    @Test
    void unresolvedOrBeingCheckedIsExactlyTodaysNeededMissingSet() {
        sevenFilmsInEveryState();
        when(pending.forced(Map.of(4L, "tt4", 5L, "tt5"))).thenReturn(new Pending(Set.of(4L)));

        NeedListDto list = service.list();

        assertThat(list.films().stream().filter(f -> f.unresolved() || f.beingChecked()).map(FilmNeedDto::filmId))
            .containsExactlyElementsOf(list.films().stream()
                .filter(f -> "NEEDED".equals(f.need()) && !f.hasForcedSubtitle()).map(FilmNeedDto::filmId).toList());
        assertThat(list.counts().unresolved() + list.counts().beingChecked())
            .isEqualTo(list.counts().neededMissing());
        assertThat(list.films().stream().filter(f -> f.unresolved() && f.beingChecked())).isEmpty();
    }

    @Test
    void onlyFilmsWithFilesOnlineAndNoSubtitleAreAskedAbout() {
        sevenFilmsInEveryState();
        when(pending.forced(Map.of(4L, "tt4", 5L, "tt5"))).thenReturn(Pending.NONE);

        service.list();

        // Films 1, 2 and 3 (no id, not searched, nothing online) and 6 (plays) and 7 (not needed) are never asked.
        verify(pending).forced(Map.of(4L, "tt4", 5L, "tt5"));
    }

    @Test
    void choosingAnswersTheFlagsToo() {
        Film taken = stored(7L, "en", "en", null);
        taken.setImdbId("tt9");
        taken.setOsForcedCount(2);
        taken.setOsSearchedAt(NOW);
        taken.setOsSearchedImdbId("tt9");
        when(films.findByIdForUpdate(7L)).thenReturn(Optional.of(taken));
        when(sidecars.countPresentForFilm(7L, SubtitleKind.FORCED)).thenReturn(0L);
        when(files.countEmbeddedForcedForFilm(7L)).thenReturn(0L);
        when(pending.forced(Map.of(7L, "tt9"))).thenReturn(new Pending(Set.of(7L)));

        FilmNeedDto due = service.choose(7L, new ChoiceRequest("NEEDED"));

        assertThat(due.beingChecked()).isTrue();
        assertThat(due.unresolved()).isFalse();
    }

    @Test
    void choosingAFilmWithNoDueEditionIsUnresolved() {
        Film taken = stored(7L, "en", "en", null);
        taken.setImdbId("tt9");
        taken.setOsForcedCount(2);
        taken.setOsSearchedAt(NOW);
        taken.setOsSearchedImdbId("tt9");
        taken.setOsCandidates("[]");
        when(films.findByIdForUpdate(7L)).thenReturn(Optional.of(taken));
        when(sidecars.countPresentForFilm(7L, SubtitleKind.FORCED)).thenReturn(0L);
        when(files.countEmbeddedForcedForFilm(7L)).thenReturn(0L);
        when(pending.forced(Map.of(7L, "tt9"))).thenReturn(Pending.NONE);

        FilmNeedDto dto = service.choose(7L, new ChoiceRequest("NEEDED"));

        assertThat(dto.unresolved()).isTrue();
        assertThat(dto.beingChecked()).isFalse();
    }

    @Test
    void withSearchOffANeverSearchedNeededFilmIsUnresolved() {
        sevenFilmsInEveryState();
        when(pending.forced(Map.of(4L, "tt4", 5L, "tt5"))).thenReturn(new Pending(Set.of(4L)));
        service = withSwitches(new OpenSubtitlesSwitches(false, true));

        NeedListDto list = service.list();

        // Film 2 (not searched) is unresolved now; film 4's due download still counts while downloads are on.
        assertThat(list.films()).extracting(FilmNeedDto::unresolved)
            .containsExactly(true, true, true, false, true, false, false);
        assertThat(list.films()).extracting(FilmNeedDto::beingChecked)
            .containsExactly(false, false, false, true, false, false, false);
    }

    @Test
    void withDownloadsOffADueDownloadIsIgnoredAndANeverSearchedFilmIsStillBeingChecked() {
        sevenFilmsInEveryState();
        when(pending.forced(Map.of(4L, "tt4", 5L, "tt5"))).thenReturn(new Pending(Set.of(4L)));
        service = withSwitches(new OpenSubtitlesSwitches(true, false));

        NeedListDto list = service.list();

        assertThat(list.films()).extracting(FilmNeedDto::unresolved)
            .containsExactly(true, false, true, true, true, false, false);
        assertThat(list.films()).extracting(FilmNeedDto::beingChecked)
            .containsExactly(false, true, false, false, false, false, false);
    }

    private static NeedRow legacy() {
        // Searched under the current IMDb id with files found, but from before the candidates were kept.
        return new NeedRow(1L, "Taken", 2008, 8681L, "en", "en,fr", ASKED, null, "tt1", 3, NOW, "tt1", true, false,
            null);
    }

    @Test
    void aLegacySearchedRowWithNoStoredCandidatesIsBeingCheckedWhileSearchIsOn() {
        when(pending.forced(Map.of(1L, "tt1"))).thenReturn(Pending.NONE);

        FilmNeedDto dto = listed(legacy());

        assertThat(dto.need()).isEqualTo("NEEDED");
        assertThat(dto.beingChecked()).isTrue();
        assertThat(dto.unresolved()).isFalse();
    }

    @Test
    void aLegacySearchedRowWithNoStoredCandidatesIsUnresolvedWhileSearchIsOff() {
        when(pending.forced(Map.of(1L, "tt1"))).thenReturn(Pending.NONE);
        service = withSwitches(new OpenSubtitlesSwitches(false, true));

        FilmNeedDto dto = listed(legacy());

        assertThat(dto.beingChecked()).isFalse();
        assertThat(dto.unresolved()).isTrue();
    }

    @Test
    void choosingAFilmWithNoStoredCandidatesAnswersBeingChecked() {
        Film taken = stored(7L, "en", "en,fr", null);
        taken.setImdbId("tt9");
        taken.setOsForcedCount(2);
        taken.setOsSearchedAt(NOW);
        taken.setOsSearchedImdbId("tt9");
        when(films.findByIdForUpdate(7L)).thenReturn(Optional.of(taken));
        when(sidecars.countPresentForFilm(7L, SubtitleKind.FORCED)).thenReturn(0L);
        when(files.countEmbeddedForcedForFilm(7L)).thenReturn(0L);
        when(pending.forced(Map.of(7L, "tt9"))).thenReturn(Pending.NONE);

        FilmNeedDto dto = service.choose(7L, new ChoiceRequest("NEEDED"));

        assertThat(dto.beingChecked()).isTrue();
        assertThat(dto.unresolved()).isFalse();
    }
}
