package gregochr.cinefilm.health;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import java.util.stream.Collectors;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** The V46 migration's own SQL, run against plain in-memory H2 tables that already hold a record. */
class PlaybackHealthUserMigrationTest {

    private Connection connection;

    @BeforeEach
    void tablesBeforeTheMigration() throws SQLException, IOException {
        connection = DriverManager.getConnection(
            "jdbc:h2:mem:" + UUID.randomUUID() + ";MODE=PostgreSQL;DB_CLOSE_DELAY=-1");
        run("CREATE TABLE app_user (id BIGINT PRIMARY KEY)");
        run("INSERT INTO app_user (id) VALUES (1)");
        run("INSERT INTO app_user (id) VALUES (2)");
        run("CREATE TABLE playback_health (id BIGINT PRIMARY KEY, updated_at TIMESTAMP WITH TIME ZONE)");
        run("INSERT INTO playback_health (id) VALUES (10)");
        String sql;
        try (InputStream file = getClass().getResourceAsStream("/db/migration/V46__playback_health_user.sql")) {
            sql = new String(file.readAllBytes(), StandardCharsets.UTF_8);
        }
        String statements = Arrays.stream(sql.split("\n")).filter(line -> !line.startsWith("--"))
            .collect(Collectors.joining("\n"));
        for (String one : statements.split(";")) {
            if (!one.isBlank()) {
                run(one);
            }
        }
    }

    @AfterEach
    void close() throws SQLException {
        connection.close();
    }

    private void run(String sql) throws SQLException {
        try (Statement statement = connection.createStatement()) {
            statement.execute(sql);
        }
    }

    private List<String> rows() throws SQLException {
        try (Statement statement = connection.createStatement();
             ResultSet found = statement.executeQuery("SELECT id, user_id FROM playback_health ORDER BY id")) {
            List<String> rows = new ArrayList<>();
            while (found.next()) {
                rows.add(found.getLong(1) + ":" + found.getLong(2));
            }
            return rows;
        }
    }

    @Test
    void everyStoredRecordBecomesTheOwnersAndSoDoesThePreviousImagesInsert() throws SQLException {
        run("INSERT INTO playback_health (id) VALUES (11)");

        assertThat(rows()).containsExactly("10:1", "11:1");
    }

    @Test
    void aRecordMustNameAUserAndGoesWithThatUser() throws SQLException {
        run("INSERT INTO playback_health (id, user_id) VALUES (12, 2)");

        assertThatThrownBy(() -> run("INSERT INTO playback_health (id, user_id) VALUES (13, 99)"))
            .isInstanceOf(SQLException.class);
        run("DELETE FROM app_user WHERE id = 2");

        assertThat(rows()).containsExactly("10:1");
    }
}
