package gregochr.cinefilm;

import static org.assertj.core.api.Assertions.assertThat;

import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;

/**
 * V45 ({@code user_film_choice}) on a database migrated only as far as V44: what is put there first and what must
 * come out of it, shared by the H2 test and the PostgreSQL one.
 */
public final class FilmChoiceMigration {

    private static final String COLUMNS = "film_id, last_edition_id, quality, audio_stream_id, subtitle";

    private FilmChoiceMigration() {
    }

    /** A film with everything chosen, one with each choice alone, and one with only a shared default. */
    public static void seedAtVersion44(Connection connection) throws SQLException {
        try (Statement statement = connection.createStatement()) {
            for (String row : List.of(
                "7, 8, '720p', 9, 'off', TRUE",
                "7, 8, NULL, NULL, NULL, FALSE",
                "7, NULL, 'original', NULL, NULL, FALSE",
                "NULL, NULL, NULL, 9, NULL, FALSE",
                "NULL, NULL, NULL, NULL, '12', FALSE",
                "7, NULL, NULL, NULL, NULL, TRUE")) {
                statement.execute("INSERT INTO film (title, sort_title, release_year, added_at) "
                    + "VALUES ('Heat', 'heat', 1995, CURRENT_TIMESTAMP)");
                statement.execute("INSERT INTO film_preference (film_id, default_edition_id, last_edition_id, "
                    + "quality, audio_stream_id, subtitle, default_edition_chosen) "
                    + "VALUES ((SELECT max(id) FROM film), " + row + ")");
            }
        }
    }

    /** Every choice is the owner's in the new table, value for value, and the old table is as it was. */
    public static void assertCopiedToTheOwner(Connection connection) throws SQLException {
        List<String> old = rows(connection, "SELECT " + COLUMNS + " FROM film_preference WHERE last_edition_id IS NOT "
            + "NULL OR quality IS NOT NULL OR audio_stream_id IS NOT NULL OR subtitle IS NOT NULL ORDER BY film_id");
        assertThat(old).hasSize(5);
        assertThat(rows(connection,
            "SELECT " + COLUMNS + " FROM user_film_choice WHERE user_id = 1 ORDER BY film_id"))
            .containsExactlyElementsOf(old);
        assertThat(rows(connection, "SELECT count(*) FROM user_film_choice")).containsExactly("5");
        assertThat(rows(connection, "SELECT count(*) FROM film_preference WHERE default_edition_id = 7"))
            .containsExactly("4");
    }

    /**
     * Deleting a film the way a rolled-back image does (the old row first, nothing known of the new table) takes the
     * new table's rows with it, and so does deleting a user.
     */
    public static void assertTheNewTableCascades(Connection connection) throws SQLException {
        try (Statement statement = connection.createStatement()) {
            statement.execute("DELETE FROM film_preference WHERE film_id = (SELECT min(id) FROM film)");
            statement.execute("DELETE FROM film WHERE id = (SELECT min(id) FROM film)");
            assertThat(rows(connection, "SELECT count(*) FROM user_film_choice")).containsExactly("4");
            statement.execute("DELETE FROM app_user WHERE id = 1");
            assertThat(rows(connection, "SELECT count(*) FROM user_film_choice")).containsExactly("0");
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
