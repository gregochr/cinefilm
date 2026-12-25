package gregochr.cinefilm.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import gregochr.cinefilm.ApiTestBase;
import gregochr.cinefilm.TestData;
import gregochr.cinefilm.TestIngress;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.logging.LogLevel;
import org.springframework.boot.logging.LoggingSystem;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.json.JsonCompareMode;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders;

/** Accounts end to end: the table the migration makes (on H2), and a viewer's sign-in through the whole chain. */
@ExtendWith(OutputCaptureExtension.class)
class AccountsApiTest extends ApiTestBase {

    private static final String PASSWORD = "amber reel quiet harbour lantern";
    private static final String JSON = "application/json";

    @Autowired
    private AppUserRepository users;

    @Autowired
    private PasswordEncoder encoder;

    private AppUser createViewer(String name, boolean disabled) {
        return users.saveAndFlush(new AppUser(name, Role.VIEWER, encoder.encode(PASSWORD), null, disabled,
            TestData.NOW));
    }

    private static MockHttpServletRequestBuilder signIn(MockHttpSession session, String name, String password) {
        return MockMvcRequestBuilders.post("/api/session").session(session).header("X-CineFilm", "1")
            .contentType(JSON).content("{\"name\":\"" + name + "\",\"password\":\"" + password + "\"}");
    }

    private static MockHttpSession sessionOf(MvcResult result) {
        return (MockHttpSession) result.getRequest().getSession(false);
    }

    @Test
    void theMigrationMakesTheOwnerAsUserOneWithNoPassword() {
        AppUser owner = users.findByNameKey("owner").orElseThrow();

        assertThat(owner.getId()).isEqualTo(1);
        assertThat(owner.getName()).isEqualTo("owner");
        assertThat(owner.getRole()).isEqualTo(Role.OWNER);
        assertThat(owner.getPasswordHash()).isNull();
        assertThat(owner.isDisabled()).isFalse();
        assertThat(owner.getAccessUntil()).isNull();
    }

    @Test
    void theFirstViewerGetsAnIdPastTheOwners() {
        assertThat(createViewer("Viewer", false).getId()).isGreaterThanOrEqualTo(2);
    }

    @Test
    void twoNamesThatDifferOnlyInCaseCannotBothExist() {
        createViewer("Viewer", false);

        assertThatThrownBy(() -> createViewer("VIEWER", false)).isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void noViewerCanTakeTheOwnersName() {
        assertThatThrownBy(() -> createViewer("Owner", false)).isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void aNameOfMoreThanFortyCharactersIsRefusedByTheTable() {
        assertThatThrownBy(() -> createViewer("v".repeat(41), false))
            .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void aViewerSignsInFromOutsideAndMayBrowseButNotAdminister() throws Exception {
        createViewer("Viewer", false);
        MockHttpSession session = sessionOf(mvc.perform(signIn(new MockHttpSession(), " vIEWER ", PASSWORD)
                .header(TestIngress.HEADER, "wrong"))
            .andExpect(status().isOk())
            .andExpect(content().json("{\"authenticated\":true,\"name\":\"Viewer\",\"role\":\"VIEWER\"}",
                JsonCompareMode.STRICT))
            .andReturn());

        mvc.perform(MockMvcRequestBuilders.get("/api/session").session(session).header(TestIngress.HEADER, "wrong"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.name").value("Viewer"));
        mvc.perform(MockMvcRequestBuilders.get("/api/home").session(session).header(TestIngress.HEADER, "wrong"))
            .andExpect(status().isOk());
        for (String owners : List.of("/api/admin/settings", "/api/journeys/link-map")) {
            mvc.perform(MockMvcRequestBuilders.get(owners).session(session))
                .andExpect(status().isForbidden())
                .andExpect(content().json("{\"error\":\"Not allowed\"}", JsonCompareMode.STRICT));
        }
        mvc.perform(MockMvcRequestBuilders.delete("/api/session").session(session).header("X-CineFilm", "1")
                .header(TestIngress.HEADER, "wrong"))
            .andExpect(status().isOk());
        assertThat(session.isInvalid()).isTrue();
    }

    @Test
    void aDisabledViewerAndAWrongPasswordGetTheSameAnswerAsAnUnknownName() throws Exception {
        createViewer("Viewer", true);
        createViewer("Other", false);

        for (MockHttpServletRequestBuilder refused : List.of(
            signIn(new MockHttpSession(), "Viewer", PASSWORD),
            signIn(new MockHttpSession(), "Other", "not the password"),
            signIn(new MockHttpSession(), "Nobody", PASSWORD))) {
            // Failures count by address, and the context is shared, so these come from one of their own.
            mvc.perform(refused.remoteAddress("192.0.2.31"))
                .andExpect(status().isUnauthorized())
                .andExpect(content().json("{\"authenticated\":false}", JsonCompareMode.STRICT));
        }
    }

    @Test
    void signingInAsAViewerOnTheOwnersSessionLeavesNothingOfTheOwner() throws Exception {
        createViewer("Viewer", false);
        MockHttpSession owners = sessionOf(mvc.perform(signIn(new MockHttpSession(), "", "sesame"))
            .andExpect(status().isOk())
            .andReturn());
        owners.setAttribute("leftOver", "theOwners");

        MockHttpSession viewers = sessionOf(mvc.perform(signIn(owners, "Viewer", PASSWORD))
            .andExpect(status().isOk())
            .andReturn());

        assertThat(owners.isInvalid()).isTrue();
        assertThat(viewers.getAttribute("leftOver")).isNull();
        mvc.perform(MockMvcRequestBuilders.get("/api/admin/settings").session(viewers))
            .andExpect(status().isForbidden())
            .andExpect(jsonPath("$.error").value("Not allowed"));
    }

    @Test
    void noLogHoldsAPasswordWhetherTheSignInIsWellFormedOrNot(CapturedOutput output) throws Exception {
        String sentinel = "sentinel-7f3c-never-logged";
        LoggingSystem logging = LoggingSystem.get(getClass().getClassLoader());
        List<String> loggers = List.of("org.springframework.web", "org.springframework.security");
        loggers.forEach(logger -> logging.setLogLevel(logger, LogLevel.TRACE));
        try {
            mvc.perform(signIn(new MockHttpSession(), "nobody", sentinel)).andExpect(status().isUnauthorized());
            mvc.perform(signIn(new MockHttpSession(), "", sentinel)).andExpect(status().isUnauthorized());
            for (String malformed : List.of("{\"password\":\"" + sentinel + "\"",
                "{\"password\":{\"text\":\"" + sentinel + "\"}}")) {
                mvc.perform(MockMvcRequestBuilders.post("/api/session").header("X-CineFilm", "1").contentType(JSON)
                        .content(malformed))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.error").value("Invalid request"));
            }
        } finally {
            loggers.forEach(logger -> logging.setLogLevel(logger, null));
        }

        // The web layer's tracing is in the capture, so it is looking where a password would show. The body is read by
        // the controller itself, which logs none of it.
        assertThat(output.getAll()).contains("Writing [Status[authenticated=false").contains("BadRequestException")
            .doesNotContain(sentinel);
    }
}
