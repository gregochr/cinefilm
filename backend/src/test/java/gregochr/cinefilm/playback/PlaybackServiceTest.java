package gregochr.cinefilm.playback;

import static gregochr.cinefilm.TestData.CLOCK;
import static gregochr.cinefilm.TestData.MIN;
import static gregochr.cinefilm.TestData.NOW;
import static gregochr.cinefilm.TestData.edition;
import static gregochr.cinefilm.TestData.film;
import static gregochr.cinefilm.TestData.state;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

import gregochr.cinefilm.auth.AppUser;
import gregochr.cinefilm.config.BadRequestException;
import gregochr.cinefilm.config.NotFoundException;
import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.film.EditionRepository;
import gregochr.cinefilm.film.Film;
import gregochr.cinefilm.playback.PlaybackDtos.HiddenResponse;
import gregochr.cinefilm.playback.PlaybackDtos.PlaybackSnapshot;
import gregochr.cinefilm.playback.PlaybackDtos.ProgressResponse;
import gregochr.cinefilm.playback.PlaybackDtos.WatchedResponse;
import gregochr.cinefilm.search.LibraryChanged;
import java.time.Duration;
import java.time.Instant;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.dao.DataIntegrityViolationException;

@ExtendWith(MockitoExtension.class)
class PlaybackServiceTest {

    private static final long FILM_ID = 7L;
    private static final long WITH_MARKER = 70L;
    private static final long WITHOUT_MARKER = 71L;
    private static final long VIEWER = 2L;

    @Mock
    private EditionRepository editions;

    @Mock
    private PlaybackStateRepository states;

    @Mock
    private PreferencesService preferences;

    @Mock
    private ApplicationEventPublisher events;

    private PlaybackService service;
    private Edition withMarker;
    private Edition withoutMarker;

    @BeforeEach
    void setUp() {
        service = new PlaybackService(editions, states, preferences, CLOCK, events);
        Film film = film(FILM_ID, "Blade Runner", 1982, NOW);
        withMarker = edition(film, WITH_MARKER, "The Final Cut", 100 * MIN, 90 * MIN);
        withoutMarker = edition(film, WITHOUT_MARKER, "Theatrical Cut", 100 * MIN, null);
    }

    /** Makes the repository know the edition; with no stored playback state yet unless a test adds one. */
    private Edition use(Edition edition) {
        when(editions.findById(edition.getId())).thenReturn(Optional.of(edition));
        return edition;
    }

    private void stored(PlaybackState state) {
        when(states.findForUpdate(AppUser.OWNER_ID, state.getEditionId())).thenReturn(Optional.of(state));
    }

    /** An edition the user has never played: the row is made, unplayed, before it is read back. */
    private void unplayed(Edition edition) {
        use(edition);
        stored(new PlaybackState(AppUser.OWNER_ID, edition.getId()));
    }

    private PlaybackState saved() {
        ArgumentCaptor<PlaybackState> captor = ArgumentCaptor.forClass(PlaybackState.class);
        verify(states).save(captor.capture());
        return captor.getValue();
    }

    // reportProgress: validation

    @Test
    void progressWithoutAPositionIsRejectedBeforeAnythingIsSaved() {
        assertThatThrownBy(() -> service.reportProgress(AppUser.OWNER_ID, WITH_MARKER, null))
            .isInstanceOf(BadRequestException.class)
            .hasMessage("positionMs must be a non-negative number");
        verifyNoMoreInteractions(states);
    }

    @Test
    void aNegativePositionIsRejected() {
        assertThatThrownBy(() -> service.reportProgress(AppUser.OWNER_ID, WITH_MARKER, -1L))
            .isInstanceOf(BadRequestException.class)
            .hasMessage("positionMs must be a non-negative number");
        verifyNoMoreInteractions(states);
    }

    @Test
    void aPositionOfZeroIsAllowed() {
        unplayed(withMarker);

        ProgressResponse response = service.reportProgress(AppUser.OWNER_ID, WITH_MARKER, 0L);

        assertThat(response).isEqualTo(new ProgressResponse(0, false));
    }

    @Test
    void progressForAnUnknownEditionIsNotFound() {
        assertThatThrownBy(() -> service.reportProgress(AppUser.OWNER_ID, 999L, 5L))
            .isInstanceOf(NotFoundException.class)
            .hasMessage("No such edition");
    }

    // reportProgress: the watched rule at its boundaries

    @Test
    void oneMillisecondBeforeTheCreditsMarkerIsNotWatched() {
        unplayed(withMarker);

        ProgressResponse response = service.reportProgress(AppUser.OWNER_ID, WITH_MARKER, 90 * MIN - 1);

        assertThat(response).isEqualTo(new ProgressResponse(90 * MIN - 1, false));
        PlaybackState state = saved();
        assertThat(state.getUserId()).isEqualTo(AppUser.OWNER_ID);
        assertThat(state.getEditionId()).isEqualTo(WITH_MARKER);
        assertThat(state.getPositionMs()).isEqualTo(90 * MIN - 1);
        assertThat(state.isWatched()).isFalse();
        assertThat(state.getWatchedAt()).isNull();
        assertThat(state.getLastPlayedAt()).isEqualTo(NOW);
    }

    @Test
    void exactlyAtTheCreditsMarkerIsWatchedAndResetsThePosition() {
        unplayed(withMarker);

        ProgressResponse response = service.reportProgress(AppUser.OWNER_ID, WITH_MARKER, 90 * MIN);

        assertThat(response).isEqualTo(new ProgressResponse(0, true));
        PlaybackState state = saved();
        assertThat(state.isWatched()).isTrue();
        assertThat(state.getPositionMs()).isZero();
        assertThat(state.getWatchedAt()).isEqualTo(NOW);
        assertThat(state.getLastPlayedAt()).isEqualTo(NOW);
    }

    @Test
    void withoutAMarkerNinetyTwoPercentOfTheRuntimeDecides() {
        unplayed(withoutMarker);

        assertThat(service.reportProgress(AppUser.OWNER_ID, WITHOUT_MARKER, 92 * MIN - 1).watched()).isFalse();
        assertThat(service.reportProgress(AppUser.OWNER_ID, WITHOUT_MARKER, 92 * MIN).watched()).isTrue();
    }

    @Test
    void progressRemembersWhichEditionOfTheFilmWasPlayed() {
        unplayed(withoutMarker);

        service.reportProgress(AppUser.OWNER_ID, WITHOUT_MARKER, MIN);

        verify(preferences).rememberLastEdition(AppUser.OWNER_ID, FILM_ID, WITHOUT_MARKER);
    }

    // reportProgress: an existing state

    @Test
    void creditsPlayingOutOnAWatchedEditionKeepTheOriginalWatchedAt() {
        use(withMarker);
        Instant firstWatched = NOW.minus(Duration.ofDays(400));
        stored(state(withMarker, 0, true, firstWatched, firstWatched));

        ProgressResponse response = service.reportProgress(AppUser.OWNER_ID, WITH_MARKER, 99 * MIN);

        assertThat(response).isEqualTo(new ProgressResponse(0, true));
        PlaybackState state = saved();
        assertThat(state.getWatchedAt()).isEqualTo(firstWatched);
        assertThat(state.getLastPlayedAt()).isEqualTo(NOW);
    }

    @Test
    void aRewatchBelowTheMarkerKeepsTheEditionWatchedAndSavesTheNewPosition() {
        use(withMarker);
        Instant firstWatched = NOW.minus(Duration.ofDays(400));
        stored(state(withMarker, 0, true, firstWatched, firstWatched));

        ProgressResponse response = service.reportProgress(AppUser.OWNER_ID, WITH_MARKER, 5 * MIN);

        assertThat(response).isEqualTo(new ProgressResponse(5 * MIN, true));
        assertThat(saved().getWatchedAt()).isEqualTo(firstWatched);
    }

    @Test
    void anyProgressReportClearsTheRemovedFlagAndKeepsThePosition() {
        use(withMarker);
        PlaybackState hidden = state(withMarker, 10 * MIN, false, NOW.minus(Duration.ofDays(3)), null);
        hidden.setHiddenFromContinueWatching(true);
        hidden.setHiddenAt(NOW.minus(Duration.ofDays(2)));
        stored(hidden);

        service.reportProgress(AppUser.OWNER_ID, WITH_MARKER, 10 * MIN);

        PlaybackState state = saved();
        assertThat(state.isHiddenFromContinueWatching()).isFalse();
        assertThat(state.getHiddenAt()).isNull();
        assertThat(state.getPositionMs()).isEqualTo(10 * MIN);
        assertThat(state.getLastPlayedAt()).isEqualTo(NOW);
    }

    // setHiddenFromContinueWatching

    @Test
    void hidingNeedsAValue() {
        assertThatThrownBy(() -> service.setHiddenFromContinueWatching(AppUser.OWNER_ID, WITH_MARKER, null))
            .isInstanceOf(BadRequestException.class)
            .hasMessage("hidden must be true or false");
    }

    @Test
    void hidingAnUnknownEditionIsNotFound() {
        assertThatThrownBy(() -> service.setHiddenFromContinueWatching(AppUser.OWNER_ID, 999L, true))
            .isInstanceOf(NotFoundException.class)
            .hasMessage("No such edition");
    }

    @Test
    void hidingStampsTheTimeAndKeepsPositionWatchedAndLastPlayed() {
        use(withMarker);
        Instant lastPlayed = NOW.minus(Duration.ofDays(1));
        Instant watchedAt = NOW.minus(Duration.ofDays(40));
        stored(state(withMarker, 12 * MIN, true, lastPlayed, watchedAt));

        HiddenResponse response = service.setHiddenFromContinueWatching(AppUser.OWNER_ID, WITH_MARKER, true);

        assertThat(response).isEqualTo(new HiddenResponse(true));
        PlaybackState state = saved();
        assertThat(state.isHiddenFromContinueWatching()).isTrue();
        assertThat(state.getHiddenAt()).isEqualTo(NOW);
        assertThat(state.getPositionMs()).isEqualTo(12 * MIN);
        assertThat(state.isWatched()).isTrue();
        assertThat(state.getWatchedAt()).isEqualTo(watchedAt);
        assertThat(state.getLastPlayedAt()).isEqualTo(lastPlayed);
    }

    @Test
    void unhidingClearsTheFlagAndTheTimeAndKeepsThePosition() {
        use(withMarker);
        PlaybackState hidden = state(withMarker, 12 * MIN, false, NOW.minus(Duration.ofDays(1)), null);
        hidden.setHiddenFromContinueWatching(true);
        hidden.setHiddenAt(NOW.minusSeconds(30));
        stored(hidden);

        HiddenResponse response = service.setHiddenFromContinueWatching(AppUser.OWNER_ID, WITH_MARKER, false);

        assertThat(response).isEqualTo(new HiddenResponse(false));
        PlaybackState state = saved();
        assertThat(state.isHiddenFromContinueWatching()).isFalse();
        assertThat(state.getHiddenAt()).isNull();
        assertThat(state.getPositionMs()).isEqualTo(12 * MIN);
    }

    @Test
    void hidingAnEditionThatWasNeverPlayedCreatesNothing() {
        use(withMarker);

        HiddenResponse response = service.setHiddenFromContinueWatching(AppUser.OWNER_ID, WITH_MARKER, true);

        assertThat(response).isEqualTo(new HiddenResponse(false));
    }

    // snapshot and restore (undo of Mark as watched)

    @Test
    void markingWatchedFromNoStateSnapshotsZerosAndFalse() {
        unplayed(withoutMarker);

        WatchedResponse response = service.setWatched(AppUser.OWNER_ID, WITHOUT_MARKER, true);

        assertThat(response.previous()).isEqualTo(new PlaybackSnapshot(0, false, null, false, null));
    }

    @Test
    void restoringTheSnapshotOfAMidRewatchBringsBackEveryFieldExactly() {
        use(withMarker);
        Instant firstWatched = NOW.minus(Duration.ofDays(400));
        Instant hiddenAt = NOW.minus(Duration.ofHours(1));
        Instant lastPlayed = NOW.minus(Duration.ofDays(1));
        PlaybackState rewatch = state(withMarker, 20 * MIN, true, lastPlayed, firstWatched);
        rewatch.setHiddenFromContinueWatching(true);
        rewatch.setHiddenAt(hiddenAt);
        stored(rewatch);
        PlaybackSnapshot previous = service.setWatched(AppUser.OWNER_ID, WITH_MARKER, true).previous();
        assertThat(previous).isEqualTo(new PlaybackSnapshot(20 * MIN, true, firstWatched, true, hiddenAt));
        assertThat(rewatch.getPositionMs()).as("mark as watched reset the position").isZero();
        rewatch.setHiddenFromContinueWatching(false);
        rewatch.setHiddenAt(null);
        rewatch.setWatchedAt(NOW);

        PlaybackSnapshot restored = service.restore(AppUser.OWNER_ID, WITH_MARKER, previous);

        assertThat(restored).isEqualTo(previous);
        assertThat(rewatch.getPositionMs()).isEqualTo(20 * MIN);
        assertThat(rewatch.isWatched()).isTrue();
        assertThat(rewatch.getWatchedAt()).isEqualTo(firstWatched);
        assertThat(rewatch.isHiddenFromContinueWatching()).isTrue();
        assertThat(rewatch.getHiddenAt()).isEqualTo(hiddenAt);
        assertThat(rewatch.getLastPlayedAt()).as("lastPlayedAt is never restored").isEqualTo(lastPlayed);
    }

    @Test
    void restoringZerosOnAMissingRowCreatesAnInertRow() {
        unplayed(withMarker);

        service.restore(AppUser.OWNER_ID, WITH_MARKER, new PlaybackSnapshot(0, false, null, false, null));

        PlaybackState state = saved();
        assertThat(state.getEditionId()).isEqualTo(WITH_MARKER);
        assertThat(state.getPositionMs()).isZero();
        assertThat(state.isWatched()).isFalse();
        assertThat(state.getLastPlayedAt()).isNull();
    }

    @Test
    void restoreRejectsANegativePositionAndAcceptsZero() {
        unplayed(withMarker);

        assertThatThrownBy(() -> service.restore(AppUser.OWNER_ID, WITH_MARKER, new PlaybackSnapshot(-1, false, null,
            false, null)))
            .isInstanceOf(BadRequestException.class)
            .hasMessage("positionMs must be a non-negative number");
        assertThat(service.restore(AppUser.OWNER_ID, WITH_MARKER, new PlaybackSnapshot(0, false, null, false,
            null)).positionMs())
            .isZero();
    }

    @Test
    void restoringAnUnknownEditionIsNotFound() {
        assertThatThrownBy(() -> service.restore(AppUser.OWNER_ID, 999L, new PlaybackSnapshot(0, false, null, false,
            null)))
            .isInstanceOf(NotFoundException.class)
            .hasMessage("No such edition");
    }

    // setWatched

    @Test
    void setWatchedWithoutAValueIsRejected() {
        assertThatThrownBy(() -> service.setWatched(AppUser.OWNER_ID, WITH_MARKER, null))
            .isInstanceOf(BadRequestException.class)
            .hasMessage("watched must be true or false");
    }

    @Test
    void setWatchedForAnUnknownEditionIsNotFound() {
        assertThatThrownBy(() -> service.setWatched(AppUser.OWNER_ID, 999L, true))
            .isInstanceOf(NotFoundException.class)
            .hasMessage("No such edition");
    }

    @Test
    void markingWatchedStampsTheTimeAndResetsThePosition() {
        use(withMarker);
        stored(state(withMarker, 10 * MIN, false, NOW.minusSeconds(60), null));

        WatchedResponse response = service.setWatched(AppUser.OWNER_ID, WITH_MARKER, true);

        assertThat(response).isEqualTo(new WatchedResponse(true,
            new PlaybackSnapshot(10 * MIN, false, null, false, null)));
        PlaybackState state = saved();
        assertThat(state.isWatched()).isTrue();
        assertThat(state.getWatchedAt()).isEqualTo(NOW);
        assertThat(state.getPositionMs()).isZero();
    }

    @Test
    void markingAnAlreadyWatchedEditionWatchedKeepsTheOriginalTime() {
        use(withMarker);
        Instant firstWatched = NOW.minus(Duration.ofDays(30));
        stored(state(withMarker, 0, true, firstWatched, firstWatched));

        service.setWatched(AppUser.OWNER_ID, WITH_MARKER, true);

        assertThat(saved().getWatchedAt()).isEqualTo(firstWatched);
    }

    @Test
    void markingWatchedWithNoStateCreatesOne() {
        unplayed(withoutMarker);

        service.setWatched(AppUser.OWNER_ID, WITHOUT_MARKER, true);

        PlaybackState state = saved();
        assertThat(state.getEditionId()).isEqualTo(WITHOUT_MARKER);
        assertThat(state.isWatched()).isTrue();
        assertThat(state.getWatchedAt()).isEqualTo(NOW);
    }

    @Test
    void unwatchingClearsTheFlagTheTimeAndThePosition() {
        use(withMarker);
        Instant watchedAt = NOW.minus(Duration.ofDays(2));
        stored(state(withMarker, 3 * MIN, true, watchedAt, watchedAt));

        WatchedResponse response = service.setWatched(AppUser.OWNER_ID, WITH_MARKER, false);

        assertThat(response).isEqualTo(new WatchedResponse(false,
            new PlaybackSnapshot(3 * MIN, true, watchedAt, false, null)));
        PlaybackState state = saved();
        assertThat(state.isWatched()).isFalse();
        assertThat(state.getWatchedAt()).isNull();
        assertThat(state.getPositionMs()).isZero();
    }

    // the search index is told

    @Test
    void everyPlaybackWriteTellsTheSearchIndex() {
        use(withMarker);
        stored(state(withMarker, 3 * MIN, false, NOW, null));

        service.reportProgress(AppUser.OWNER_ID, WITH_MARKER, 5 * MIN);
        verify(events, times(1)).publishEvent(new LibraryChanged());

        service.setWatched(AppUser.OWNER_ID, WITH_MARKER, true);
        verify(events, times(2)).publishEvent(new LibraryChanged());

        service.setHiddenFromContinueWatching(AppUser.OWNER_ID, WITH_MARKER, true);
        verify(events, times(3)).publishEvent(new LibraryChanged());

        service.restore(AppUser.OWNER_ID, WITH_MARKER, new PlaybackSnapshot(0, false, null, false, null));
        verify(events, times(4)).publishEvent(new LibraryChanged());
    }

    @Test
    void rejectedOrEmptyWritesDoNotTellTheSearchIndex() {
        use(withMarker);

        assertThatThrownBy(() -> service.reportProgress(AppUser.OWNER_ID, WITH_MARKER, -1L))
            .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> service.setWatched(AppUser.OWNER_ID, WITH_MARKER, null))
            .isInstanceOf(BadRequestException.class);
        service.setHiddenFromContinueWatching(AppUser.OWNER_ID, WITH_MARKER, true);

        verifyNoInteractions(events);
    }

    // whose row

    @Test
    void aRowAlreadyThereIsTheOneWrittenTo() {
        use(withMarker);
        PlaybackState theirs = new PlaybackState(VIEWER, WITH_MARKER);
        theirs.setWatched(true);
        when(states.findForUpdate(VIEWER, WITH_MARKER)).thenReturn(Optional.of(theirs));

        ProgressResponse response = service.reportProgress(VIEWER, WITH_MARKER, 5 * MIN);

        assertThat(response).isEqualTo(new ProgressResponse(5 * MIN, true));
        assertThat(saved()).isSameAs(theirs);
        verify(preferences).rememberLastEdition(VIEWER, FILM_ID, WITH_MARKER);
    }

    @Test
    void aMissingRowIsMadeForTheAskingUserThenLocked() {
        use(withMarker);
        PlaybackState made = new PlaybackState(VIEWER, WITH_MARKER);
        when(states.findForUpdate(VIEWER, WITH_MARKER)).thenReturn(Optional.empty()).thenReturn(Optional.of(made));

        service.setWatched(VIEWER, WITH_MARKER, true);

        verify(states).insertIfAbsent(VIEWER, WITH_MARKER);
        assertThat(saved()).isSameAs(made);
    }

    @Test
    void anEditionDeletedUnderTheWriteIsNotFound() {
        use(withMarker);
        doThrow(new DataIntegrityViolationException("foreign key")).when(states).insertIfAbsent(VIEWER, WITH_MARKER);

        assertThatThrownBy(() -> service.reportProgress(VIEWER, WITH_MARKER, 5 * MIN))
            .isInstanceOf(NotFoundException.class)
            .hasMessage("No such edition");

        verify(states).insertIfAbsent(VIEWER, WITH_MARKER);
        verifyNoInteractions(events);
    }

    @Test
    void aRowGoneAgainBeforeItIsLockedIsNotFound() {
        use(withMarker);

        assertThatThrownBy(() -> service.restore(VIEWER, WITH_MARKER,
            new PlaybackSnapshot(0, false, null, false, null)))
            .isInstanceOf(NotFoundException.class)
            .hasMessage("No such edition");

        verify(states).insertIfAbsent(VIEWER, WITH_MARKER);
        verifyNoInteractions(events);
    }

    @Test
    void hidingChangesTheAskingUsersRow() {
        use(withMarker);
        PlaybackState theirs = new PlaybackState(VIEWER, WITH_MARKER);
        when(states.findForUpdate(VIEWER, WITH_MARKER)).thenReturn(Optional.of(theirs));

        assertThat(service.setHiddenFromContinueWatching(VIEWER, WITH_MARKER, true))
            .isEqualTo(new HiddenResponse(true));

        assertThat(saved()).isSameAs(theirs);
        assertThat(theirs.isHiddenFromContinueWatching()).isTrue();
    }

    @Test
    void hidingWithNoRowAnswersNotHidden() {
        use(withMarker);

        assertThat(service.setHiddenFromContinueWatching(VIEWER, WITH_MARKER, true))
            .isEqualTo(new HiddenResponse(false));
    }
}
