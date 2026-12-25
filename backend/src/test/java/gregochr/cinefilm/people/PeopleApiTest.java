package gregochr.cinefilm.people;

import static gregochr.cinefilm.TestData.MIN;
import static gregochr.cinefilm.TestData.NOW;
import static gregochr.cinefilm.TestData.edition;
import static gregochr.cinefilm.TestData.film;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import gregochr.cinefilm.ApiTestBase;
import gregochr.cinefilm.auth.AppUser;
import gregochr.cinefilm.auth.SignInEvent;
import gregochr.cinefilm.auth.SignInEventRepository;
import gregochr.cinefilm.auth.SignInOutcome;
import gregochr.cinefilm.config.NotFoundException;
import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.film.Film;
import gregochr.cinefilm.health.HealthSamples;
import gregochr.cinefilm.health.PlaybackHealthService;
import gregochr.cinefilm.playback.PlaybackDtos.PreferencesRequest;
import gregochr.cinefilm.playback.PlaybackService;
import gregochr.cinefilm.playback.PreferencesService;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** A viewer's account from start to end, against the whole application. */
@ExtendWith(OutputCaptureExtension.class)
class PeopleApiTest extends ApiTestBase {

    private static final List<String> PER_USER_TABLES = List.of("user_playback_state", "user_film_choice",
        "playback_health", "sign_in_event");

    @Autowired
    private SignInEventRepository events;

    @Autowired
    private PlaybackService playback;

    @Autowired
    private PreferencesService choosing;

    @Autowired
    private PlaybackHealthService health;

    @Autowired
    private JsonMapper json;

    private long create(String name, StringBuilder password) throws Exception {
        String body = mvc.perform(post("/api/admin/people").content("{\"name\":\"" + name + "\"}"))
            .andExpect(status().isCreated())
            .andReturn().getResponse().getContentAsString();
        JsonNode made = json.readTree(body);
        password.append(made.get("password").asString());
        return made.get("person").get("id").asLong();
    }

    private org.springframework.test.web.servlet.ResultActions signIn(String name, String password, String from)
        throws Exception {
        return mvc.perform(MockMvcRequestBuilders.post("/api/session").header("X-CineFilm", "1")
            .with(request -> {
                request.setRemoteAddr(from);
                return request;
            })
            .contentType("application/json")
            .content("{\"name\":\"" + name + "\",\"password\":\"" + password + "\"}"));
    }

    private int rows(String table, long user) {
        return jdbc.queryForObject("SELECT count(*) FROM " + table + " WHERE user_id = ?", Integer.class, user);
    }

    private String report(Edition edition) {
        var report = HealthSamples.example();
        report.put("editionId", edition.getId());
        return report.toString();
    }

    private Edition savedEdition() {
        Film film = film(null, "A film", 2000, NOW);
        edition(film, null, "Theatrical", 100 * MIN, null);
        return save(film).getEditions().get(0);
    }

    private void use(long user, Edition edition, String playbackId) {
        events.saveAndFlush(new SignInEvent(user, NOW, SignInOutcome.SIGNED_IN, "192.0.2.1", "A browser"));
        playback.reportProgress(user, edition.getId(), 5 * MIN);
        choosing.update(user, edition.getFilm().getId(), new PreferencesRequest(null, "480p", null, null));
        health.report(user, playbackId, report(edition));
    }

    @Test
    void aGeneratedPasswordSignsInHoweverItsGroupsAndCapitalsAreTyped() throws Exception {
        StringBuilder password = new StringBuilder();
        create("A viewer", password);
        String shown = password.toString();

        signIn("a VIEWER", shown, "192.0.2.21").andExpect(status().isOk());
        signIn("A viewer", shown.replace("-", ""), "192.0.2.22").andExpect(status().isOk());
        signIn("A viewer", shown.toUpperCase(java.util.Locale.ROOT).replace("-", " "), "192.0.2.23")
            .andExpect(status().isOk());
        signIn("A viewer", shown.substring(1), "192.0.2.24").andExpect(status().isUnauthorized());
    }

    @Test
    void aResetPasswordStopsTheOldOneWorking() throws Exception {
        StringBuilder password = new StringBuilder();
        long id = create("A viewer", password);

        String body = mvc.perform(post("/api/admin/people/" + id + "/password"))
            .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        String next = json.readTree(body).get("password").asString();

        assertThat(next).isNotEqualTo(password.toString());
        signIn("A viewer", password.toString(), "192.0.2.31").andExpect(status().isUnauthorized());
        signIn("A viewer", next, "192.0.2.32").andExpect(status().isOk());
    }

    @Test
    void theListNeverCarriesAHashAndTheSameNameInAnotherCaseIsTaken() throws Exception {
        create("A viewer", new StringBuilder());

        String list = mvc.perform(get("/api/admin/people")).andExpect(status().isOk())
            .andExpect(jsonPath("$.people.length()").value(1))
            .andExpect(jsonPath("$.people[0].name").value("A viewer"))
            .andExpect(jsonPath("$.people[0].signedIn").value(false))
            .andReturn().getResponse().getContentAsString();

        assertThat(list).doesNotContain("bcrypt", "password");
        mvc.perform(post("/api/admin/people").content("{\"name\":\"a viewer\"}"))
            .andExpect(status().isConflict())
            .andExpect(jsonPath("$.error").value("That name is taken"));
    }

    @Test
    void removingAViewerRemovesEveryRowOfTheirsAndNoneOfTheOwners() throws Exception {
        long id = create("A viewer", new StringBuilder());
        Edition edition = savedEdition();
        use(id, edition, "3f2b8c1e-5d4a-4e7b-9a60-1c2d3e4f5a6b");
        use(AppUser.OWNER_ID, edition, "0a1b2c3d-0000-4000-8000-0123456789ab");
        states.flush();
        for (String table : PER_USER_TABLES) {
            assertThat(rows(table, id)).as(table).isEqualTo(1);
        }

        mvc.perform(authed(MockMvcRequestBuilders.delete("/api/admin/people/" + id)))
            .andExpect(status().isNoContent());
        users.flush();

        for (String table : PER_USER_TABLES) {
            assertThat(rows(table, id)).as(table).isZero();
            assertThat(rows(table, AppUser.OWNER_ID)).as(table).isEqualTo(1);
        }
        assertThat(users.existsById(id)).isFalse();
    }

    @Test
    void aProgressReportStillRunningWhenItsViewerIsRemovedIsRefusedAndStoresNothing() {
        Edition edition = savedEdition();

        assertThatThrownBy(() -> playback.reportProgress(999, edition.getId(), 5 * MIN))
            .isInstanceOf(NotFoundException.class).hasMessage("No such edition");
        assertThat(rows("user_playback_state", 999)).isZero();
    }

    @Test
    void aChoiceStillRunningWhenItsViewerIsRemovedIsRefusedAndStoresNothing() {
        Edition edition = savedEdition();

        assertThatThrownBy(() -> choosing.update(999, edition.getFilm().getId(),
            new PreferencesRequest(null, "480p", null, null)))
            .isInstanceOf(NotFoundException.class).hasMessage("No such film");
        assertThat(rows("user_film_choice", 999)).isZero();
    }

    @Test
    void aRecordStillRunningWhenItsViewerIsRemovedIsRefusedByTheDatabase() {
        Edition edition = savedEdition();

        assertThatThrownBy(() -> health.report(999, "3f2b8c1e-5d4a-4e7b-9a60-1c2d3e4f5a6b", report(edition)))
            .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void theOwnersAccountCannotBeChangedThroughTheRoutes() throws Exception {
        mvc.perform(post("/api/admin/people/1/disable")).andExpect(status().isNotFound())
            .andExpect(jsonPath("$.error").value("No such person"));
        mvc.perform(authed(MockMvcRequestBuilders.delete("/api/admin/people/1")))
            .andExpect(status().isNotFound());

        assertThat(users.findById(AppUser.OWNER_ID)).get().extracting(AppUser::isDisabled).isEqualTo(false);
    }

    @Test
    void noLogHoldsAGeneratedPassword(CapturedOutput output) throws Exception {
        StringBuilder first = new StringBuilder();
        long id = create("Never logged", first);
        String body = mvc.perform(post("/api/admin/people/" + id + "/password")).andExpect(status().isOk())
            .andReturn().getResponse().getContentAsString();
        String second = json.readTree(body).get("password").asString();

        for (String password : List.of(first.toString(), second)) {
            assertThat(output.getAll()).doesNotContain(password, password.replace("-", ""));
        }
    }

    @Test
    void signInsAreLoggedForTheAdminWithoutWhatWasTypedAndRaiseTheTodo() throws Exception {
        events.deleteAll();
        StringBuilder password = new StringBuilder();
        long id = create("A viewer", password);
        signIn("A viewer", password.toString(), "192.0.2.41").andExpect(status().isOk());
        signIn("A viewer", "wrong", "192.0.2.42").andExpect(status().isUnauthorized());
        for (int i = 0; i < 6; i++) {
            signIn("typed-a-password-here", "wrong", "192.0.2.43");
        }

        mvc.perform(get("/api/admin/people/" + id + "/sign-ins")).andExpect(status().isOk())
            .andExpect(jsonPath("$.total").value(2))
            .andExpect(jsonPath("$.events[0].outcome").value("REFUSED"))
            .andExpect(jsonPath("$.events[0].address").value("192.0.2.42"))
            .andExpect(jsonPath("$.events[1].outcome").value("SIGNED_IN"));
        mvc.perform(get("/api/admin/people/sign-ins")).andExpect(status().isOk())
            .andExpect(jsonPath("$.total").value(6))
            .andExpect(jsonPath("$.events[0].outcome").value("LOCKED_OUT"));
        mvc.perform(get("/api/admin/summary")).andExpect(jsonPath("$.todo.signInTries").value(7));
        assertThat(jdbc.queryForList("SELECT * FROM sign_in_event").toString())
            .doesNotContain("typed-a-password-here", "wrong");
    }
}
