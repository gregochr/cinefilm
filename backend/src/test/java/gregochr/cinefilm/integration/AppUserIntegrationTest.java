package gregochr.cinefilm.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import gregochr.cinefilm.TestData;
import gregochr.cinefilm.auth.AppUser;
import gregochr.cinefilm.auth.AppUserRepository;
import gregochr.cinefilm.auth.Role;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataIntegrityViolationException;

/**
 * {@code app_user} on PostgreSQL, which does not advance an identity for the owner's explicit id: the migration's
 * restart is what stops the first viewer colliding with it.
 */
class AppUserIntegrationTest extends IntegrationTestBase {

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
}
