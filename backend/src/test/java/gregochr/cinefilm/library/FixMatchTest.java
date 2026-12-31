package gregochr.cinefilm.library;

import static gregochr.cinefilm.TestData.CLOCK;
import static gregochr.cinefilm.TestData.MIN;
import static gregochr.cinefilm.TestData.NOW;
import static gregochr.cinefilm.TestData.edition;
import static gregochr.cinefilm.TestData.file;
import static gregochr.cinefilm.TestData.film;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import gregochr.cinefilm.ApiTestBase;
import gregochr.cinefilm.TestData;
import gregochr.cinefilm.config.BadRequestException;
import gregochr.cinefilm.config.ConflictException;
import gregochr.cinefilm.config.NotFoundException;
import gregochr.cinefilm.config.ServiceUnavailableException;
import gregochr.cinefilm.film.ChristmasChoice;
import gregochr.cinefilm.film.ChristmasOverride;
import gregochr.cinefilm.film.ChristmasOverrideRepository;
import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.film.Film;
import gregochr.cinefilm.film.ForcedNeedChoice;
import gregochr.cinefilm.film.FullNeedChoice;
import gregochr.cinefilm.film.GroupingChange;
import gregochr.cinefilm.film.GroupingChangeRepository;
import gregochr.cinefilm.film.GroupingChanges;
import gregochr.cinefilm.film.MatchStatus;
import gregochr.cinefilm.library.AdminDtos.MatchApplied;
import gregochr.cinefilm.library.AdminDtos.MatchResultDto;
import gregochr.cinefilm.library.AdminDtos.MatchSearchDto;
import gregochr.cinefilm.playback.PlaybackState;
import gregochr.cinefilm.subtitle.SubtitleSidecar;
import gregochr.cinefilm.subtitle.SubtitleSidecarRepository;
import gregochr.cinefilm.tmdb.TmdbApi;
import gregochr.cinefilm.tmdb.TmdbModels.Credit;
import gregochr.cinefilm.tmdb.TmdbModels.MovieDetails;
import gregochr.cinefilm.tmdb.TmdbModels.SearchHit;
import gregochr.cinefilm.tmdb.TmdbUnavailableException;
import jakarta.persistence.EntityManager;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** Fix match over real repositories and a fake TMDB. */
class FixMatchTest extends ApiTestBase {

    @Autowired
    private LibraryIngest ingest;

    @Autowired
    private EditionJoin join;

    @Autowired
    private GroupingChangeRepository groupingChanges;

    @Autowired
    private PlatformTransactionManager transactions;

    @Autowired
    private SubtitleSidecarRepository sidecars;

    @Autowired
    private ChristmasOverrideRepository overrides;

    @Autowired
    private EntityManager em;

    private TmdbApi tmdb;
    private LibraryLock lock;
    private ApplicationEventPublisher events = mock(ApplicationEventPublisher.class);
    private FixMatch fix;

    @BeforeEach
    void setUp() {
        tmdb = mock(TmdbApi.class);
        lock = new LibraryLock();
        fix = new FixMatch(tmdb, films, preferences, ingest, join, groupingChanges, lock, transactions, CLOCK,
            events);
    }

    private static MovieDetails movie(long id, String title, int year) {
        return new MovieDetails(id, title, title, year, "About " + title, 93, List.of("Horror"), "/p" + id + ".jpg",
            "/b" + id + ".jpg", 5.0, List.of(new Credit(900 + id, "Robin Hardy", null, null)),
            List.of(new Credit(800 + id, "Edward Woodward", null, "Sgt Howie"),
                new Credit(700 + id, "Christopher Lee", null, "Lord Summerisle")), null);
    }

    private Film unmatched(String title, String path) {
        Film film = film(null, title, null, NOW);
        film.setMatchStatus(MatchStatus.NEEDS_MATCH);
        film.setMatchCandidates("[]");
        file(edition(film, null, "Original", 93 * MIN, null), path);
        return save(film);
    }

    @Test
    void searchReturnsAtMostEightResultsWithTheirDetailsAndNeverFetchesTheRest() {
        List<SearchHit> hits = new ArrayList<>();
        for (long id = 1; id <= 10; id++) {
            hits.add(new SearchHit(id, "Wicker " + id, "Wicker " + id, 1973, 1.0, "/h" + id + ".jpg"));
            when(tmdb.movie(id)).thenReturn(Optional.of(movie(id, "Wicker " + id, 1973)));
        }
        when(tmdb.search("The Wicker Man", 1973)).thenReturn(hits);
        Film film = unmatched("The Wicker Man", "The Wicker Man.m4v");

        List<MatchResultDto> results = fix.search(film.getId(), "  The Wicker Man ", 1973).results();

        assertThat(results).hasSize(8);
        assertThat(results.get(0)).isEqualTo(new MatchResultDto(1, "Wicker 1", 1973, 93, "/p1.jpg", "Robin Hardy",
            List.of("Edward Woodward", "Christopher Lee"), false));
        verify(tmdb, never()).movie(9);
        assertThat(lock.holder()).as("the lock is given back").isNull();
    }

    @Test
    void searchSkipsAHitTmdbHasNoDetailsFor() {
        when(tmdb.search("Dune", null)).thenReturn(List.of(new SearchHit(1, "A", "A", 1984, 1, null),
            new SearchHit(2, "B", "B", 2021, 1, null)));
        when(tmdb.movie(1)).thenReturn(Optional.empty());
        when(tmdb.movie(2)).thenReturn(Optional.of(movie(2, "B", 2021)));
        Film film = unmatched("Dune", "Dune.m4v");

        assertThat(fix.search(film.getId(), "Dune", null).results()).extracting(MatchResultDto::tmdbId)
            .containsExactly(2L);
    }

    @Test
    void aMovieWithNoDirectorOrCastStillListsWithoutThem() {
        when(tmdb.search("X", null)).thenReturn(List.of(new SearchHit(3, "X", "X", null, 1, null)));
        when(tmdb.movie(3)).thenReturn(Optional.of(new MovieDetails(3, "X", "X", null, null, null, List.of(), null,
            null, 1, List.of(), List.of(), null)));
        Film film = unmatched("X", "X.m4v");

        assertThat(fix.search(film.getId(), "X", null).results()).singleElement().satisfies(r -> {
            assertThat(r.director()).isNull();
            assertThat(r.cast()).isEmpty();
            assertThat(r.runtimeMinutes()).isNull();
        });
    }

    @Test
    void aBlankQueryIsRefusedBeforeAnythingIsTried() {
        assertThatThrownBy(() -> fix.search(1L, "   ", null)).isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> fix.search(1L, null, null)).isInstanceOf(BadRequestException.class);
        verifyNoInteractions(tmdb);
    }

    @Test
    void searchForAnUnknownFilmIs404BeforeTmdbIsAsked() {
        assertThatThrownBy(() -> fix.search(9999L, "Dune", null)).isInstanceOf(NotFoundException.class)
            .hasMessage("No film 9999");
        verifyNoInteractions(tmdb);
        assertThat(lock.holder()).isNull();
    }

    @Test
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    void searchReadsTheFilesLengthInItsOwnTransactionWhenTheCallerHasNone() {
        // Outside the base class's rollback transaction: the lazy editions are only readable inside the search's own.
        when(tmdb.search("Dune", null)).thenReturn(List.of(new SearchHit(1, "A", "A", 2021, 1, null),
            new SearchHit(2, "B", "B", 2021, 1, null)));
        when(tmdb.movie(1)).thenReturn(Optional.of(movie(1, "A", 2021)));
        when(tmdb.movie(2)).thenReturn(Optional.of(new MovieDetails(2, "B", "B", 2021, "About B", 120, List.of(),
            "/p2.jpg", "/b2.jpg", 5.0, List.of(), List.of(), null)));
        Film film = unmatched("Dune", "Dune.m4v");
        try {
            MatchSearchDto answer = fix.search(film.getId(), "Dune", null);

            assertThat(answer.fileRuntimeMs()).isEqualTo(93 * MIN);
            assertThat(answer.suggestedTmdbId()).isEqualTo(1L);
            assertThat(answer.suggestedBecause()).isEqualTo("runtime");
        } finally {
            films.deleteById(film.getId());
        }
    }

    @Test
    void searchDuringAScanStillWorksBecauseItOnlyReadsTmdb() {
        when(tmdb.search("Dune", null)).thenReturn(List.of(new SearchHit(2, "B", "B", 2021, 1, null)));
        when(tmdb.movie(2)).thenReturn(Optional.of(movie(2, "B", 2021)));
        Film film = unmatched("Dune", "Dune.m4v");
        lock.tryAcquire(LibraryLock.SCAN);

        assertThat(fix.search(film.getId(), "Dune", null).results()).hasSize(1);
        assertThat(lock.holder()).as("the scan keeps its lock").isEqualTo(LibraryLock.SCAN);
    }

    @Test
    void searchWhenTmdbIsUnavailableIs503AndReleasesTheLock() {
        when(tmdb.search("Dune", null)).thenThrow(new TmdbUnavailableException("down", null));
        Film film = unmatched("Dune", "Dune.m4v");

        assertThatThrownBy(() -> fix.search(film.getId(), "Dune", null))
            .isInstanceOf(ServiceUnavailableException.class);
        assertThat(lock.holder()).isNull();
    }

    @Test
    void applyingAMatchSettlesTheFilmFromTmdbAndConfirmsIt() {
        when(tmdb.movie(16307)).thenReturn(Optional.of(movie(16307, "The Wicker Man", 1973)));
        Film film = unmatched("Wicker Man", "Wicker Man.m4v");

        MatchApplied applied = fix.apply(film.getId(), 16307L);

        assertThat(applied).isEqualTo(new MatchApplied(film.getId(), false));
        Film saved = films.findById(film.getId()).orElseThrow();
        assertThat(saved.getTmdbId()).isEqualTo(16307L);
        assertThat(saved.getTitle()).isEqualTo("The Wicker Man");
        assertThat(saved.getYear()).isEqualTo(1973);
        assertThat(saved.getMatchStatus()).isEqualTo(MatchStatus.MATCHED);
        assertThat(saved.getMatchCandidates()).isNull();
        assertThat(saved.isEditionsConfirmed()).isTrue();
        assertThat(saved.getCredits()).hasSize(3);
        assertThat(lock.holder()).isNull();
    }

    @Test
    void applyingAMatchAnotherFilmAlreadyHasJoinsThisFilmIntoItWithoutTheGuard() {
        Film existing = film(null, "The Wicker Man", 1973, NOW);
        existing.setTmdbId(16307L);
        existing.setMatchStatus(MatchStatus.MATCHED);
        file(edition(existing, null, "Original", 93 * MIN, null), "The Wicker Man.m4v");
        existing = save(existing);
        Film other = unmatched("Summerisle", "Summerisle Cut.m4v");
        Long otherEdition = other.getEditions().get(0).getId();
        when(tmdb.movie(16307)).thenReturn(Optional.of(movie(16307, "The Wicker Man", 1973)));
        assertThat(GroupingGuard.sameFilm("The Wicker Man.m4v", "Summerisle Cut.m4v")).isFalse();

        MatchApplied applied = fix.apply(other.getId(), 16307L);

        assertThat(applied).isEqualTo(new MatchApplied(existing.getId(), true));
        assertThat(films.findById(other.getId())).isEmpty();
        Film survivor = films.findById(existing.getId()).orElseThrow();
        assertThat(survivor.isEditionsConfirmed()).isTrue();
        assertThat(survivor.getEditions()).hasSize(2).extracting(e -> e.getId()).contains(otherEdition);
        assertThat(GroupingChanges.all(groupingChanges)).singleElement().satisfies(change -> {
            assertThat(change.getKind()).isEqualTo(GroupingChange.JOIN);
            assertThat(change.getSummary()).isEqualTo(
                "You joined \"Summerisle\" into \"The Wicker Man\" with Fix match");
        });
    }

    @Test
    void applyingTheMatchTheFilmAlreadyHasJustConfirmsIt() {
        Film film = unmatched("Wicker Man", "Wicker Man.m4v");
        film.setTmdbId(16307L);
        when(tmdb.movie(16307)).thenReturn(Optional.of(movie(16307, "The Wicker Man", 1973)));

        assertThat(fix.apply(film.getId(), 16307L).joined()).isFalse();
        assertThat(films.findById(film.getId()).orElseThrow().isEditionsConfirmed()).isTrue();
    }

    @Test
    void applyNeedsATmdbIdAnExistingFilmAndAFilmTmdbKnows() {
        Film film = unmatched("Dune", "Dune.m4v");
        when(tmdb.movie(5)).thenReturn(Optional.empty());

        assertThatThrownBy(() -> fix.apply(film.getId(), null)).isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> fix.apply(9999L, 5L)).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> fix.apply(film.getId(), 5L)).isInstanceOf(NotFoundException.class);
        assertThat(films.findById(film.getId()).orElseThrow().isEditionsConfirmed()).isFalse();
    }

    @Test
    void aFilmLeftUnmatchedIsListedAndPutBackReturnsItToToDo() {
        Film film = unmatched("Home video", "Home video.m4v");
        fix.leaveUnmatched(film.getId());

        assertThat(fix.leftUnmatched()).singleElement().satisfies(left -> {
            assertThat(left.id()).isEqualTo(film.getId());
            assertThat(left.title()).isEqualTo("Home video");
        });

        fix.putBack(film.getId());

        assertThat(fix.leftUnmatched()).isEmpty();
        assertThat(films.findById(film.getId()).orElseThrow().getMatchStatus()).isEqualTo(MatchStatus.NEEDS_MATCH);
        assertThat(films.findNeedingMatch()).extracting(Film::getId).containsExactly(film.getId());
        assertThatThrownBy(() -> fix.putBack(film.getId())).isInstanceOf(ConflictException.class)
            .hasMessage("This film is not left unmatched");
    }

    @Test
    void aFilmLeftUnmatchedIsNotListedAndFixMatchStillMatchesIt() {
        when(tmdb.movie(5)).thenReturn(Optional.of(movie(5, "Dune", 1984)));
        Film film = unmatched("Home video", "Home video.m4v");

        fix.leaveUnmatched(film.getId());

        Film left = films.findById(film.getId()).orElseThrow();
        assertThat(left.getMatchStatus()).isEqualTo(MatchStatus.LEFT_UNMATCHED);
        assertThat(films.findNeedingMatch()).isEmpty();
        assertThat(films.countNeedingMatch()).isZero();

        fix.apply(film.getId(), 5L);

        Film matched = films.findById(film.getId()).orElseThrow();
        assertThat(matched.getMatchStatus()).isEqualTo(MatchStatus.MATCHED);
        assertThat(matched.getTmdbId()).isEqualTo(5L);
    }

    @Test
    void applyWhileAScanRunsIsA409AndChangesNothing() {
        Film film = unmatched("Dune", "Dune.m4v");
        lock.tryAcquire(LibraryLock.SCAN);

        assertThatThrownBy(() -> fix.apply(film.getId(), 5L)).isInstanceOf(ConflictException.class)
            .hasMessage("A scan is running");
        verify(tmdb, never()).movie(5);
    }

    @Test
    void applyWhenTmdbIsUnavailableIs503AndChangesNothing() {
        when(tmdb.movie(5)).thenThrow(new TmdbUnavailableException("down", null));
        Film film = unmatched("Dune", "Dune.m4v");

        assertThatThrownBy(() -> fix.apply(film.getId(), 5L)).isInstanceOf(ServiceUnavailableException.class);
        assertThat(films.findById(film.getId()).orElseThrow().getMatchStatus()).isEqualTo(MatchStatus.NEEDS_MATCH);
        assertThat(lock.holder()).isNull();
    }

    @Test
    void aLongTitleDoesNotBreakTheJoinLine() {
        String title = "T".repeat(255);
        Film existing = film(null, title, 1973, NOW);
        existing.setTmdbId(7L);
        file(edition(existing, null, "Original", 93 * MIN, null), "a/T.m4v");
        existing = save(existing);
        Film other = unmatched(title, "b/U.m4v");
        when(tmdb.movie(7)).thenReturn(Optional.of(movie(7, title, 1973)));

        fix.apply(other.getId(), 7L);

        assertThat(GroupingChanges.all(groupingChanges).get(0).getSummary()).hasSize(500);
    }

    @Test
    void joiningIntoAnotherFilmWithFixMatchBringsTheOwnersForcedNeedChoiceAcross() {
        Film existing = film(null, "The Wicker Man", 1973, NOW);
        existing.setTmdbId(16307L);
        existing.setMatchStatus(MatchStatus.MATCHED);
        file(edition(existing, null, "Original", 93 * MIN, null), "The Wicker Man.m4v");
        existing = save(existing);
        Film other = unmatched("Summerisle", "Summerisle Cut.m4v");
        other.setForcedNeedOwner(ForcedNeedChoice.NOT_NEEDED);
        films.saveAndFlush(other);
        when(tmdb.movie(16307)).thenReturn(Optional.of(movie(16307, "The Wicker Man", 1973)));

        fix.apply(other.getId(), 16307L);

        assertThat(films.findById(existing.getId()).orElseThrow().getForcedNeedOwner())
            .isEqualTo(ForcedNeedChoice.NOT_NEEDED);
    }

    /** A film matched to TMDB 1 with everything a match leaves on it, and two editions of 1973 and 1990. */
    private Film matchedFilm(FullNeedChoice choice) {
        Film film = film(null, "The Old Lantern", 1973, NOW);
        film.setTmdbId(1L);
        film.setOverview("Old story");
        film.setImdbId("tt0000001");
        film.setImdbRating(new BigDecimal("7.0"));
        film.setRatingsFetchedAt(NOW);
        film.setOsForcedCount(1);
        film.setOsSearchedImdbId("tt0000001");
        film.setFullNeedOwner(choice);
        file(edition(film, null, "Original", 93 * MIN, 80 * MIN), "Lantern.m4v");
        Edition restored = edition(film, null, "Restored", 93 * MIN, null);
        restored.setYear(1990);
        file(restored, "Lantern Restored.m4v");
        return films.saveAndFlush(film);
    }

    private SubtitleSidecar sidecar(Film film, String path, boolean download) {
        SubtitleSidecar row = new SubtitleSidecar();
        row.setPath(path);
        row.setSizeBytes(10);
        row.setModifiedAt(NOW);
        row.setMediaFileId(film.getEditions().get(0).originalParts().get(0).getId());
        row.setCuesText("1\n00:00:10,000 --> 00:00:12,000\nHello\n\n");
        row.setCueCount(1);
        row.setParseReport("ok");
        row.setUpdatedAt(NOW);
        if (download) {
            row.setOrigin(SubtitleSidecar.Origin.OPENSUBTITLES);
            row.setOpenSubtitlesFileId(5011L);
            row.setImdbId(film.getImdbId());
        }
        return sidecars.saveAndFlush(row);
    }

    /** TMDB's film 2 with no year, story or IMDb id. */
    private void tmdbHasABareRemake() {
        when(tmdb.movie(2)).thenReturn(Optional.of(new MovieDetails(2, "The New Lantern", "The New Lantern", null,
            null, 93, List.of(), null, null, 1.0, List.of(), List.of(), null)));
    }

    private void apply(Long filmId, long tmdbId) {
        em.flush();
        em.clear();
        fix.apply(filmId, tmdbId);
        em.flush();
        em.clear();
    }

    @Test
    void aRematchClearsWhatTheOldMatchLeftAndKeepsWhatBelongsToTheFile() {
        Film film = matchedFilm(FullNeedChoice.NONE_EXIST);
        Long editionId = film.getEditions().get(0).getId();
        SubtitleSidecar download = sidecar(film, "opensubtitles:1:5011", true);
        SubtitleSidecar owners = sidecar(film, "Lantern.en.srt", false);
        saveState(TestData.state(film.getEditions().get(0), 5 * MIN, false, NOW, null));
        choices.save(ownerChoice(film.getId()));
        overrides.save(new ChristmasOverride(1L, ChristmasChoice.INCLUDE, NOW));
        tmdbHasABareRemake();

        apply(film.getId(), 2);

        Film saved = films.findById(film.getId()).orElseThrow();
        assertThat(saved.getYear()).isNull();
        assertThat(saved.getOverview()).isNull();
        assertThat(saved.getImdbId()).isNull();
        assertThat(saved.getImdbRating()).isNull();
        assertThat(saved.getRatingsFetchedAt()).isNull();
        assertThat(saved.getOsForcedCount()).isNull();
        assertThat(saved.getOsSearchedImdbId()).isNull();
        assertThat(saved.getFullNeedOwner()).isNull();
        assertThat(saved.getEditions()).extracting(Edition::getYear).containsExactly(null, 1990);
        assertThat(saved.getEditions().get(0).getCreditsMarkerMs()).isEqualTo(80 * MIN);
        assertThat(sidecars.findById(download.getId())).isEmpty();
        assertThat(sidecars.findById(owners.getId())).isPresent();
        assertThat(states.findById(TestData.key(editionId))).get()
            .extracting(PlaybackState::getPositionMs).isEqualTo(5 * MIN);
        assertThat(findOwnerChoice(film.getId())).isPresent();
        assertThat(overrides.findById(1L)).isPresent();
        assertThat(overrides.findById(2L)).isEmpty();
    }

    @Test
    void aRematchKeepsTheOwnersChoiceThatSubtitlesAreNotNeeded() {
        Film film = matchedFilm(FullNeedChoice.NOT_NEEDED);
        tmdbHasABareRemake();

        apply(film.getId(), 2);

        assertThat(films.findById(film.getId()).orElseThrow().getFullNeedOwner())
            .isEqualTo(FullNeedChoice.NOT_NEEDED);
    }

    @Test
    void applyingTheSameIdClearsNothing() {
        Film film = matchedFilm(FullNeedChoice.NONE_EXIST);
        SubtitleSidecar download = sidecar(film, "opensubtitles:1:5011", true);
        when(tmdb.movie(1)).thenReturn(Optional.of(new MovieDetails(1, "The Old Lantern", "The Old Lantern", null,
            null, 93, List.of(), null, null, 1.0, List.of(), List.of(), null)));

        apply(film.getId(), 1);

        Film saved = films.findById(film.getId()).orElseThrow();
        assertThat(saved.getYear()).isEqualTo(1973);
        assertThat(saved.getOverview()).isEqualTo("Old story");
        assertThat(saved.getImdbId()).isEqualTo("tt0000001");
        assertThat(saved.getFullNeedOwner()).isEqualTo(FullNeedChoice.NONE_EXIST);
        assertThat(sidecars.findById(download.getId())).isPresent();
    }

    @Test
    void aFirstMatchKeepsTheStoryTheFileGaveWhenTmdbHasNone() {
        Film film = unmatched("Lantern", "Lantern.m4v");
        film.setOverview("From the file");
        tmdbHasABareRemake();

        apply(film.getId(), 2);

        assertThat(films.findById(film.getId()).orElseThrow().getOverview()).isEqualTo("From the file");
    }

    @Test
    void aJoinDropsTheJoinedFilmsForeignDownloadsAndMovesItsEditionYears() {
        Film survivor = film(null, "The New Lantern", 2004, NOW);
        survivor.setTmdbId(2L);
        survivor.setImdbId("tt0000002");
        file(edition(survivor, null, "Original", 93 * MIN, null), "New.m4v");
        survivor = films.saveAndFlush(survivor);
        Film joined = matchedFilm(null);
        SubtitleSidecar foreign = sidecar(joined, "opensubtitles:1:5011", true);
        SubtitleSidecar kept = sidecar(survivor, "opensubtitles:2:5011", true);
        tmdbHasABareRemake();

        apply(joined.getId(), 2);

        assertThat(sidecars.findById(foreign.getId())).isEmpty();
        assertThat(sidecars.findById(kept.getId())).isPresent();
        assertThat(films.findById(survivor.getId()).orElseThrow().getEditions()).extracting(Edition::getYear)
            .containsExactlyInAnyOrder(2004, 2004, 1990);
    }

    @Test
    void searchMarksAFilmAnotherHoldsButNotTheOneThisFilmHolds() {
        Film film = matchedFilm(null);
        Film other = film(null, "The New Lantern", 2004, NOW);
        other.setTmdbId(2L);
        films.saveAndFlush(other);
        when(tmdb.search("Lantern", null)).thenReturn(List.of(new SearchHit(1, "A", "A", 1973, 1, null),
            new SearchHit(2, "B", "B", 2004, 1, null)));
        when(tmdb.movie(1)).thenReturn(Optional.of(movie(1, "A", 1973)));
        when(tmdb.movie(2)).thenReturn(Optional.of(movie(2, "B", 2004)));

        MatchSearchDto answer = fix.search(film.getId(), "Lantern", null);

        assertThat(answer.results()).extracting(MatchResultDto::inLibrary).containsExactly(false, true);
        assertThat(answer.currentTmdbId()).isEqualTo(1L);
    }
}
