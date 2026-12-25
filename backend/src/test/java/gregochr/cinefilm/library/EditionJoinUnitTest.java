package gregochr.cinefilm.library;

import static gregochr.cinefilm.TestData.MIN;
import static gregochr.cinefilm.TestData.NOW;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.tuple;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

import gregochr.cinefilm.TestData;
import gregochr.cinefilm.auth.AppUser;
import gregochr.cinefilm.film.CreditsMarkerSource;
import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.film.EditionRepository;
import gregochr.cinefilm.film.Film;
import gregochr.cinefilm.film.FilmPreference;
import gregochr.cinefilm.film.FilmPreferenceRepository;
import gregochr.cinefilm.film.FilmRepository;
import gregochr.cinefilm.film.MediaFile;
import gregochr.cinefilm.film.MediaFileRepository;
import gregochr.cinefilm.film.UserFilmChoice;
import gregochr.cinefilm.film.UserFilmChoiceRepository;
import gregochr.cinefilm.playback.PlaybackState;
import gregochr.cinefilm.playback.PlaybackStateRepository;
import java.time.Duration;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

/** {@link EditionJoin} on its own: mocked repositories, no Spring context. Covers how the credits marker travels. */
@ExtendWith(MockitoExtension.class)
class EditionJoinUnitTest {

    @Mock
    private FilmRepository films;
    @Mock
    private EditionRepository editions;
    @Mock
    private MediaFileRepository files;
    @Mock
    private PlaybackStateRepository states;
    @Mock
    private FilmPreferenceRepository preferences;
    @Mock
    private UserFilmChoiceRepository choices;
    @Mock
    private LibraryIngest ingest;
    private EditionJoin join;

    private Edition first;
    private Edition second;
    private MediaFile firstFile;
    private MediaFile secondFile;

    @BeforeEach
    void setUp() {
        join = new EditionJoin(films, editions, files, states, preferences, choices, ingest);

        Film film = TestData.film(5L, "Towers", 2002, NOW);
        first = TestData.edition(film, 1L, "Extended", 90 * MIN, null);
        second = TestData.edition(film, 2L, "Extended", 110 * MIN, null);
        firstFile = file(first, 11L, "Towers - pt1.m4v", 90 * MIN);
        secondFile = file(second, 22L, "Towers - pt2.m4v", 110 * MIN);
    }

    private static MediaFile file(Edition edition, long id, String path, long durationMs) {
        MediaFile file = TestData.file(edition, path);
        file.setId(id);
        file.setDurationMs(durationMs);
        return file;
    }

    /** The files as the join leaves them: the survivor reloaded holds both. */
    private void stubJoinLookups() {
        when(files.findAllById(List.of(11L, 22L))).thenReturn(List.of(firstFile, secondFile));
        when(editions.findById(1L)).thenReturn(Optional.of(first));
        when(editions.findById(2L)).thenReturn(Optional.of(second));
        when(preferences.findById(5L)).thenReturn(Optional.empty());
        first.getMediaFiles().add(secondFile);
    }

    @Test
    void joinKeepsTheMarkerAndTheSourceOfTheEditionHoldingTheLastPart() {
        first.setCreditsMarkerMs(80 * MIN);
        first.setCreditsMarkerSource(CreditsMarkerSource.AUTO);
        second.setCreditsMarkerMs(100 * MIN);
        second.setCreditsMarkerSource(CreditsMarkerSource.PLEX);
        stubJoinLookups();

        Long survivor = join.join(List.of(11L, 22L));

        assertThat(survivor).isEqualTo(1L);
        assertThat(first.getCreditsMarkerMs()).as("shifted by part 1").isEqualTo(190 * MIN);
        assertThat(first.getCreditsMarkerSource()).as("the last holder's source, not part 1's")
            .isEqualTo(CreditsMarkerSource.PLEX);
        verify(states).deleteLegacyByEditionIds(Set.of(2L));
        verify(states).deleteByEditionIds(Set.of(2L));
        verify(editions).deleteByIds(Set.of(2L));
    }

    @Test
    void joinLeavesNoMarkerAndNoSourceWhenTheLastPartHasNone() {
        first.setCreditsMarkerMs(80 * MIN);
        first.setCreditsMarkerSource(CreditsMarkerSource.OWNER);
        stubJoinLookups();

        join.join(List.of(11L, 22L));

        assertThat(first.getCreditsMarkerMs()).isNull();
        assertThat(first.getCreditsMarkerSource()).as("cleared with the marker").isNull();
    }

    private Edition unfoldTwoParts(Long marker, CreditsMarkerSource source) {
        first.setRuntimeMs(200 * MIN);
        first.setCreditsMarkerMs(marker);
        first.setCreditsMarkerSource(source);
        first.getMediaFiles().add(secondFile);
        secondFile.setEdition(first);
        secondFile.setPartNumber(2);
        AtomicReference<Edition> created = new AtomicReference<>();
        when(editions.findById(1L)).thenReturn(Optional.of(first));
        when(editions.saveAndFlush(org.mockito.ArgumentMatchers.any(Edition.class))).thenAnswer(call -> {
            Edition edition = call.getArgument(0);
            edition.setId(2L);
            edition.getMediaFiles().add(secondFile);
            created.set(edition);
            return edition;
        });
        when(editions.findById(2L)).thenAnswer(call -> Optional.of(created.get()));

        join.unfold(1L, List.of(List.of(11L), List.of(22L)));
        return created.get();
    }

    @Test
    void unfoldGivesTheMarkerAndItsSourceOnlyToTheGroupHoldingIt() {
        Edition created = unfoldTwoParts(190 * MIN, CreditsMarkerSource.PLEX);

        assertThat(first.getCreditsMarkerMs()).isNull();
        assertThat(first.getCreditsMarkerSource()).as("no marker, no source").isNull();
        assertThat(created.getCreditsMarkerMs()).isEqualTo(100 * MIN);
        assertThat(created.getCreditsMarkerSource()).isEqualTo(CreditsMarkerSource.PLEX);
    }

    @Test
    void unfoldOfAnEditionWithNoMarkerLeavesEveryGroupWithNoSource() {
        Edition created = unfoldTwoParts(null, null);

        assertThat(first.getCreditsMarkerMs()).isNull();
        assertThat(first.getCreditsMarkerSource()).isNull();
        assertThat(created.getCreditsMarkerMs()).isNull();
        assertThat(created.getCreditsMarkerSource()).isNull();
    }

    private static PlaybackState row(long userId, long editionId, long positionMs, boolean watched, int daysAgo) {
        PlaybackState row = new PlaybackState(userId, editionId);
        row.setPositionMs(positionMs);
        row.setWatched(watched);
        row.setWatchedAt(watched ? NOW.minus(Duration.ofDays(daysAgo)) : null);
        row.setLastPlayedAt(NOW.minus(Duration.ofDays(daysAgo)));
        return row;
    }

    /** Every state written; the assertion on them says which, and so how many. */
    private List<PlaybackState> saved() {
        ArgumentCaptor<PlaybackState> captor = ArgumentCaptor.forClass(PlaybackState.class);
        verify(states, atLeastOnce()).save(captor.capture());
        return captor.getAllValues();
    }

    @Test
    void joinFoldsEachUsersRowsOnTheirOwnAndGivesNothingToAUserWithNone() {
        stubJoinLookups();
        PlaybackState ownerFirst = row(1L, 1L, 30 * MIN, false, 3);
        PlaybackState ownerSecond = row(1L, 2L, 10 * MIN, false, 2);
        PlaybackState watchedFirstPart = row(2L, 1L, 0, true, 5);
        PlaybackState watchedLastPart = row(3L, 2L, 0, true, 1);
        watchedLastPart.setHiddenFromContinueWatching(true);
        watchedLastPart.setHiddenAt(NOW);
        when(states.findByEditionIdIn(List.of(1L, 2L)))
            .thenReturn(List.of(watchedLastPart, ownerSecond, watchedFirstPart, ownerFirst));
        when(states.findByEditionIdIn(List.of(1L))).thenReturn(List.of(ownerFirst, watchedFirstPart));

        join.join(List.of(11L, 22L));

        List<PlaybackState> saved = saved();
        assertThat(saved).extracting(PlaybackState::getUserId, PlaybackState::getEditionId,
            PlaybackState::getPositionMs, PlaybackState::isWatched, PlaybackState::isHiddenFromContinueWatching)
            .containsExactlyInAnyOrder(tuple(1L, 1L, 100 * MIN, false, false), tuple(2L, 1L, 90 * MIN, false, false),
                tuple(3L, 1L, 0L, true, true));
        assertThat(saved).as("a user's row on the survivor is updated, not replaced").contains(ownerFirst);
        assertThat(saved).filteredOn(PlaybackState::getUserId, 3L).extracting(PlaybackState::getHiddenAt)
            .containsExactly(NOW);
        verify(states).deleteByEditionIds(Set.of(2L));
    }

    @Test
    void unfoldSplitsEachUsersRowOnItsOwn() {
        PlaybackState inPartTwo = row(1L, 1L, 100 * MIN, false, 1);
        PlaybackState inPartOne = row(2L, 1L, 30 * MIN, false, 2);
        inPartOne.setHiddenFromContinueWatching(true);
        PlaybackState watched = row(3L, 1L, 0, true, 3);
        PlaybackState pastTheEnd = row(4L, 1L, 500 * MIN, false, 4);
        when(states.findByEditionIdIn(List.of(1L)))
            .thenReturn(List.of(inPartTwo, inPartOne, watched, pastTheEnd));

        unfoldTwoParts(null, null);

        assertThat(saved()).extracting(PlaybackState::getUserId, PlaybackState::getEditionId,
            PlaybackState::getPositionMs, PlaybackState::isWatched, PlaybackState::isHiddenFromContinueWatching)
            .containsExactlyInAnyOrder(tuple(1L, 2L, 10 * MIN, false, false), tuple(2L, 1L, 30 * MIN, false, true),
                tuple(3L, 2L, 0L, true, false), tuple(4L, 2L, 110 * MIN, false, false));
        verify(states).deleteById(new PlaybackState.Key(1L, 1L));
        verify(states).deleteById(new PlaybackState.Key(3L, 1L));
        verify(states).deleteById(new PlaybackState.Key(4L, 1L));
    }

    @Test
    void aRowFirstWrittenWhileTheSplitRanIsNotLeftPastTheOriginalsNewEnd() {
        PlaybackState late = row(2L, 1L, 150 * MIN, false, 1);
        PlaybackState lateWithin = row(3L, 1L, 30 * MIN, false, 1);
        when(states.findByEditionIdIn(List.of(1L))).thenReturn(List.of(), List.of(late, lateWithin));
        // The bulk move, as the reload after it sees it (getReferenceById of a mock answers null).
        doAnswer(call -> {
            first.getMediaFiles().remove(secondFile);
            return 1;
        }).when(files).moveToEdition(List.of(22L), null);

        unfoldTwoParts(null, null);

        assertThat(saved()).containsExactly(late);
        assertThat(late.getPositionMs()).isEqualTo(90 * MIN);
        assertThat(lateWithin.getPositionMs()).isEqualTo(30 * MIN);
    }

    private static UserFilmChoice choice(long userId, Long editionId, Long audioStreamId, String subtitle) {
        UserFilmChoice choice = new UserFilmChoice(userId, 5L);
        choice.setLastEditionId(editionId);
        choice.setAudioStreamId(audioStreamId);
        choice.setSubtitle(subtitle);
        return choice;
    }

    @Test
    void theSharedDefaultAndEveryUsersChoicesAreRepointedToTheSurvivorAndToPartOne() {
        first.getMediaFiles().add(secondFile);
        firstFile.getAudioStreams().get(0).setId(100L);
        secondFile.getAudioStreams().get(0).setId(200L);
        secondFile.setPartNumber(2);
        FilmPreference shared = new FilmPreference(5L);
        shared.setDefaultEditionId(2L);
        UserFilmChoice owner = choice(AppUser.OWNER_ID, 2L, 200L, null);
        UserFilmChoice viewer = choice(2L, 1L, 100L, "off");
        when(preferences.findById(5L)).thenReturn(Optional.of(shared));
        when(choices.findByFilmId(5L)).thenReturn(List.of(owner, viewer));
        when(editions.findById(1L)).thenReturn(Optional.of(first));

        join.repoint(5L, 1L, Set.of(2L));

        assertThat(shared.getDefaultEditionId()).isEqualTo(1L);
        assertThat(owner.getLastEditionId()).isEqualTo(1L);
        assertThat(owner.getAudioStreamId()).isEqualTo(100L);
        assertThat(viewer.getLastEditionId()).isEqualTo(1L);
        assertThat(viewer.getAudioStreamId()).isEqualTo(100L);
        assertThat(viewer.getSubtitle()).isEqualTo("off");
        verify(preferences).save(shared);
        verify(choices).saveAll(List.of(owner, viewer));
    }

    @Test
    void aFilmWithNoChoicesAndAnUntouchedDefaultSavesNothing() {
        FilmPreference shared = new FilmPreference(5L);
        shared.setDefaultEditionId(1L);
        when(preferences.findById(5L)).thenReturn(Optional.of(shared));

        join.repoint(5L, 1L, Set.of(2L));

        assertThat(shared.getDefaultEditionId()).isEqualTo(1L);
        verify(preferences).findById(5L);
        verify(choices).findByFilmId(5L);
        verifyNoMoreInteractions(preferences, choices, editions);
    }
}
