package gregochr.cinefilm;


import gregochr.cinefilm.auth.AppUser;
import gregochr.cinefilm.auth.AppUserRepository;
import gregochr.cinefilm.auth.Role;
import gregochr.cinefilm.collection.FilmCollectionRepository;
import gregochr.cinefilm.film.CreditRepository;
import gregochr.cinefilm.film.Film;
import gregochr.cinefilm.film.FilmPreferenceRepository;
import gregochr.cinefilm.film.FilmRepository;
import gregochr.cinefilm.film.UserFilmChoice;
import gregochr.cinefilm.film.UserFilmChoiceRepository;
import gregochr.cinefilm.person.PersonRepository;
import gregochr.cinefilm.playback.PlaybackState;
import gregochr.cinefilm.playback.PlaybackStateRepository;
import java.util.Optional;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders;
import org.springframework.transaction.annotation.Transactional;

/** Base for MockMvc tests: in-memory H2, rolled back after each test, signed in as the owner by default. */
@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
@Transactional
@TrustedIngress
public abstract class ApiTestBase {

    @Autowired
    protected MockMvc mvc;

    @Autowired
    protected FilmRepository films;

    @Autowired
    protected PersonRepository people;

    @Autowired
    protected FilmCollectionRepository collections;

    @Autowired
    protected CreditRepository credits;

    @Autowired
    protected PlaybackStateRepository states;

    @Autowired
    protected AppUserRepository users;

    @Autowired
    protected JdbcTemplate jdbc;

    @Autowired
    protected FilmPreferenceRepository preferences;

    @Autowired
    protected UserFilmChoiceRepository choices;

    protected static MockHttpServletRequestBuilder authed(MockHttpServletRequestBuilder builder) {
        return builder.with(SignedIn.owner()).header("X-CineFilm", "1");
    }

    protected static MockHttpServletRequestBuilder get(String url, Object... vars) {
        return authed(MockMvcRequestBuilders.get(url, vars));
    }

    protected static MockHttpServletRequestBuilder put(String url, Object... vars) {
        return authed(MockMvcRequestBuilders.put(url, vars)).contentType("application/json");
    }

    protected static MockHttpServletRequestBuilder post(String url, Object... vars) {
        return authed(MockMvcRequestBuilders.post(url, vars)).contentType("application/json");
    }

    protected Film save(Film film) {
        return films.save(film);
    }

    protected PlaybackState saveState(PlaybackState state) {
        return states.save(state);
    }

    /** A new, unsaved row of the owner's choices for a film. */
    protected static UserFilmChoice ownerChoice(Long filmId) {
        return new UserFilmChoice(AppUser.OWNER_ID, filmId);
    }

    /** The owner's stored choices for a film. */
    protected Optional<UserFilmChoice> findOwnerChoice(Long filmId) {
        return choices.findById(new UserFilmChoice.Key(AppUser.OWNER_ID, filmId));
    }

    /** A second viewer's id (a new row of {@code app_user}). */
    protected Long createViewer() {
        return users.saveAndFlush(new AppUser("A viewer", Role.VIEWER, "{bcrypt}hash", null, false, TestData.NOW))
            .getId();
    }

    /** A row of the pre-V44 table, as the image before this release wrote it. */
    protected void insertLegacyState(Long editionId) {
        jdbc.update("INSERT INTO playback_state (edition_id, position_ms, watched) VALUES (?, 1000, FALSE)",
            editionId);
    }

    /** How many rows of the pre-V44 table the edition has. */
    protected int legacyStates(Long editionId) {
        return jdbc.queryForObject("SELECT count(*) FROM playback_state WHERE edition_id = ?", Integer.class,
            editionId);
    }
}
