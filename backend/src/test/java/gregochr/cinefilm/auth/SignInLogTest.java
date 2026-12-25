package gregochr.cinefilm.auth;

import static gregochr.cinefilm.TestData.NOW;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import gregochr.cinefilm.TestData;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.transaction.support.TransactionOperations;

/** What the log writes and trims, over a mocked table. */
@ExtendWith(MockitoExtension.class)
class SignInLogTest {

    @Mock
    private SignInEventRepository events;

    private SignInLog log;

    @BeforeEach
    void create() {
        log = new SignInLog(events, TransactionOperations.withoutTransaction(), TestData.CLOCK);
    }

    private SignInEvent saved() {
        ArgumentCaptor<SignInEvent> event = ArgumentCaptor.forClass(SignInEvent.class);
        verify(events).save(event.capture());
        return event.getValue();
    }

    @Test
    void anEventIsStampedWithTheClock() {
        when(events.countByUserIdIsNull()).thenReturn(1000L);

        log.record(SignInOutcome.REFUSED, null, "203.0.113.9", "A browser");

        SignInEvent event = saved();
        assertThat(event.getHappenedAt()).isEqualTo(NOW);
        assertThat(event.getOutcome()).isEqualTo(SignInOutcome.REFUSED);
        assertThat(event.getUserId()).isNull();
        assertThat(event.getClientAddress()).isEqualTo("203.0.113.9");
        assertThat(event.getUserAgent()).isEqualTo("A browser");
    }

    @Test
    void overTheCapTheOldestOfTheTriesThatAreNoViewersGo() {
        when(events.countByUserIdIsNull()).thenReturn(1002L);
        when(events.oldestUnknownIds(PageRequest.of(0, 2))).thenReturn(List.of(4L, 5L));

        log.record(SignInOutcome.LOCKED_OUT, null, null, null);

        verify(events).deleteAllByIdInBatch(List.of(4L, 5L));
    }

    @Test
    void aViewersTrimTouchesOnlyTheirRowsOfThatOutcome() {
        when(events.countByUserIdAndOutcome(7, SignInOutcome.REFUSED)).thenReturn(201L);
        when(events.oldestIds(7, SignInOutcome.REFUSED, PageRequest.of(0, 1))).thenReturn(List.of(9L));

        log.record(SignInOutcome.REFUSED, 7L, null, null);

        verify(events).deleteAllByIdInBatch(List.of(9L));
    }

    @Test
    void aLogThatCannotBeWrittenThrowsNothing() {
        when(events.countByUserIdIsNull()).thenThrow(new DataAccessResourceFailureException("away"));

        assertThatCode(() -> log.record(SignInOutcome.REFUSED, null, null, null)).doesNotThrowAnyException();
    }

    @Test
    void aPageIsNewestFirstAndReachesBackNinetyDays() {
        PageRequest request = PageRequest.of(1, 5,
            Sort.by(Sort.Direction.DESC, "happenedAt").and(Sort.by(Sort.Direction.DESC, "id")));
        PageImpl<SignInEvent> unknown = new PageImpl<>(List.of());
        PageImpl<SignInEvent> viewers = new PageImpl<>(List.of());
        when(events.findByUserIdIsNullAndHappenedAtGreaterThanEqual(NOW.minus(Duration.ofDays(90)), request))
            .thenReturn(unknown);
        when(events.findByUserIdAndHappenedAtGreaterThanEqual(7, NOW.minus(Duration.ofDays(90)), request))
            .thenReturn(viewers);

        assertThat(log.page(null, 1, 5)).isSameAs(unknown);
        assertThat(log.page(7L, 1, 5)).isSameAs(viewers);
    }

    @Test
    void theRecentCountReachesBackADay() {
        when(events.countByOutcomeAndHappenedAtGreaterThanEqual(SignInOutcome.REFUSED, NOW.minus(Duration.ofDays(1))))
            .thenReturn(12L);

        assertThat(log.recent(SignInOutcome.REFUSED)).isEqualTo(12);
    }

    @Test
    void pruningRemovesWhatIsOlderThanNinetyDays() {
        log.prune();

        verify(events).deleteBefore(NOW.minus(Duration.ofDays(90)));
    }
}
