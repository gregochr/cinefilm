package gregochr.cinefilm.playback;

import gregochr.cinefilm.PlaybackStateMigration;
import java.sql.Connection;
import java.sql.DriverManager;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;

/** V44 on H2 (PostgreSQL mode), run by Flyway as the application runs it. */
class UserPlaybackStateMigrationTest {

    private final String url = "jdbc:h2:mem:" + UUID.randomUUID() + ";MODE=PostgreSQL;DB_CLOSE_DELAY=-1";

    private void migrate(String target) {
        Flyway.configure().dataSource(url, "sa", "").target(target).load().migrate();
    }

    @Test
    void everyRowFromBeforeV44ArrivesAsTheOwnersAndTheNewTableCascades() throws Exception {
        migrate("43");
        try (Connection connection = DriverManager.getConnection(url, "sa", "")) {
            PlaybackStateMigration.seedAtVersion43(connection);

            migrate("44");

            PlaybackStateMigration.assertCopiedToTheOwner(connection);
            PlaybackStateMigration.assertTheNewTableCascades(connection);
        }
    }
}
