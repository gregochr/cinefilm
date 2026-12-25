package gregochr.cinefilm.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import gregochr.cinefilm.ApiTestBase;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Sign-ins through the whole application to Admin's lists and to-do. Committed, not rolled back: the log is written by
 * a thread of its own, which sees only what is committed.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class SignInLogFlowTest extends ApiTestBase {

    @Autowired
    private SignInLog log;

    @Autowired
    private SignInEventRepository events;

    @Autowired
    private JsonMapper json;

    private long viewer;

    @BeforeEach
    void empty() throws Exception {
        log.awaitWrites();
        events.deleteAll();
    }

    @AfterEach
    void remove() throws Exception {
        log.awaitWrites();
        events.deleteAll();
        users.deleteById(viewer);
    }

    private void signIn(String name, String password, String from, int expected) throws Exception {
        mvc.perform(MockMvcRequestBuilders.post("/api/session").header("X-CineFilm", "1")
            .with(request -> {
                request.setRemoteAddr(from);
                return request;
            })
            .contentType("application/json")
            .content("{\"name\":\"" + name + "\",\"password\":\"" + password + "\"}"))
            .andExpect(status().is(expected));
    }

    @Test
    void signInsAreListedWithoutWhatWasTypedAndOnlyTriesAtAViewersNameRaiseTheTodo() throws Exception {
        JsonNode made = json.readTree(mvc.perform(post("/api/admin/people").content("{\"name\":\"Logged\"}"))
            .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString());
        viewer = made.get("person").get("id").asLong();
        signIn("Logged", made.get("password").asString(), "192.0.2.141", 200);
        for (int i = 0; i < 5; i++) {
            signIn("typed-a-password-here", "wrong", "192.0.2.143", 401);
        }
        signIn("typed-a-password-here", "wrong", "192.0.2.143", 429);
        for (int i = 0; i < 9; i++) {
            signIn("Logged", "wrong", "192.0.2." + (150 + i), 401);
        }
        log.awaitWrites();
        mvc.perform(get("/api/admin/summary")).andExpect(jsonPath("$.todo.signInTries").value(0));

        signIn("Logged", "wrong", "192.0.2.159", 401);
        log.awaitWrites();

        mvc.perform(get("/api/admin/summary")).andExpect(jsonPath("$.todo.signInTries").value(10));
        mvc.perform(get("/api/admin/people/" + viewer + "/sign-ins?size=100")).andExpect(status().isOk())
            .andExpect(jsonPath("$.total").value(11))
            .andExpect(jsonPath("$.events[0].outcome").value("REFUSED"))
            .andExpect(jsonPath("$.events[0].address").value("192.0.2.159"))
            .andExpect(jsonPath("$.events[10].outcome").value("SIGNED_IN"));
        mvc.perform(get("/api/admin/people/sign-ins")).andExpect(status().isOk())
            .andExpect(jsonPath("$.total").value(6))
            .andExpect(jsonPath("$.events[0].outcome").value("LOCKED_OUT"));
        assertThat(jdbc.queryForList("SELECT * FROM sign_in_event").toString())
            .doesNotContain("typed-a-password-here", "wrong");
    }
}
