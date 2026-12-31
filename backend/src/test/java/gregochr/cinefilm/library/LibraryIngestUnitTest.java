package gregochr.cinefilm.library;

import static gregochr.cinefilm.TestData.NOW;
import static gregochr.cinefilm.TestData.edition;
import static gregochr.cinefilm.TestData.file;
import static gregochr.cinefilm.TestData.film;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import gregochr.cinefilm.film.FullNeedChoice;
import gregochr.cinefilm.collection.FilmCollectionRepository;
import gregochr.cinefilm.film.EditionRepository;
import gregochr.cinefilm.film.Film;
import gregochr.cinefilm.film.FilmPreference;
import gregochr.cinefilm.film.FilmPreferenceRepository;
import gregochr.cinefilm.film.FilmRepository;
import gregochr.cinefilm.film.MatchStatus;
import gregochr.cinefilm.film.MediaFile;
import gregochr.cinefilm.film.MediaFileRepository;
import gregochr.cinefilm.film.Playability;
import gregochr.cinefilm.film.UserFilmChoice;
import gregochr.cinefilm.film.UserFilmChoiceRepository;
import gregochr.cinefilm.library.LibraryScanner.FoundFile;
import gregochr.cinefilm.person.PersonRepository;
import gregochr.cinefilm.tmdb.MatchOutcome;
import gregochr.cinefilm.tmdb.MatchOutcome.Candidate;
import gregochr.cinefilm.tmdb.MatchOutcome.Status;
import gregochr.cinefilm.tmdb.TmdbApi;
import gregochr.cinefilm.tmdb.TmdbModels.MovieDetails;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

/**
 * What a file the different-film guard refuses is stored as, with every collaborator mocked: a tagged match (no
 * candidates of its own) becomes one candidate at score 100, and a title-search match keeps the matcher's candidates.
 */
@ExtendWith(MockitoExtension.class)
class LibraryIngestUnitTest {

    @Mock
    private FilmRepository films;

    @Mock
    private EditionRepository editions;

    @Mock
    private MediaFileRepository files;

    @Mock
    private PersonRepository people;

    @Mock
    private FilmPreferenceRepository preferences;

    @Mock
    private UserFilmChoiceRepository choices;

    @Mock
    private FilmCollectionRepository collections;

    @Mock
    private ScanRunRepository runs;

    @Mock
    private TmdbApi tmdb;

    private LibraryIngest ingest;

    @BeforeEach
    void setUp() {
        ingest = new LibraryIngest(films, editions, files, people, preferences, choices, collections, runs, tmdb,
            Clock.fixed(NOW, ZoneOffset.UTC));
    }

    private static MovieDetails heat() {
        return new MovieDetails(949, "Heat", "Heat", 1995, "Overview", 170, List.of(), "/p.jpg", "/b.jpg", 1,
            List.of(), List.of(), null);
    }

    /** An existing film with TMDB id 949 whose file has another title, so the guard refuses a file called Heat. */
    private Film existingFilmWithADifferentTitle() {
        Film existing = film(1L, "Alien", 1979, NOW);
        file(edition(existing, 10L, "Original", 100 * 60_000L, null), "Alien.m4v");
        when(films.findByTmdbIdOrderByIdAsc(949L)).thenReturn(List.of(existing));
        return existing;
    }

    private Film addHeat(MatchOutcome outcome) {
        FoundFile found = new FoundFile("Heat.m4v", 10, NOW, NOW, false);
        ProbeResult probe = new ProbeResult(170 * 60_000L, "mp4", "H.264", 1920, 800, 9_000_000L, List.of(), List.of(),
            new ProbeResult.Tags(null, null, null, null, null), false, "yuv420p");

        ingest.addNew(found, Playability.PLAYABLE, probe, TitleGuess.of(null, "Heat.m4v", null), outcome);

        ArgumentCaptor<Film> saved = ArgumentCaptor.forClass(Film.class);
        verify(films).save(saved.capture());
        return saved.getValue();
    }

    @Test
    void aTaggedMatchTheGuardRefusesIsNeedsMatchWithOneCandidateAtScore100() {
        existingFilmWithADifferentTitle();

        Film stored = addHeat(new MatchOutcome(Status.MATCHED, heat(), List.of()));

        assertThat(stored.getMatchStatus()).isEqualTo(MatchStatus.NEEDS_MATCH);
        assertThat(stored.getTmdbId()).isNull();
        assertThat(stored.getMatchCandidates()).isEqualTo("[{\"tmdbId\":949,\"title\":\"Heat\",\"year\":1995,"
            + "\"runtimeMinutes\":170,\"posterPath\":\"/p.jpg\",\"score\":100}]");
    }

    @Test
    void aTitleSearchMatchTheGuardRefusesKeepsTheMatchersCandidatesAndTheirScores() {
        existingFilmWithADifferentTitle();
        List<Candidate> candidates = List.of(new Candidate(949, "Heat", 1995, 170, "/p.jpg", 85),
            new Candidate(950, "Heat 2", 2020, null, null, 61));

        Film stored = addHeat(new MatchOutcome(Status.MATCHED, heat(), candidates));

        assertThat(stored.getMatchStatus()).isEqualTo(MatchStatus.NEEDS_MATCH);
        assertThat(stored.getMatchCandidates()).isEqualTo("[{\"tmdbId\":949,\"title\":\"Heat\",\"year\":1995,"
            + "\"runtimeMinutes\":170,\"posterPath\":\"/p.jpg\",\"score\":85},{\"tmdbId\":950,\"title\":\"Heat 2\","
            + "\"year\":2020,\"runtimeMinutes\":null,\"posterPath\":null,\"score\":61}]");
    }

    @Test
    void aMatchNoFilmHoldsYetIsNotRefusedAndIsApplied() {
        when(films.findByTmdbIdOrderByIdAsc(949L)).thenReturn(List.of());

        Film stored = addHeat(new MatchOutcome(Status.MATCHED, heat(), List.of()));

        assertThat(stored.getMatchStatus()).isEqualTo(MatchStatus.MATCHED);
        assertThat(stored.getTmdbId()).isEqualTo(949L);
        assertThat(stored.getMatchCandidates()).isNull();
    }

    private Film mergedFilm(long id) {
        Film film = film(id, "Heat", 1995, NOW);
        when(films.findById(id)).thenReturn(Optional.of(film));
        return film;
    }

    private static UserFilmChoice choice(long userId, String quality) {
        UserFilmChoice choice = new UserFilmChoice(userId, 1L);
        choice.setQuality(quality);
        return choice;
    }

    @Test
    void aMergeMovesEachUsersChoicesUnlessTheyHaveTheirOwnThereAndTheSharedDefaultLikewise() {
        mergedFilm(1L);
        mergedFilm(2L);
        FilmPreference shared = new FilmPreference(1L);
        shared.setDefaultEditionId(10L);
        when(preferences.findById(1L)).thenReturn(Optional.of(shared));
        when(preferences.findById(2L)).thenReturn(Optional.empty());
        UserFilmChoice owner = choice(1L, "720p");
        UserFilmChoice viewer = choice(2L, "480p");
        when(choices.findByFilmId(1L)).thenReturn(List.of(owner, viewer));
        when(choices.existsById(new UserFilmChoice.Key(1L, 2L))).thenReturn(true);
        when(choices.existsById(new UserFilmChoice.Key(2L, 2L))).thenReturn(false);

        ingest.merge(1L, 2L);

        ArgumentCaptor<UserFilmChoice> moved = ArgumentCaptor.forClass(UserFilmChoice.class);
        verify(choices).save(moved.capture());
        assertThat(moved.getValue().getUserId()).isEqualTo(2L);
        assertThat(moved.getValue().getFilmId()).isEqualTo(2L);
        assertThat(moved.getValue().getQuality()).isEqualTo("480p");
        verify(choices).delete(owner);
        verify(choices).delete(viewer);
        ArgumentCaptor<FilmPreference> movedDefault = ArgumentCaptor.forClass(FilmPreference.class);
        verify(preferences).save(movedDefault.capture());
        assertThat(movedDefault.getValue().getFilmId()).isEqualTo(2L);
        assertThat(movedDefault.getValue().getDefaultEditionId()).isEqualTo(10L);
        verify(preferences).delete(shared);
    }

    @Test
    void aRefreshThatLosesAStreamClearsEveryUsersChoiceOfItAndKeepsTheRest() {
        Film film = film(1L, "Heat", 1995, NOW);
        MediaFile heatFile = file(edition(film, 10L, "Original", 100 * 60_000L, null), "Heat.m4v");
        heatFile.getAudioStreams().get(0).setId(100L);
        heatFile.getSubtitleStreams().get(0).setId(300L);
        when(files.findById(5L)).thenReturn(Optional.of(heatFile));
        UserFilmChoice owner = choice(1L, "720p");
        owner.setAudioStreamId(100L);
        owner.setSubtitle("300");
        UserFilmChoice viewer = choice(2L, "480p");
        viewer.setAudioStreamId(999L);
        viewer.setSubtitle("off");
        when(choices.findByFilmId(1L)).thenReturn(List.of(owner, viewer));

        ingest.refresh(5L, new FoundFile("Heat.m4v", 11, NOW, NOW, false), Playability.PLAYABLE,
            new ProbeResult(100 * 60_000L, "mp4", "H.264", 1920, 800, 9_000_000L, List.of(), List.of(),
                new ProbeResult.Tags(null, null, null, null, null), false, "yuv420p"));

        assertThat(owner.getAudioStreamId()).isNull();
        assertThat(owner.getSubtitle()).isNull();
        assertThat(owner.getQuality()).isEqualTo("720p");
        assertThat(viewer.getAudioStreamId()).isEqualTo(999L);
        assertThat(viewer.getSubtitle()).isEqualTo("off");
    }

    private static MovieDetails remake(String imdbId) {
        return new MovieDetails(2, "New", "New", null, null, 90, List.of(), null, null, 1, List.of(), List.of(), null,
            imdbId);
    }

    private static Film matched(FullNeedChoice choice) {
        Film film = film(5L, "Old", 1973, NOW);
        film.setOverview("Old story");
        film.setImdbId("tt0000001");
        film.setImdbRating(new BigDecimal("7.0"));
        film.setImdbVotes(10);
        film.setRtScore(50);
        film.setRtUrl("https://example.org/old");
        film.setRatingsFetchedAt(NOW);
        film.setOsForcedCount(1);
        film.setFullNeedOwner(choice);
        return film;
    }

    @Test
    void forgettingTheOldMatchClearsYearStoryAndEverythingHungOnItsImdbIdWhenTheNewFilmHasNone() {
        long id = 5;
        for (String none : new String[] {null, "  ", "tt12345678901234567"}) {
            Film film = matched(null);
            film.setId(++id);

            ingest.forgetOldMatch(film, remake(none));

            assertThat(film.getYear()).isNull();
            assertThat(film.getOverview()).isNull();
            assertThat(film.getImdbId()).isNull();
            assertThat(film.getImdbRating()).isNull();
            assertThat(film.getImdbVotes()).isNull();
            assertThat(film.getRtScore()).isNull();
            assertThat(film.getRtUrl()).isNull();
            assertThat(film.getRatingsFetchedAt()).isNull();
            assertThat(film.getOsForcedCount()).isNull();
            verify(films).clearOpenSubtitles(id);
            verify(films).deleteOpenSubtitlesDownloads(id);
        }
    }

    @Test
    void forgettingTheOldMatchLeavesTheImdbIdToApplyMovieWhenTheNewFilmHasOne() {
        Film film = matched(null);

        ingest.forgetOldMatch(film, remake("tt0000002"));

        assertThat(film.getImdbId()).isEqualTo("tt0000001");
        assertThat(film.getRatingsFetchedAt()).isEqualTo(NOW);
        assertThat(film.getYear()).isNull();
        verifyNoInteractions(films);
    }

    @Test
    void forgettingTheOldMatchDropsOnlyTheNoSubtitlesExistChoice() {
        Film film = matched(FullNeedChoice.NONE_EXIST);
        ingest.forgetOldMatch(film, remake("tt0000002"));
        assertThat(film.getFullNeedOwner()).isNull();

        for (FullNeedChoice kept : new FullNeedChoice[] {FullNeedChoice.NEEDED, FullNeedChoice.NOT_NEEDED}) {
            Film other = matched(kept);
            ingest.forgetOldMatch(other, remake("tt0000002"));
            assertThat(other.getFullNeedOwner()).isEqualTo(kept);
        }
    }
}
