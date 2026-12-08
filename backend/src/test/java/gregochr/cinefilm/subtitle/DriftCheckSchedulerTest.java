package gregochr.cinefilm.subtitle;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;

import org.junit.jupiter.api.Test;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;

class DriftCheckSchedulerTest {

    @Test
    void theNightlyRunAsksTheJobToStart() {
        DriftCheckJob job = mock(DriftCheckJob.class);

        new DriftCheckScheduler(job).daily();

        verify(job).start();
    }

    @Test
    void itRunsAtHalfPastSevenInTheApplicationTimeZoneAndIsOffWithTheScanSchedule() throws NoSuchMethodException {
        Scheduled scheduled = DriftCheckScheduler.class.getMethod("daily").getAnnotation(Scheduled.class);
        ConditionalOnProperty condition = DriftCheckScheduler.class.getAnnotation(ConditionalOnProperty.class);

        assertThat(scheduled.cron()).isEqualTo("0 30 7 * * *");
        assertThat(scheduled.zone()).isEqualTo("${cinefilm.time-zone}");
        assertThat(condition.name()).containsExactly("cinefilm.scan.schedule");
        assertThat(condition.havingValue()).isEqualTo("true");
        assertThat(condition.matchIfMissing()).isTrue();
    }
}
