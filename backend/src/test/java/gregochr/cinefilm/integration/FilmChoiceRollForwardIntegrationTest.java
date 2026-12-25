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
 * The runbook's statement for going forward again after a rollback past V45 (operations.md, "Roll back"), on
 * PostgreSQL. It is read out of the runbook, so the test and the runbook cannot drift apart.
 */
class FilmChoiceRollForwardIntegrationTest extends IntegrationTestBase {

    private static final Path OPERATIONS = Path.of("..", "docs", "engineering", "operations.md");

    @Autowired
    private JdbcTemplate jdbc;

    private static String runbookStatement() throws IOException {
        Matcher found = Pattern.compile("<<'SQL'\\n(INSERT INTO user_film_choice .*?)\\nSQL\\n", Pattern.DOTALL)
            .matcher(Files.readString(OPERATIONS));
        assertThat(found.find()).as("the statement is in operations.md").isTrue();
        return found.group(1);
    }

    private Long film(String lastEditionId, String quality) {
        Long film = jdbc.queryForObject("INSERT INTO film (title, sort_title, release_year, added_at) "
            + "VALUES ('Heat', 'heat', 1995, now()) RETURNING id", Long.class);
        jdbc.update("INSERT INTO film_preference (film_id, default_edition_id, last_edition_id, quality) "
            + "VALUES (?, 7, " + lastEditionId + ", " + quality + ")", film);
        return film;
    }

    private void current(long user, Long film, String quality) {
        jdbc.update("INSERT INTO user_film_choice (user_id, film_id, quality) VALUES (?, ?, ?)", user, film, quality);
    }

    private List<String> rows(long user) {
        return jdbc.queryForList("SELECT film_id || ':' || coalesce(last_edition_id, 0) || ':' "
            + "|| coalesce(quality, '-') FROM user_film_choice WHERE user_id = ? ORDER BY film_id", String.class,
            user);
    }

    @Test
    void onlyFilmsWithNoChoiceYetAreTakenFromTheOldColumns() throws Exception {
        Long viewer = jdbc.queryForObject("INSERT INTO app_user (name, name_key, role) "
            + "VALUES ('A viewer', 'a viewer', 'VIEWER') RETURNING id", Long.class);
        Long chosenInTheRollback = film("8", "'720p'");
        current(viewer, chosenInTheRollback, "480p");
        Long alreadyChosen = film("8", "'original'");
        current(1, alreadyChosen, "360p");
        film("NULL", "NULL");

        jdbc.execute(runbookStatement());

        assertThat(rows(1)).containsExactly(chosenInTheRollback + ":8:720p", alreadyChosen + ":0:360p");
        assertThat(rows(viewer)).containsExactly(chosenInTheRollback + ":0:480p");
    }
}
