package gregochr.cinefilm.playback;

import static gregochr.cinefilm.TestData.MIN;
import static gregochr.cinefilm.TestData.NOW;
import static gregochr.cinefilm.TestData.edition;
import static gregochr.cinefilm.TestData.file;
import static gregochr.cinefilm.TestData.film;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import gregochr.cinefilm.auth.AppUser;
import gregochr.cinefilm.config.BadRequestException;
import gregochr.cinefilm.config.NotFoundException;
import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.film.Film;
import gregochr.cinefilm.film.FilmChoices;
import gregochr.cinefilm.film.FilmDtos.Preferences;
import gregochr.cinefilm.film.FilmPreference;
import gregochr.cinefilm.film.FilmPreferenceRepository;
import gregochr.cinefilm.film.FilmRepository;
import gregochr.cinefilm.film.MediaFile;
import gregochr.cinefilm.film.UserFilmChoice;
import gregochr.cinefilm.film.UserFilmChoiceRepository;
import gregochr.cinefilm.playback.PlaybackDtos.PreferencesRequest;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.dao.DataIntegrityViolationException;

@ExtendWith(MockitoExtension.class)
class PreferencesServiceTest {

    private static final long FILM_ID = 5L;
    private static final long FINAL_CUT = 50L;
    private static final long THEATRICAL = 51L;
    private static final long COMMENTARY_ID = 501L;
    private static final long MAIN_AUDIO_ID = 500L;
    private static final long VIEWER = 2L;

    @Mock
    private FilmRepository films;

    @Mock
    private FilmPreferenceRepository stored;

    @Mock
    private UserFilmChoiceRepository choices;

    private PreferencesService service;
    private Film film;
    private Edition finalCut;
    private Edition theatrical;

    @BeforeEach
    void setUp() {
        service = new PreferencesService(films, stored, choices);
        film = film(FILM_ID, "Blade Runner", 1982, NOW);
        finalCut = edition(film, FINAL_CUT, "The Final Cut", 117 * MIN, null);
        theatrical = edition(film, THEATRICAL, "Theatrical Cut", 117 * MIN, null);
        MediaFile original = file(finalCut, "/nowhere/final.mp4");
        original.getAudioStreams().get(0).setId(MAIN_AUDIO_ID);
        original.getAudioStreams().get(1).setId(COMMENTARY_ID);
    }

    private static UserFilmChoice own() {
        return new UserFilmChoice(AppUser.OWNER_ID, FILM_ID);
    }

    private void stored(Long userId, FilmPreference shared, UserFilmChoice mine) {
        when(choices.findChoices(userId, FILM_ID)).thenReturn(Optional.of(new FilmChoices(shared, mine)));
    }

    private void existingChoice(UserFilmChoice mine) {
        when(choices.findForUpdate(mine.getUserId(), FILM_ID)).thenReturn(Optional.of(mine));
    }

    /** The owner has chosen nothing yet: the row is not there, is made, empty, and is then read. */
    private void newChoice() {
        when(choices.findForUpdate(AppUser.OWNER_ID, FILM_ID))
            .thenReturn(Optional.empty()).thenReturn(Optional.of(own()));
    }

    private void sharedRow(FilmPreference shared) {
        when(stored.findForUpdate(FILM_ID)).thenReturn(Optional.of(shared));
    }

    private UserFilmChoice savedChoices() {
        ArgumentCaptor<UserFilmChoice> captor = ArgumentCaptor.forClass(UserFilmChoice.class);
        verify(choices).save(captor.capture());
        return captor.getValue();
    }

    private FilmPreference savedShared() {
        ArgumentCaptor<FilmPreference> captor = ArgumentCaptor.forClass(FilmPreference.class);
        verify(stored).save(captor.capture());
        return captor.getValue();
    }

    // resolve

    @Test
    void withNothingStoredTheFirstEditionAutoQualityDefaultAudioAndNoSubtitleChoiceApply() {
        Preferences resolved = service.resolve(AppUser.OWNER_ID, film);

        assertThat(resolved).isEqualTo(new Preferences(FINAL_CUT, "auto", MAIN_AUDIO_ID, null));
    }

    @Test
    void aSavedOffStaysOffSoNeverChosenAndSwitchedOffCanBeToldApart() {
        UserFilmChoice mine = own();
        mine.setSubtitle("off");
        stored(AppUser.OWNER_ID, null, mine);

        assertThat(service.resolve(AppUser.OWNER_ID, film).subtitle()).isEqualTo("off");
    }

    @Test
    void aSavedFullChoiceIsReturnedAsTheLiteralFull() {
        UserFilmChoice mine = own();
        mine.setSubtitle("full");
        stored(AppUser.OWNER_ID, null, mine);

        assertThat(service.resolve(AppUser.OWNER_ID, film).subtitle()).isEqualTo("full");
    }

    @Test
    void theLastPlayedEditionBeatsTheDefaultEdition() {
        UserFilmChoice mine = own();
        mine.setLastEditionId(THEATRICAL);
        FilmPreference shared = new FilmPreference(FILM_ID);
        shared.setDefaultEditionId(FINAL_CUT);
        stored(AppUser.OWNER_ID, shared, mine);

        assertThat(service.resolve(AppUser.OWNER_ID, film).editionId()).isEqualTo(THEATRICAL);
    }

    @Test
    void aMissingLastEditionFallsBackToTheDefaultEdition() {
        UserFilmChoice mine = own();
        mine.setLastEditionId(123_456L);
        FilmPreference shared = new FilmPreference(FILM_ID);
        shared.setDefaultEditionId(THEATRICAL);
        stored(AppUser.OWNER_ID, shared, mine);

        assertThat(service.resolve(AppUser.OWNER_ID, film).editionId()).isEqualTo(THEATRICAL);
    }

    @Test
    void whenNoStoredEditionExistsAnymoreTheFirstEditionIsUsed() {
        UserFilmChoice mine = own();
        mine.setLastEditionId(123_456L);
        FilmPreference shared = new FilmPreference(FILM_ID);
        shared.setDefaultEditionId(654_321L);
        stored(AppUser.OWNER_ID, shared, mine);

        assertThat(service.resolve(AppUser.OWNER_ID, film).editionId()).isEqualTo(FINAL_CUT);
    }

    @Test
    void storedQualityAudioAndSubtitleAreReturnedAsTheyAre() {
        UserFilmChoice mine = own();
        mine.setQuality("720p");
        mine.setAudioStreamId(COMMENTARY_ID);
        mine.setSubtitle("12");
        stored(AppUser.OWNER_ID, null, mine);

        assertThat(service.resolve(AppUser.OWNER_ID, film))
            .isEqualTo(new Preferences(FINAL_CUT, "720p", COMMENTARY_ID, "12"));
    }

    @Test
    void aFilmWithoutEditionsResolvesToNoEditionAndNoAudio() {
        Film empty = film(6L, "Empty", 2000, NOW);
        when(choices.findChoices(AppUser.OWNER_ID, 6L)).thenReturn(Optional.empty());

        assertThat(service.resolve(AppUser.OWNER_ID, empty)).isEqualTo(new Preferences(null, "auto", null, null));
    }

    @Test
    void anEditionWithoutAnOriginalFileHasNoDefaultAudio() {
        Film bare = film(8L, "No File", 2000, NOW);
        edition(bare, 80L, "Theatrical Cut", 100 * MIN, null);

        assertThat(service.resolve(AppUser.OWNER_ID, bare).audioStreamId()).isNull();
    }

    @Test
    void withoutADefaultFlaggedTrackTheFirstAudioTrackIsTheDefault() {
        Film other = film(9L, "No Default", 2000, NOW);
        Edition only = edition(other, 90L, "Theatrical Cut", 100 * MIN, null);
        MediaFile original = file(only, "/nowhere/other.mp4");
        original.getAudioStreams().forEach(a -> a.setDefault(false));
        original.getAudioStreams().get(0).setId(900L);
        original.getAudioStreams().get(1).setId(901L);

        assertThat(service.resolve(AppUser.OWNER_ID, other).audioStreamId()).isEqualTo(900L);
    }

    @Test
    void anOriginalFileWithoutAudioTracksHasNoDefaultAudio() {
        Film other = film(10L, "Silent", 1925, NOW);
        Edition only = edition(other, 100L, "Theatrical Cut", 60 * MIN, null);
        MediaFile original = file(only, "/nowhere/silent.mp4");
        original.getAudioStreams().clear();

        assertThat(service.resolve(AppUser.OWNER_ID, other).audioStreamId()).isNull();
    }

    @Test
    void aSharedDefaultWithoutAnyChoiceOfTheUsersOwnStillApplies() {
        FilmPreference shared = new FilmPreference(FILM_ID);
        shared.setDefaultEditionId(THEATRICAL);
        stored(AppUser.OWNER_ID, shared, null);

        assertThat(service.resolve(AppUser.OWNER_ID, film)).isEqualTo(new Preferences(THEATRICAL, "auto", null, null));
    }

    // update

    @Test
    void updatingAnUnknownFilmIsNotFound() {
        assertThatThrownBy(() -> service.update(AppUser.OWNER_ID, 404L, new PreferencesRequest(null, null, null, null)))
            .isInstanceOf(NotFoundException.class)
            .hasMessage("No such film");
    }

    @Test
    void anEditionOfAnotherFilmIsRejected() {
        when(films.findById(FILM_ID)).thenReturn(Optional.of(film));

        assertThatThrownBy(() -> service.update(AppUser.OWNER_ID, FILM_ID, new PreferencesRequest(999L, null, null,
            null)))
            .isInstanceOf(BadRequestException.class)
            .hasMessage("Edition does not belong to this film");
        verifyNoInteractions(choices, stored);
    }

    @Test
    void theOwnerChoosingAnEditionRemembersItAndMakesItTheDefaultWhenThereIsNone() {
        when(films.findById(FILM_ID)).thenReturn(Optional.of(film));

        newChoice();
        sharedRow(new FilmPreference(FILM_ID));
        service.update(AppUser.OWNER_ID, FILM_ID, new PreferencesRequest(THEATRICAL, null, null, null));

        assertThat(savedChoices().getLastEditionId()).isEqualTo(THEATRICAL);
        FilmPreference shared = savedShared();
        assertThat(shared.getFilmId()).isEqualTo(FILM_ID);
        assertThat(shared.getDefaultEditionId()).isEqualTo(THEATRICAL);
    }

    @Test
    void theOwnerFillsASharedRowThatHasNoDefaultYet() {
        when(films.findById(FILM_ID)).thenReturn(Optional.of(film));
        FilmPreference shared = new FilmPreference(FILM_ID);
        shared.setDefaultEditionChosen(true);
        sharedRow(shared);

        newChoice();
        service.update(AppUser.OWNER_ID, FILM_ID, new PreferencesRequest(FINAL_CUT, null, null, null));

        assertThat(savedShared().getDefaultEditionId()).isEqualTo(FINAL_CUT);
    }

    @Test
    void choosingAnotherEditionLeavesAnExistingDefaultAlone() {
        when(films.findById(FILM_ID)).thenReturn(Optional.of(film));
        FilmPreference shared = new FilmPreference(FILM_ID);
        shared.setDefaultEditionId(THEATRICAL);
        sharedRow(shared);

        newChoice();
        service.update(AppUser.OWNER_ID, FILM_ID, new PreferencesRequest(FINAL_CUT, null, null, null));

        assertThat(savedChoices().getLastEditionId()).isEqualTo(FINAL_CUT);
        assertThat(shared.getDefaultEditionId()).isEqualTo(THEATRICAL);
    }

    @Test
    void aViewerChoosingAnEditionNeverTouchesTheSharedDefault() {
        when(films.findById(FILM_ID)).thenReturn(Optional.of(film));
        UserFilmChoice mine = new UserFilmChoice(VIEWER, FILM_ID);
        existingChoice(mine);
        stored(VIEWER, null, mine);

        Preferences result = service.update(VIEWER, FILM_ID, new PreferencesRequest(THEATRICAL, "720p", null, null));

        UserFilmChoice saved = savedChoices();
        assertThat(saved.getUserId()).isEqualTo(VIEWER);
        assertThat(saved.getLastEditionId()).isEqualTo(THEATRICAL);
        assertThat(result).isEqualTo(new Preferences(THEATRICAL, "720p", null, null));
        verifyNoInteractions(stored);
    }

    @Test
    void anUpdateWithoutAnEditionLeavesTheSharedPartAlone() {
        when(films.findById(FILM_ID)).thenReturn(Optional.of(film));

        newChoice();
        service.update(AppUser.OWNER_ID, FILM_ID, new PreferencesRequest(null, "720p", null, null));

        verifyNoInteractions(stored);
    }

    @Test
    void qualityIsLowerCasedAndStored() {
        when(films.findById(FILM_ID)).thenReturn(Optional.of(film));
        UserFilmChoice mine = own();
        existingChoice(mine);
        stored(AppUser.OWNER_ID, null, mine);

        Preferences result = service.update(AppUser.OWNER_ID, FILM_ID, new PreferencesRequest(null, "Original", null,
            null));

        assertThat(savedChoices().getQuality()).isEqualTo("original");
        assertThat(result.quality()).isEqualTo("original");
    }

    @Test
    void everyListedQualityIsAccepted() {
        assertThat(PreferencesService.QUALITIES)
            .containsExactly("auto", "original", "1080p", "720p", "480p", "360p", "352p", "240p");
    }

    @Test
    void anUnknownQualityIsRejectedWithTheAllowedList() {
        when(films.findById(FILM_ID)).thenReturn(Optional.of(film));

        assertThatThrownBy(() -> service.update(AppUser.OWNER_ID, FILM_ID, new PreferencesRequest(null, "4k", null,
            null)))
            .isInstanceOf(BadRequestException.class)
            .hasMessage("quality must be one of [auto, original, 1080p, 720p, 480p, 360p, 352p, 240p]");
        verifyNoInteractions(choices, stored);
    }

    @Test
    void audioAndSubtitleChoicesAreStored() {
        when(films.findById(FILM_ID)).thenReturn(Optional.of(film));

        newChoice();
        service.update(AppUser.OWNER_ID, FILM_ID, new PreferencesRequest(null, null, COMMENTARY_ID, "12"));

        UserFilmChoice saved = savedChoices();
        assertThat(saved.getAudioStreamId()).isEqualTo(COMMENTARY_ID);
        assertThat(saved.getSubtitle()).isEqualTo("12");
    }

    @Test
    void fieldsLeftOutOfTheRequestStayAsTheyWere() {
        when(films.findById(FILM_ID)).thenReturn(Optional.of(film));
        UserFilmChoice mine = own();
        mine.setQuality("720p");
        mine.setSubtitle("12");
        mine.setAudioStreamId(COMMENTARY_ID);
        existingChoice(mine);

        service.update(AppUser.OWNER_ID, FILM_ID, new PreferencesRequest(null, null, null, null));

        UserFilmChoice saved = savedChoices();
        assertThat(saved.getQuality()).isEqualTo("720p");
        assertThat(saved.getSubtitle()).isEqualTo("12");
        assertThat(saved.getAudioStreamId()).isEqualTo(COMMENTARY_ID);
        assertThat(saved.getLastEditionId()).isNull();
    }

    // rememberLastEdition

    @Test
    void rememberingAnEditionCreatesTheOwnersChoicesWhenThereAreNone() {
        newChoice();
        service.rememberLastEdition(AppUser.OWNER_ID, FILM_ID, THEATRICAL);

        UserFilmChoice saved = savedChoices();
        assertThat(saved.getUserId()).isEqualTo(AppUser.OWNER_ID);
        assertThat(saved.getFilmId()).isEqualTo(FILM_ID);
        assertThat(saved.getLastEditionId()).isEqualTo(THEATRICAL);
        verifyNoInteractions(stored);
    }

    @Test
    void rememberingAnEditionKeepsTheOtherChoices() {
        UserFilmChoice mine = own();
        mine.setQuality("1080p");
        existingChoice(mine);

        service.rememberLastEdition(AppUser.OWNER_ID, FILM_ID, FINAL_CUT);

        UserFilmChoice saved = savedChoices();
        assertThat(saved.getLastEditionId()).isEqualTo(FINAL_CUT);
        assertThat(saved.getQuality()).isEqualTo("1080p");
    }

    // making and locking the rows

    @Test
    void aChoiceRowAlreadyThereIsTheOneWrittenTo() {
        UserFilmChoice theirs = new UserFilmChoice(VIEWER, FILM_ID);
        existingChoice(theirs);

        service.rememberLastEdition(VIEWER, FILM_ID, THEATRICAL);

        assertThat(savedChoices()).isSameAs(theirs);
        assertThat(theirs.getLastEditionId()).isEqualTo(THEATRICAL);
    }

    @Test
    void aMissingChoiceRowIsMadeForTheAskingUserThenLocked() {
        UserFilmChoice made = new UserFilmChoice(VIEWER, FILM_ID);
        when(choices.findForUpdate(VIEWER, FILM_ID)).thenReturn(Optional.empty()).thenReturn(Optional.of(made));

        service.rememberLastEdition(VIEWER, FILM_ID, THEATRICAL);

        verify(choices).insertIfAbsent(VIEWER, FILM_ID);
        assertThat(savedChoices()).isSameAs(made);
    }

    @Test
    void aFilmDeletedBeforeTheChoiceRowIsMadeIsNotFound() {
        doThrow(new DataIntegrityViolationException("foreign key")).when(choices).insertIfAbsent(VIEWER, FILM_ID);

        assertThatThrownBy(() -> service.rememberLastEdition(VIEWER, FILM_ID, THEATRICAL))
            .isInstanceOf(NotFoundException.class)
            .hasMessage("No such film");

        verify(choices).insertIfAbsent(VIEWER, FILM_ID);
    }

    @Test
    void aChoiceRowGoneAgainBeforeItIsLockedIsNotFound() {
        assertThatThrownBy(() -> service.rememberLastEdition(VIEWER, FILM_ID, THEATRICAL))
            .isInstanceOf(NotFoundException.class)
            .hasMessage("No such film");

        verify(choices).insertIfAbsent(VIEWER, FILM_ID);
    }

    @Test
    void aMissingSharedRowIsMadeThenLocked() {
        when(films.findById(FILM_ID)).thenReturn(Optional.of(film));
        when(stored.findForUpdate(FILM_ID))
            .thenReturn(Optional.empty()).thenReturn(Optional.of(new FilmPreference(FILM_ID)));
        newChoice();

        service.update(AppUser.OWNER_ID, FILM_ID, new PreferencesRequest(THEATRICAL, null, null, null));

        verify(stored).insertIfAbsent(FILM_ID);
        assertThat(savedShared().getDefaultEditionId()).isEqualTo(THEATRICAL);
    }

    @Test
    void aFilmDeletedBeforeTheSharedRowIsMadeIsNotFoundBeforeAnyChoiceIsTouched() {
        when(films.findById(FILM_ID)).thenReturn(Optional.of(film));
        doThrow(new DataIntegrityViolationException("foreign key")).when(stored).insertIfAbsent(FILM_ID);

        assertThatThrownBy(() -> service.update(AppUser.OWNER_ID, FILM_ID,
            new PreferencesRequest(THEATRICAL, null, null, null)))
            .isInstanceOf(NotFoundException.class)
            .hasMessage("No such film");

        verify(stored).insertIfAbsent(FILM_ID);
        verifyNoInteractions(choices);
    }

    @Test
    void aSharedRowGoneAgainBeforeItIsLockedIsNotFound() {
        when(films.findById(FILM_ID)).thenReturn(Optional.of(film));

        assertThatThrownBy(() -> service.update(AppUser.OWNER_ID, FILM_ID,
            new PreferencesRequest(THEATRICAL, null, null, null)))
            .isInstanceOf(NotFoundException.class)
            .hasMessage("No such film");

        verify(stored).insertIfAbsent(FILM_ID);
        verifyNoInteractions(choices);
    }
}
