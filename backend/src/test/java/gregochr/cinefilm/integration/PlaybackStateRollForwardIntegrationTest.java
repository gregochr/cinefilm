package gregochr.cinefilm.integration;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Statement;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.ConnectionCallback;
import org.springframework.jdbc.core.JdbcTemplate;

/**
 * The runbook's statement for going forward again after a rollback past V44 (operations.md, "Roll back"), on
 * PostgreSQL. It is read out of the runbook, so the test and the runbook cannot drift apart. The test dates V44 to
 * noon on a summer day in London (11:00 UTC), which is how the application writes it, and runs the statement in a UTC
 * session, as psql's may be. "Before" is a time before that, "during" one after it.
 */
class PlaybackStateRollForwardIntegrationTest extends IntegrationTestBase {

    private static final Path OPERATIONS = Path.of("..", "docs", "engineering", "operations.md");
    private static final String BEFORE = "TIMESTAMP WITH TIME ZONE '2024-03-01 10:00:00+00'";
    private static final String DURING = "now() + INTERVAL '1 day'";
    private static final String LATER = "now() + INTERVAL '2 days'";

    @Autowired
    private JdbcTemplate jdbc;

    private static String runbookStatement() throws IOException {
        Matcher found = Pattern.compile("<<'SQL'\\n(INSERT INTO user_playback_state .*?)\\nSQL\\n", Pattern.DOTALL)
            .matcher(Files.readString(OPERATIONS));
        assertThat(found.find()).as("the statement is in operations.md").isTrue();
        return found.group(1);
    }

    private void runInAUtcSession(String statement) {
        jdbc.execute((ConnectionCallback<Void>) connection -> {
            try (Statement session = connection.createStatement()) {
                session.execute("SET TIME ZONE 'UTC'");
                session.execute(statement);
                session.execute("RESET TIME ZONE");
            }
            return null;
        });
    }

    private Long edition() {
        jdbc.update("INSERT INTO film (title, sort_title, release_year, added_at) "
            + "VALUES ('Heat', 'heat', 1995, now())");
        return jdbc.queryForObject("INSERT INTO edition (film_id, name, runtime_ms) "
            + "VALUES ((SELECT max(id) FROM film), 'Cut', 10200000) RETURNING id", Long.class);
    }

    private void old(Long edition, long position, String watchedAt, String lastPlayedAt) {
        jdbc.update("INSERT INTO playback_state (edition_id, position_ms, watched, watched_at, last_played_at) "
            + "VALUES (?, ?, " + (watchedAt == null ? "FALSE" : "TRUE") + ", " + watchedAt + ", " + lastPlayedAt
            + ")", edition, position);
    }

    private void current(long user, Long edition, long position, String lastPlayedAt) {
        jdbc.update("INSERT INTO user_playback_state (user_id, edition_id, position_ms, watched, last_played_at) "
            + "VALUES (?, ?, ?, FALSE, " + lastPlayedAt + ")", user, edition, position);
    }

    private List<String> rows(long user) {
        return jdbc.queryForList("SELECT edition_id || ':' || position_ms || ':' || watched FROM user_playback_state "
            + "WHERE user_id = ? ORDER BY edition_id", String.class, user);
    }

    @Test
    void whatChangedLastWinsAndOnlyWhatChangedSinceV44IsTaken() throws Exception {
        assertThat(jdbc.update("UPDATE flyway_schema_history SET installed_on = TIMESTAMP '2024-07-01 12:00:00' "
            + "WHERE version = '44'")).isOne();
        Long viewer = jdbc.queryForObject("INSERT INTO app_user (name, name_key, role) "
            + "VALUES ('A viewer', 'a viewer', 'VIEWER') RETURNING id", Long.class);
        Long playedInTheRollback = edition();
        old(playedInTheRollback, 2000, null, DURING);
        current(1, playedInTheRollback, 1000, BEFORE);
        current(viewer, playedInTheRollback, 7000, BEFORE);
        Long playedSinceOnTheNewRelease = edition();
        old(playedSinceOnTheNewRelease, 2000, null, DURING);
        current(1, playedSinceOnTheNewRelease, 1000, LATER);
        Long onlyInTheOldTable = edition();
        old(onlyInTheOldTable, 0, DURING, null);
        Long oldRowWithNoTimes = edition();
        old(oldRowWithNoTimes, 2000, null, null);
        Long newRowWithNoTimes = edition();
        old(newRowWithNoTimes, 2000, null, DURING);
        current(1, newRowWithNoTimes, 0, null);
        Long unwatchedOnTheNewRelease = edition();
        old(unwatchedOnTheNewRelease, 0, BEFORE, null);
        current(1, unwatchedOnTheNewRelease, 0, null);
        Long removedByTheNewRelease = edition();
        old(removedByTheNewRelease, 2000, null, BEFORE);
        Long lastPlayedASecondBeforeV44 = edition();
        old(lastPlayedASecondBeforeV44, 3000, null, "TIMESTAMP WITH TIME ZONE '2024-07-01 10:59:59+00'");
        Long lastPlayedASecondAfterV44 = edition();
        old(lastPlayedASecondAfterV44, 4000, null, "TIMESTAMP WITH TIME ZONE '2024-07-01 11:00:01+00'");

        runInAUtcSession(runbookStatement());

        assertThat(rows(1)).containsExactly(
            playedInTheRollback + ":2000:false",
            playedSinceOnTheNewRelease + ":1000:false",
            onlyInTheOldTable + ":0:true",
            newRowWithNoTimes + ":2000:false",
            unwatchedOnTheNewRelease + ":0:false",
            lastPlayedASecondAfterV44 + ":4000:false");
        assertThat(rows(viewer)).containsExactly(playedInTheRollback + ":7000:false");
    }
}
