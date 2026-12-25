package gregochr.cinefilm.integration;

import static org.assertj.core.api.Assertions.assertThat;

import gregochr.cinefilm.FilmChoiceMigration;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

/**
 * V45 on PostgreSQL: a database migrated only as far as V44 holds film choices, then V45 is applied. It runs in a
 * schema of its own, beside the one the application context migrated.
 */
class UserFilmChoiceMigrationIntegrationTest extends IntegrationTestBase {

    private static final String SCHEMA = "user_film_choice_test";

    private void migrate(String target) {
        Flyway.configure()
            .dataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword())
            .schemas(SCHEMA)
            .target(target)
            .load()
            .migrate();
    }

    private Connection connection() throws SQLException {
        return DriverManager.getConnection(POSTGRES.getJdbcUrl() + "&currentSchema=" + SCHEMA,
            POSTGRES.getUsername(), POSTGRES.getPassword());
    }

    @AfterEach
    void dropTheSchema() throws SQLException {
        try (Connection connection = connection(); Statement statement = connection.createStatement()) {
            statement.execute("DROP SCHEMA IF EXISTS " + SCHEMA + " CASCADE");
        }
    }

    @Test
    void everyChoiceFromBeforeV45ArrivesAsTheOwnersAndTheNewTableCascades() throws Exception {
        migrate("44");
        try (Connection connection = connection()) {
            FilmChoiceMigration.seedAtVersion44(connection);

            migrate("45");

            FilmChoiceMigration.assertCopiedToTheOwner(connection);
            try (Statement statement = connection.createStatement();
                 ResultSet found = statement.executeQuery("SELECT count(*) FROM pg_indexes WHERE schemaname = '"
                     + SCHEMA + "' AND indexname = 'idx_user_film_choice_film'")) {
                assertThat(found.next()).isTrue();
                assertThat(found.getInt(1)).isOne();
            }
            FilmChoiceMigration.assertTheNewTableCascades(connection);
        }
    }
}
