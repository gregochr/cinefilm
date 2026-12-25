package gregochr.cinefilm.integration;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;

/**
 * The runbook's statement for going forward again after a rollback past V44 (operations.md, "Roll back"), on
 * PostgreSQL. It is read out of the runbook, so the test and the runbook cannot drift apart. "Before" is a time from
 * before V44 was applied to this database, "during" one after it.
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

        jdbc.execute(runbookStatement());

        assertThat(rows(1)).containsExactly(
            playedInTheRollback + ":2000:false",
            playedSinceOnTheNewRelease + ":1000:false",
            onlyInTheOldTable + ":0:true",
            newRowWithNoTimes + ":2000:false",
            unwatchedOnTheNewRelease + ":0:false");
        assertThat(rows(viewer)).containsExactly(playedInTheRollback + ":7000:false");
    }
}
