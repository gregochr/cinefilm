package gregochr.cinefilm.film;

import gregochr.cinefilm.FilmChoiceMigration;
import java.sql.Connection;
import java.sql.DriverManager;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;

/** V45 on H2 (PostgreSQL mode), run by Flyway as the application runs it. */
class UserFilmChoiceMigrationTest {

    private final String url = "jdbc:h2:mem:" + UUID.randomUUID() + ";MODE=PostgreSQL;DB_CLOSE_DELAY=-1";

    private void migrate(String target) {
        Flyway.configure().dataSource(url, "sa", "").target(target).load().migrate();
    }

    @Test
    void everyChoiceFromBeforeV45ArrivesAsTheOwnersAndTheNewTableCascades() throws Exception {
        migrate("44");
        try (Connection connection = DriverManager.getConnection(url, "sa", "")) {
            FilmChoiceMigration.seedAtVersion44(connection);

            migrate("45");

            FilmChoiceMigration.assertCopiedToTheOwner(connection);
            FilmChoiceMigration.assertTheNewTableCascades(connection);
        }
    }
}
