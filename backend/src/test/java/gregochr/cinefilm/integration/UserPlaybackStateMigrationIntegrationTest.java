package gregochr.cinefilm.integration;

import static org.assertj.core.api.Assertions.assertThat;

import gregochr.cinefilm.PlaybackStateMigration;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

/**
 * V44 on PostgreSQL: a database migrated only as far as V43 holds playback state, then V44 is applied. It runs in a
 * schema of its own, beside the one the application context migrated.
 */
class UserPlaybackStateMigrationIntegrationTest extends IntegrationTestBase {

    private static final String SCHEMA = "user_playback_state_test";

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
    void everyRowFromBeforeV44ArrivesAsTheOwnersAndTheNewTableCascades() throws Exception {
        migrate("43");
        try (Connection connection = connection()) {
            PlaybackStateMigration.seedAtVersion43(connection);

            migrate("44");

            PlaybackStateMigration.assertCopiedToTheOwner(connection);
            try (Statement statement = connection.createStatement();
                 ResultSet found = statement.executeQuery("SELECT count(*) FROM pg_indexes WHERE schemaname = '"
                     + SCHEMA + "' AND indexname = 'idx_user_playback_state_edition'")) {
                assertThat(found.next()).isTrue();
                assertThat(found.getInt(1)).isOne();
            }
            PlaybackStateMigration.assertTheNewTableCascades(connection);
        }
    }
}
