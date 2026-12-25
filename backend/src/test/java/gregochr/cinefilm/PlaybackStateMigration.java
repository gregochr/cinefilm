package gregochr.cinefilm;

import static org.assertj.core.api.Assertions.assertThat;

import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;

/**
 * V44 ({@code user_playback_state}) on a database migrated only as far as V43: what is put there first and what must
 * come out of it, shared by the H2 test and the PostgreSQL one.
 */
public final class PlaybackStateMigration {

    private static final String COLUMNS = "edition_id, position_ms, watched, watched_at, last_played_at, "
        + "hidden_from_continue_watching, hidden_at";

    private PlaybackStateMigration() {
    }

    /** One row of every kind: in progress, watched, rewatching, hidden, and one with no times at all. */
    public static void seedAtVersion43(Connection connection) throws SQLException {
        try (Statement statement = connection.createStatement()) {
            statement.execute("INSERT INTO film (title, sort_title, release_year, added_at) "
                + "VALUES ('Heat', 'heat', 1995, CURRENT_TIMESTAMP)");
            for (String row : List.of(
                "1000, FALSE, NULL, TIMESTAMP WITH TIME ZONE '2024-03-01 10:00:00+00', FALSE, NULL",
                "0, TRUE, TIMESTAMP WITH TIME ZONE '2024-03-02 11:00:00+00', "
                    + "TIMESTAMP WITH TIME ZONE '2024-03-02 11:00:00+00', FALSE, NULL",
                "2000, TRUE, TIMESTAMP WITH TIME ZONE '2024-02-01 09:00:00+00', "
                    + "TIMESTAMP WITH TIME ZONE '2024-03-03 12:00:00+00', FALSE, NULL",
                "3000, FALSE, NULL, TIMESTAMP WITH TIME ZONE '2024-03-04 13:00:00+00', TRUE, "
                    + "TIMESTAMP WITH TIME ZONE '2024-03-05 14:00:00+00'",
                "0, FALSE, NULL, NULL, FALSE, NULL")) {
                statement.execute("INSERT INTO edition (film_id, name, runtime_ms) "
                    + "VALUES ((SELECT max(id) FROM film), 'Cut', 10200000)");
                statement.execute("INSERT INTO playback_state (" + COLUMNS + ") "
                    + "VALUES ((SELECT max(id) FROM edition), " + row + ")");
            }
        }
    }

    /** Every old row is the owner's in the new table, value for value, and the old table is as it was. */
    public static void assertCopiedToTheOwner(Connection connection) throws SQLException {
        List<String> old = rows(connection, "SELECT " + COLUMNS + " FROM playback_state ORDER BY edition_id");
        assertThat(old).hasSize(5);
        assertThat(rows(connection,
            "SELECT " + COLUMNS + " FROM user_playback_state WHERE user_id = 1 ORDER BY edition_id"))
            .containsExactlyElementsOf(old);
        assertThat(rows(connection, "SELECT count(*) FROM user_playback_state")).containsExactly("5");
    }

    /**
     * Deleting an edition the way a rolled-back image does (old rows first, nothing known of the new table) takes the
     * new table's rows with it, and so does deleting a user.
     */
    public static void assertTheNewTableCascades(Connection connection) throws SQLException {
        try (Statement statement = connection.createStatement()) {
            statement.execute("DELETE FROM playback_state WHERE edition_id = (SELECT min(id) FROM edition)");
            statement.execute("DELETE FROM edition WHERE id = (SELECT min(id) FROM edition)");
            assertThat(rows(connection, "SELECT count(*) FROM user_playback_state")).containsExactly("4");
            statement.execute("DELETE FROM app_user WHERE id = 1");
            assertThat(rows(connection, "SELECT count(*) FROM user_playback_state")).containsExactly("0");
        }
    }

    private static List<String> rows(Connection connection, String sql) throws SQLException {
        List<String> found = new ArrayList<>();
        try (Statement statement = connection.createStatement(); ResultSet result = statement.executeQuery(sql)) {
            int columns = result.getMetaData().getColumnCount();
            while (result.next()) {
                List<String> row = new ArrayList<>();
                for (int i = 1; i <= columns; i++) {
                    row.add(result.getString(i));
                }
                found.add(String.join("|", row));
            }
        }
        return found;
    }
}
