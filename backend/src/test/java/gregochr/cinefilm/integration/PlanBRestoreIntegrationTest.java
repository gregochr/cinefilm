package gregochr.cinefilm.integration;

import static org.assertj.core.api.Assertions.assertThat;

import gregochr.cinefilm.PlaybackStateMigration;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;

/**
 * The runbook's Plan B (operations.md, "Roll back") on PostgreSQL: a dump from before V44, taken with the backup
 * script's own {@code pg_dump} command, is restored over a database that has since moved on. The commands are read out
 * of the runbook and the script, so they cannot drift apart from the test. They run inside the container against a
 * database called {@code cinefilm}, as in production, made here beside the application context's own.
 */
class PlanBRestoreIntegrationTest extends IntegrationTestBase {

    private static final Path OPERATIONS = Path.of("..", "docs", "engineering", "operations.md");
    private static final Path BACKUP_SCRIPT = Path.of("..", "scripts", "pre-release-backup.sh");
    private static final String DUMP = "/tmp/before-v44.dump";
    /** The script inside {@code docker exec [-i] cinefilm-db sh -c '...'}. */
    private static final Pattern IN_THE_CONTAINER =
        Pattern.compile("docker exec (?:-i )?cinefilm-db sh -c '([^']*)'");

    private static List<String> commands(String text) {
        return IN_THE_CONTAINER.matcher(text).results().map(found -> found.group(1)).toList();
    }

    /** The three commands of the runbook's restore block: create, restore, swap. */
    private static List<String> runbookCommands() throws IOException {
        Matcher block = Pattern.compile("```bash\\n(docker compose stop cinefilm &&\\n.*?)```", Pattern.DOTALL)
            .matcher(Files.readString(OPERATIONS));
        assertThat(block.find()).as("the restore block is in operations.md").isTrue();
        List<String> found = commands(block.group(1));
        assertThat(found).hasSize(3);
        assertThat(found.get(0)).startsWith("createdb ");
        assertThat(found.get(1)).startsWith("pg_restore ");
        assertThat(found.get(2)).startsWith("psql ").contains("RENAME");
        return found;
    }

    private static void inTheContainer(String command) throws IOException, InterruptedException {
        var result = POSTGRES.execInContainer("sh", "-c", command);
        assertThat(result.getExitCode()).as("%s: %s", command, result.getStderr()).isZero();
    }

    private static String url(String database) {
        return "jdbc:postgresql://" + POSTGRES.getHost() + ":" + POSTGRES.getMappedPort(5432) + "/" + database;
    }

    private static void migrate(String target) {
        Flyway.configure()
            .dataSource(url("cinefilm"), POSTGRES.getUsername(), POSTGRES.getPassword())
            .target(target)
            .load()
            .migrate();
    }

    /** Closed by the caller before any rename: PostgreSQL will not rename a database that has a session. */
    private static Connection connection(String database) throws SQLException {
        return DriverManager.getConnection(url(database), POSTGRES.getUsername(), POSTGRES.getPassword());
    }

    private static String value(String database, String query) throws SQLException {
        try (Connection connection = connection(database);
             Statement statement = connection.createStatement();
             ResultSet found = statement.executeQuery(query)) {
            assertThat(found.next()).isTrue();
            return found.getString(1);
        }
    }

    @Test
    void aDumpFromBeforeV44IsRestoredAndMigratesForwardAgain() throws Exception {
        inTheContainer("createdb -U \"$POSTGRES_USER\" cinefilm");
        migrate("43");
        try (Connection connection = connection("cinefilm")) {
            PlaybackStateMigration.seedAtVersion43(connection);
        }
        List<String> dump = commands(Files.readString(BACKUP_SCRIPT));
        assertThat(dump).singleElement().asString().startsWith("pg_dump ");
        inTheContainer(dump.getFirst() + " > " + DUMP);

        migrate("latest");
        try (Connection connection = connection("cinefilm");
             Statement statement = connection.createStatement()) {
            assertThat(statement.executeUpdate("UPDATE film SET title = 'Damaged'")).isOne();
        }
        List<String> restore = runbookCommands();

        inTheContainer(restore.get(0));
        inTheContainer(restore.get(1) + " < " + DUMP);
        inTheContainer(restore.get(2));

        assertThat(value("cinefilm", "SELECT title FROM film")).isEqualTo("Heat");
        assertThat(value("cinefilm",
            "SELECT version FROM flyway_schema_history ORDER BY installed_rank DESC LIMIT 1")).isEqualTo("43");
        assertThat(value("cinefilm", "SELECT to_regclass('user_playback_state')")).isNull();
        assertThat(value("cinefilm_damaged", "SELECT title FROM film")).isEqualTo("Damaged");

        migrate("latest");

        try (Connection connection = connection("cinefilm")) {
            PlaybackStateMigration.assertCopiedToTheOwner(connection);
        }
    }
}
