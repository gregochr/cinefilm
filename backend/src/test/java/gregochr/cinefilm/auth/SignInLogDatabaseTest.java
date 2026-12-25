package gregochr.cinefilm.auth;

import static gregochr.cinefilm.TestData.NOW;
import static org.assertj.core.api.Assertions.assertThat;

import gregochr.cinefilm.ApiTestBase;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/** The log's caps and ages against the real table. */
class SignInLogDatabaseTest extends ApiTestBase {

    @Autowired
    private SignInLog log;

    @Autowired
    private SignInEventRepository events;

    @BeforeEach
    void empty() {
        events.deleteAll();
        events.flush();
    }

    private void fill(Long user, SignInOutcome outcome, int count, Instant at) {
        List<SignInEvent> rows = new ArrayList<>();
        for (int i = 0; i < count; i++) {
            rows.add(new SignInEvent(user, at, outcome, "192.0.2.1", null));
        }
        events.saveAllAndFlush(rows);
    }

    private int count(String where) {
        return jdbc.queryForObject("SELECT count(*) FROM sign_in_event WHERE " + where, Integer.class);
    }

    @Test
    void aFloodOfRefusalsNeverPushesOutASignInOrAnotherHistory() {
        long viewer = createViewer();
        Instant older = NOW.minus(Duration.ofDays(2));
        fill(viewer, SignInOutcome.SIGNED_IN, 3, older);
        fill(viewer, SignInOutcome.REFUSED, 200, older);
        fill(null, SignInOutcome.REFUSED, 1000, older);

        log.record(SignInOutcome.REFUSED, null, "192.0.2.2", null);
        log.record(SignInOutcome.REFUSED, viewer, "192.0.2.3", null);
        events.flush();

        assertThat(count("user_id IS NULL")).isEqualTo(1000);
        assertThat(count("user_id IS NULL AND client_address = '192.0.2.2'")).isEqualTo(1);
        assertThat(count("outcome = 'REFUSED' AND user_id = " + viewer)).isEqualTo(200);
        assertThat(count("client_address = '192.0.2.3'")).isEqualTo(1);
        assertThat(count("outcome = 'SIGNED_IN'")).isEqualTo(3);
    }

    @Test
    void theRowThatReachesTheCapDropsNothing() {
        fill(null, SignInOutcome.REFUSED, 999, NOW.minus(Duration.ofDays(1)));

        log.record(SignInOutcome.REFUSED, null, "192.0.2.2", null);
        events.flush();

        assertThat(count("user_id IS NULL")).isEqualTo(1000);
    }

    @Test
    void eventsOlderThanNinetyDaysAreNeitherListedNorKept() {
        Instant edge = NOW.minus(Duration.ofDays(90));
        fill(null, SignInOutcome.REFUSED, 1, edge);
        fill(null, SignInOutcome.REFUSED, 1, edge.minusMillis(1));

        assertThat(log.page(null, 0, 20).getTotalElements()).isEqualTo(1);
        log.prune();

        assertThat(events.findAll()).extracting(SignInEvent::getHappenedAt).containsExactly(edge);
    }
}
