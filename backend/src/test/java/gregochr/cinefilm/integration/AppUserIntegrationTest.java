package gregochr.cinefilm.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import gregochr.cinefilm.TestData;
import gregochr.cinefilm.auth.AppUser;
import gregochr.cinefilm.auth.AppUserRepository;
import gregochr.cinefilm.auth.Role;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.test.json.JsonCompareMode;
import org.springframework.test.web.servlet.MockMvc;

/**
 * {@code app_user} on PostgreSQL, which does not advance an identity for the owner's explicit id: the migration's
 * restart is what stops the first viewer colliding with it.
 */
@AutoConfigureMockMvc
class AppUserIntegrationTest extends IntegrationTestBase {

    @Autowired
    private MockMvc mvc;

    @Autowired
    private AppUserRepository users;

    private AppUser createViewer(String name) {
        return users.saveAndFlush(new AppUser(name, Role.VIEWER, "{bcrypt}hash", null, false, TestData.NOW));
    }

    @Test
    void aViewerCreatedAfterTheMigrationsGetsAnIdPastTheOwnersAndNamesStayUniqueWhateverTheirCase() {
        assertThat(users.findByNameKey("owner")).map(AppUser::getId).contains(1L);

        assertThat(createViewer("Viewer").getId()).isGreaterThanOrEqualTo(2);
        assertThatThrownBy(() -> createViewer("VIEWER")).isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void aNameHoldingANulIsRefusedLikeAnyOtherNotAServerError() throws Exception {
        mvc.perform(post("/api/session").header("X-CineFilm", "1").contentType("application/json")
                .content("{\"name\":\"a\\u0000b\",\"password\":\"secret\"}"))
            .andExpect(status().isUnauthorized())
            .andExpect(content().json("{\"authenticated\":false}", JsonCompareMode.STRICT));
    }
}
