package gregochr.cinefilm.auth;

import static gregochr.cinefilm.TestData.NOW;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import gregochr.cinefilm.TestData;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.transaction.support.TransactionOperations;

/** What the log writes and trims, over a mocked table. */
@ExtendWith({MockitoExtension.class, OutputCaptureExtension.class})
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

        log.write(event(SignInOutcome.REFUSED, null, "203.0.113.9", "A browser"));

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

        log.write(event(SignInOutcome.LOCKED_OUT, null, null, null));

        verify(events).deleteAllByIdInBatch(List.of(4L, 5L));
    }

    @Test
    void aViewersTrimTouchesOnlyTheirRowsOfThatOutcome() {
        when(events.countByUserIdAndOutcome(7, SignInOutcome.REFUSED)).thenReturn(201L);
        when(events.oldestIds(7, SignInOutcome.REFUSED, PageRequest.of(0, 1))).thenReturn(List.of(9L));

        log.write(event(SignInOutcome.REFUSED, 7L, null, null));

        verify(events).deleteAllByIdInBatch(List.of(9L));
    }

    @Test
    void aLogThatCannotBeWrittenThrowsNothing() {
        when(events.countByUserIdIsNull()).thenThrow(new DataAccessResourceFailureException("away"));

        assertThatCode(() -> log.write(event(SignInOutcome.REFUSED, null, null, null))).doesNotThrowAnyException();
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
    void theTodosCountReachesFromADayAgoToNow() {
        when(events.countByOutcomeAndUserIdIsNotNullAndHappenedAtBetween(SignInOutcome.REFUSED,
            NOW.minus(Duration.ofDays(1)), NOW)).thenReturn(12L);

        assertThat(log.refusedViewerTries()).isEqualTo(12);
    }

    @Test
    void clearingRemovesTheTriesThatAreNoViewersThroughTheInstantGiven() {
        log.clearUnknown(TestData.NOW);

        verify(events).deleteUnknownThrough(TestData.NOW);
    }

    @Test
    void pruningRemovesWhatIsOlderThanNinetyDays() {
        log.prune();

        verify(events).deleteBefore(NOW.minus(Duration.ofDays(90)));
    }

    private static SignInEvent event(SignInOutcome outcome, Long user, String address, String agent) {
        return new SignInEvent(user, NOW, outcome, address, agent);
    }

    // The writer is held in its first save until the latch opens; what it saves is listed in order.
    private List<SignInEvent> heldWriter(CountDownLatch saving, CountDownLatch open) {
        List<SignInEvent> saved = new CopyOnWriteArrayList<>();
        ArgumentCaptor<SignInEvent> event = ArgumentCaptor.forClass(SignInEvent.class);
        when(events.save(event.capture())).thenAnswer(call -> {
            saving.countDown();
            assertThat(open.await(20, TimeUnit.SECONDS)).isTrue();
            saved.add(event.getValue());
            return event.getValue();
        });
        return saved;
    }

    private static List<String> agents(List<SignInEvent> saved) {
        return saved.stream().map(SignInEvent::getUserAgent).toList();
    }

    @Test
    void anEventKeepsTheTimeItWasHandedOverNotTheTimeItWasWritten() throws Exception {
        MovingClock clock = new MovingClock(NOW);
        SignInLog moving = new SignInLog(events, TransactionOperations.withoutTransaction(), clock);
        CountDownLatch saving = new CountDownLatch(1);
        CountDownLatch open = new CountDownLatch(1);
        List<SignInEvent> saved = heldWriter(saving, open);

        moving.record(SignInOutcome.REFUSED, null, null, "first");
        assertThat(saving.await(10, TimeUnit.SECONDS)).isTrue();
        moving.record(SignInOutcome.REFUSED, null, null, "a".repeat(400));
        clock.advance(Duration.ofHours(1));
        open.countDown();
        moving.awaitWrites();

        assertThat(saved).extracting(SignInEvent::getHappenedAt).containsExactly(NOW, NOW);
        assertThat(agents(saved)).containsExactly("first", "a".repeat(300));
        moving.close();
    }

    @Test
    void aFullQueueDropsTheNewestWithOneWarningAMinuteThatSaysNothingOfTheClients(CapturedOutput output)
        throws Exception {
        MovingClock clock = new MovingClock(NOW);
        SignInLog moving = new SignInLog(events, TransactionOperations.withoutTransaction(), clock);
        CountDownLatch saving = new CountDownLatch(1);
        CountDownLatch open = new CountDownLatch(1);
        List<SignInEvent> saved = heldWriter(saving, open);
        moving.record(SignInOutcome.REFUSED, null, "203.0.113.99", "0");
        assertThat(saving.await(10, TimeUnit.SECONDS)).isTrue();
        for (int i = 1; i <= SignInLog.QUEUE; i++) {
            moving.record(SignInOutcome.REFUSED, null, "203.0.113.99", Integer.toString(i));
        }

        moving.record(SignInOutcome.REFUSED, null, "203.0.113.99", "dropped");
        moving.record(SignInOutcome.REFUSED, null, "203.0.113.99", "dropped");
        clock.advance(Duration.ofSeconds(59));
        moving.record(SignInOutcome.REFUSED, null, "203.0.113.99", "dropped");
        assertThat(output.getAll().split("Sign-ins are not being logged", -1)).hasSize(2);
        clock.advance(Duration.ofSeconds(1));
        moving.record(SignInOutcome.REFUSED, null, "203.0.113.99", "dropped");
        assertThat(output.getAll().split("Sign-ins are not being logged", -1)).hasSize(3);
        // A clock set back is not a reason to stay quiet.
        clock.advance(Duration.ofHours(-1));
        moving.record(SignInOutcome.REFUSED, null, "203.0.113.99", "dropped");
        assertThat(output.getAll().split("Sign-ins are not being logged", -1)).hasSize(4);
        assertThat(output.getAll()).doesNotContain("203.0.113.99", "dropped");

        open.countDown();
        // Closing drains: the queue may still be full, with no room for the marker awaitWrites hands over.
        moving.close();
        assertThat(agents(saved)).hasSize(SignInLog.QUEUE + 1).startsWith("0", "1").endsWith("100");
    }

    @Test
    void closingWritesWhatIsWaitingAndLaterEventsAreDroppedQuietly() {
        ArgumentCaptor<SignInEvent> event = ArgumentCaptor.forClass(SignInEvent.class);
        List<String> written = new CopyOnWriteArrayList<>();
        when(events.save(event.capture())).thenAnswer(call -> {
            written.add(event.getValue().getUserAgent());
            return event.getValue();
        });
        log.record(SignInOutcome.REFUSED, null, null, "a");
        log.record(SignInOutcome.REFUSED, null, null, "b");

        log.close();

        assertThat(written).containsExactly("a", "b");
        assertThatCode(() -> log.record(SignInOutcome.REFUSED, null, null, "late")).doesNotThrowAnyException();
        assertThat(written).containsExactly("a", "b");
    }

    @Test
    void closingGivesUpOnAStuckWriterAfterItsWaitAndSaysHowManyAreLost(CapturedOutput output) throws Exception {
        SignInLog impatient = new SignInLog(events, TransactionOperations.withoutTransaction(), TestData.CLOCK,
            Duration.ofMillis(50));
        CountDownLatch saving = new CountDownLatch(1);
        heldWriter(saving, new CountDownLatch(1));
        impatient.record(SignInOutcome.REFUSED, null, null, "stuck");
        assertThat(saving.await(10, TimeUnit.SECONDS)).isTrue();
        impatient.record(SignInOutcome.REFUSED, null, null, "waiting");

        impatient.close();

        assertThat(output.getAll()).contains("1 sign-ins waiting to be logged were not written");
    }

    @Test
    void anInterruptedCloseStopsTheWriterAndKeepsTheInterrupt() throws Exception {
        CountDownLatch saving = new CountDownLatch(1);
        heldWriter(saving, new CountDownLatch(1));
        log.record(SignInOutcome.REFUSED, null, null, "stuck");
        assertThat(saving.await(10, TimeUnit.SECONDS)).isTrue();

        Thread.currentThread().interrupt();
        log.close();

        assertThat(Thread.interrupted()).isTrue();
    }
}
