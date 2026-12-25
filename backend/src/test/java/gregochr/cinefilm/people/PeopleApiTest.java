package gregochr.cinefilm.people;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import gregochr.cinefilm.ApiTestBase;
import gregochr.cinefilm.auth.AppUser;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** A viewer's account from start to end, against the whole application. */
@ExtendWith(OutputCaptureExtension.class)
class PeopleApiTest extends ApiTestBase {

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
    void theOwnersAccountCannotBeChangedThroughTheRoutes() throws Exception {
        mvc.perform(post("/api/admin/people/1/disable")).andExpect(status().isNotFound())
            .andExpect(jsonPath("$.error").value("No such person"));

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
}
