package gregochr.cinefilm.film;

import static gregochr.cinefilm.TestData.file;
import static gregochr.cinefilm.TestData.MIN;
import static gregochr.cinefilm.TestData.NOW;
import static gregochr.cinefilm.TestData.edition;
import static gregochr.cinefilm.TestData.film;
import static gregochr.cinefilm.TestData.state;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import gregochr.cinefilm.auth.AppUser;
import gregochr.cinefilm.playback.PlaybackState;
import gregochr.cinefilm.playback.PlaybackStateRepository;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

@ExtendWith(MockitoExtension.class)
class LibraryLoaderTest {

    @Mock
    private FilmRepository films;

    @Mock
    private PlaybackStateRepository states;

    private LibraryLoader loader;
    private Film heat;
    private Film alien;
    private Edition heatCut;

    @BeforeEach
    void setUp() {
        loader = new LibraryLoader(films, states);
        heat = film(1L, "Heat", 1995, NOW);
        heatCut = edition(heat, 10L, "Theatrical Cut", 170 * MIN, null);
        alien = film(2L, "Alien", 1979, NOW);
        edition(alien, 20L, "Theatrical Cut", 117 * MIN, null);
    }

    @Test
    void loadAllWrapsEveryFilmWithThePlaybackStateOfItsEditions() {
        PlaybackState heatState = state(heatCut, 64 * MIN, false, NOW, null);
        when(films.findAll()).thenReturn(List.of(heat, alien));
        when(states.findByUserId(AppUser.OWNER_ID)).thenReturn(List.of(heatState));

        List<FilmView> views = loader.loadAll(AppUser.OWNER_ID);

        assertThat(views).extracting(FilmView::film).containsExactly(heat, alien);
        assertThat(views.get(0).state(heatCut)).containsSame(heatState);
        assertThat(views.get(1).state(alien.getEditions().get(0))).isEmpty();
    }

    @Test
    void viewsWrapOnlyTheFilmsGivenButStillSeeTheirState() {
        PlaybackState heatState = state(heatCut, 0, true, NOW, NOW);
        when(states.findByUserId(AppUser.OWNER_ID)).thenReturn(List.of(heatState));

        List<FilmView> views = loader.views(AppUser.OWNER_ID, List.of(heat));

        assertThat(views).hasSize(1);
        assertThat(views.get(0).film()).isSameAs(heat);
        assertThat(views.get(0).watched()).isTrue();
    }

    @Test
    void anEmptyLibraryLoadsNothing() {
        when(films.findAll()).thenReturn(List.of());
        when(states.findByUserId(AppUser.OWNER_ID)).thenReturn(List.of());

        assertThat(loader.loadAll(AppUser.OWNER_ID)).isEmpty();
    }

    @Test
    void filmsWhoseOnlyFileIsMissingProtectedOrAwaitingConversionAreLeftOutOfBrowse() {
        Film missing = film(3L, "Missing", 2000, NOW);
        file(edition(missing, 30L, "Original", 90 * MIN, null), "m.m4v").setPresence(Presence.MISSING);
        Film drm = film(4L, "Drm", 2000, NOW);
        file(edition(drm, 40L, "Original", 90 * MIN, null), "d.m4v").setPlayability(Playability.PROTECTED);
        Film avi = film(5L, "Avi", 2000, NOW);
        file(edition(avi, 50L, "Original", 90 * MIN, null), "a.avi").setPlayability(Playability.NEEDS_CONVERSION);
        Film broken = film(6L, "Broken", 2000, NOW);
        file(edition(broken, 60L, "Original", 90 * MIN, null), "b.m4v").setPlayability(Playability.UNREADABLE);
        Film fine = film(7L, "Fine", 2000, NOW);
        file(edition(fine, 70L, "Original", 90 * MIN, null), "f.m4v");
        when(films.findAll()).thenReturn(List.of(heat, missing, drm, avi, broken, fine));
        when(states.findByUserId(AppUser.OWNER_ID)).thenReturn(List.of());

        assertThat(loader.loadAll(AppUser.OWNER_ID)).extracting(v -> v.film().getTitle())
            .containsExactly("Heat", "Fine");
        assertThat(loader.views(AppUser.OWNER_ID, List.of(missing, fine))).extracting(v -> v.film().getTitle())
            .containsExactly("Fine");
    }

    @Test
    void eachViewCarriesTheAskingUsersStateAndNobodyElses() {
        PlaybackState theirs = new PlaybackState(2L, heatCut.getId());
        theirs.setPositionMs(5 * MIN);
        when(films.findAll()).thenReturn(List.of(heat));
        when(states.findByUserId(2L)).thenReturn(List.of(theirs));

        assertThat(loader.loadAll(2L).get(0).state(heatCut)).containsSame(theirs);
    }

    @Test
    void filmsAloneAreTheBrowsableOnesAndReadNobodysState() {
        Film missing = film(3L, "Missing", 2000, NOW);
        file(edition(missing, 30L, "Original", 90 * MIN, null), "m.m4v").setPresence(Presence.MISSING);
        when(films.findAll()).thenReturn(List.of(heat, missing, alien));

        assertThat(loader.films()).containsExactly(heat, alien);

        verifyNoInteractions(states);
    }
}
