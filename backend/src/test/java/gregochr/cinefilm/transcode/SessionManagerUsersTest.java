package gregochr.cinefilm.transcode;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import gregochr.cinefilm.auth.AppUser;
import gregochr.cinefilm.config.NotFoundException;
import gregochr.cinefilm.config.ServiceUnavailableException;
import gregochr.cinefilm.transcode.SessionDtos.SessionRow;
import gregochr.cinefilm.transcode.SessionFakes.FakeFiles;
import gregochr.cinefilm.transcode.SessionFakes.FakeScheduler;
import gregochr.cinefilm.transcode.SessionFakes.FakeStamps;
import gregochr.cinefilm.transcode.SessionFakes.FakeTranscoder;
import gregochr.cinefilm.transcode.SessionFakes.MutableClock;
import gregochr.cinefilm.transcode.SessionFakes.ScriptedWaiter;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.UUID;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import org.springframework.security.authentication.AuthenticationCredentialsNotFoundException;

/**
 * Whose session is whose: the owner and two viewers against the same fakes as {@link SessionManagerTest}. A session
 * is idle after 2 minutes and expires (quiet, remembered) after 10.
 */
class SessionManagerUsersTest {

    private static final long OWNER = AppUser.OWNER_ID;
    private static final long FRIEND = 2;
    private static final long OTHER = 3;
    private static final String BUSY = "The server is busy with other viewings";
    private static final Path HLS = Path.of("/cache/hls");
    private static final CutList CUTS = CutList.fromKeyframes(
        IntStream.range(0, 100).mapToObj(i -> i * 4000L).toList(), 400_000);
    private static final List<Rung> RUNGS = Ladder.rungs(1080, 24_000_000, true, EncoderMode.VAAPI).subList(0, 2);
    private static final Duration IDLE = Duration.ofMinutes(2);
    private static final Duration EXPIRY = Duration.ofMinutes(10);
    private static final Duration SECOND = Duration.ofSeconds(1);

    private final FakeTranscoder transcoder = new FakeTranscoder();
    private final FakeFiles files = new FakeFiles();
    private final FakeScheduler scheduler = new FakeScheduler();
    private final MutableClock clock = new MutableClock();
    private int counter;
    private final SessionManager manager = new SessionManager(transcoder, files, new ScriptedWaiter(), scheduler,
        clock, new SessionSettings(IDLE, EXPIRY, 1000, 2, "/dev/dri/renderD129"), new FakeStamps(), HLS,
        () -> new UUID(0, ++counter));

    /** Creates a session and moves the clock on a second, so "least recently used" is never a tie. */
    private String create(long user, long edition) {
        return create(user, edition, 0);
    }

    private String create(long user, long edition, long signInVersion) {
        String id = manager.create(new SessionSpec(edition, "Heat",
            List.of(new SessionSpec.PartSource(Path.of("/library/Heat.m4v"), 0, 25.0)), CUTS, 1920, 1080, RUNGS,
            RUNGS.get(0), null, 0, true, null, user, signInVersion)).id();
        clock.advance(SECOND);
        return id;
    }

    private List<String> live() {
        return manager.sessions().stream().map(SessionRow::id).toList();
    }

    /** Lets every live session go quiet: expired, remembered and rebuildable. */
    private void quiet() {
        manager.start();
        clock.advance(EXPIRY);
        scheduler.task.run();
    }

    private void write(String id, int upTo) {
        for (int n = 0; n <= upTo; n++) {
            files.add(HLS.resolve(id).resolve("original").resolve("seg-" + n + ".ts"));
        }
    }

    private void assertNoSuch(String id, long user) {
        assertThatThrownBy(() -> manager.view(id, user)).isInstanceOf(NotFoundException.class)
            .hasMessage("No such session");
        assertThatThrownBy(() -> manager.segment(id, user, "original", 0)).isInstanceOf(NotFoundException.class)
            .hasMessage("No such session");
    }

    @Test
    void aSessionOfTheSameEditionReplacesOnlyTheSameUsers() {
        String owners = create(OWNER, 7);
        String friends = create(FRIEND, 7);

        assertThat(live()).containsExactly(owners, friends);

        String ownersNext = create(OWNER, 7);

        assertThat(live()).containsExactly(friends, ownersNext);
    }

    @Test
    void aViewerHasOneLiveSessionWhateverTheEditionAndTheOwnerMayHaveSeveral() {
        String first = create(OWNER, 7);
        String second = create(OWNER, 8);
        create(FRIEND, 9);

        String friends = create(FRIEND, 10);

        assertThat(live()).containsExactly(first, second, friends);
    }

    @Test
    void aViewerIsRefusedWhenOnlyTheOwnersSessionsCouldGoAndNothingChanges() {
        String quietFriends = create(FRIEND, 7);
        quiet();
        List<String> owners = List.of(create(OWNER, 1), create(OWNER, 2), create(OWNER, 3));

        assertThatThrownBy(() -> create(FRIEND, 7)).isInstanceOf(ServiceUnavailableException.class)
            .hasMessage(BUSY);

        assertThat(live()).isEqualTo(owners);
        assertThat(transcoder.encoders.subList(1, 4)).allMatch(encoder -> encoder.alive);
        assertThat(manager.userOf(quietFriends)).hasValue(FRIEND); // still remembered: it was not forgotten
    }

    @Test
    void aViewerAtTheCapPushesOutAnotherViewerNeverTheOwnersOlderSession() {
        String first = create(OWNER, 1);
        String second = create(OWNER, 2);
        create(OTHER, 3);

        String friends = create(FRIEND, 4);

        assertThat(live()).containsExactly(first, second, friends);
    }

    @Test
    void aViewerAtTheCapMayReplaceItsOwn() {
        String first = create(OWNER, 1);
        String second = create(OWNER, 2);
        create(FRIEND, 3);

        String next = create(FRIEND, 4);

        assertThat(live()).containsExactly(first, second, next);
    }

    @Test
    void theOwnerAtTheCapStillPushesOutTheLeastRecentlyUsedViewerOrNot() {
        create(FRIEND, 1);
        String second = create(OWNER, 2);
        String third = create(OWNER, 3);

        String fourth = create(OWNER, 4);

        assertThat(live()).containsExactly(second, third, fourth);
    }

    @Test
    void anotherUsersSessionIsNotFoundAndTheirAskingDoesNotKeepItAlive() {
        String owners = create(OWNER, 7);
        String friends = create(FRIEND, 7);
        write(owners, 3);
        manager.start();
        clock.advance(EXPIRY.minus(SECOND).minus(SECOND));

        assertNoSuch(owners, FRIEND);
        assertNoSuch(friends, OWNER);
        assertThatThrownBy(() -> manager.segment(owners, FRIEND, "original", 90))
            .isInstanceOf(NotFoundException.class);
        assertThat(transcoder.plans).hasSize(2); // no encoder was restarted at segment 90

        clock.advance(Duration.ofSeconds(10));
        scheduler.task.run();
        assertThat(live()).isEmpty();
    }

    @Test
    void anotherUserCannotRebuildAQuietSessionAndItsOwnerStillCan() {
        String owners = create(OWNER, 7);
        quiet();

        assertNoSuch(owners, FRIEND);
        assertThat(live()).isEmpty();

        assertThat(manager.view(owners, OWNER).id()).isEqualTo(owners);
    }

    @Test
    void endingIsOnlyForTheSessionsOwnUserAndAdminsStopReachesAnyone() {
        String owners = create(OWNER, 7);
        String friends = create(FRIEND, 8);

        manager.end(owners, FRIEND);
        manager.end(friends, OWNER);
        assertThat(live()).containsExactly(owners, friends);

        manager.end(friends, FRIEND);
        assertThat(live()).containsExactly(owners);

        String again = create(FRIEND, 8);
        manager.end(again);
        manager.end(owners, OWNER);
        assertThat(live()).isEmpty();
    }

    @Test
    void anotherUserCannotForgetAQuietSession() {
        String owners = create(OWNER, 7);
        quiet();

        manager.end(owners, FRIEND);
        assertThat(manager.userOf(owners)).hasValue(OWNER);

        manager.end(owners, OWNER);
        assertThat(manager.userOf(owners)).isEmpty();
    }

    @Test
    void aViewersRebuiltSessionReplacesTheirLiveOne() {
        String paused = create(FRIEND, 7);
        quiet();
        String owners = create(OWNER, 7);
        create(FRIEND, 8);

        manager.view(paused, FRIEND);

        assertThat(live()).containsExactly(owners, paused);
    }

    @Test
    void theOwnersRebuiltSessionLeavesTheirOtherSessionsAlone() {
        String paused = create(OWNER, 7);
        quiet();
        String playing = create(OWNER, 8);

        manager.view(paused, OWNER);

        assertThat(live()).containsExactly(playing, paused);
    }

    @Test
    void aViewersSessionIsNotRebuiltWhenOnlyTheOwnersCouldGoAndCanBeLater() {
        String paused = create(FRIEND, 7);
        quiet();
        String first = create(OWNER, 1);
        create(OWNER, 2);
        create(OWNER, 3);

        assertThatThrownBy(() -> manager.view(paused, FRIEND)).isInstanceOf(ServiceUnavailableException.class)
            .hasMessage(BUSY);
        assertThat(live()).hasSize(3).doesNotContain(paused);

        manager.end(first);
        assertThat(manager.view(paused, FRIEND).id()).isEqualTo(paused);
    }

    @Test
    void aViewersRebuildPushesOutAnotherViewerNeverTheOwnersOlderSession() {
        String paused = create(FRIEND, 7);
        quiet();
        String first = create(OWNER, 1);
        String second = create(OWNER, 2);
        create(OTHER, 3);

        manager.view(paused, FRIEND);

        assertThat(live()).containsExactly(first, second, paused);
    }

    @Test
    void anotherUsersNewSessionOfTheEditionForgetsNobodysQuietOne() {
        String owners = create(OWNER, 7);
        quiet();

        create(FRIEND, 7);

        assertThat(manager.view(owners, OWNER).id()).isEqualTo(owners);
    }

    @Test
    void aViewersQuietSessionIsForgottenBeforeTheOwnersWhenTooManyAreRemembered() {
        String owners = create(OWNER, 1);
        quiet();
        String friends = create(FRIEND, 2);
        quiet();
        for (int edition = 3; edition < 3 + SessionManager.MAX_REMEMBERED - 1; edition++) {
            create(OWNER, edition);
            quiet();
        }

        assertThat(manager.userOf(friends)).isEmpty();
        assertThat(manager.userOf(owners)).hasValue(OWNER);
    }

    @Test
    void theEldestViewersQuietSessionGoesWhenAllRememberedAreViewers() {
        String eldest = create(FRIEND, 1);
        quiet();
        String next = create(OTHER, 2);
        quiet();
        for (int edition = 3; edition < 3 + SessionManager.MAX_REMEMBERED - 1; edition++) {
            create(FRIEND, edition);
            quiet();
        }

        assertThat(manager.userOf(eldest)).isEmpty();
        assertThat(manager.userOf(next)).hasValue(OTHER);
    }

    @Test
    void ownersRecordsTooOldToRebuildDoNotCrowdOutAViewersPausedFilm() {
        for (int edition = 1; edition <= SessionManager.MAX_REMEMBERED; edition++) {
            create(OWNER, edition);
            quiet();
        }
        clock.advance(Duration.ofDays(30));
        String paused = create(FRIEND, 20);
        quiet();

        assertThat(manager.view(paused, FRIEND).id()).isEqualTo(paused);
    }

    @Test
    void overTheDiskCapOneSweepTakesTheViewersIdleSessionAndThenTheOwnersStillOverIt() {
        String owners = create(OWNER, 1);
        String friends = create(FRIEND, 2);
        files.sizes.put(HLS, 1600L);
        files.sizes.put(HLS.resolve(owners), 1100L);
        files.sizes.put(HLS.resolve(friends), 500L);
        manager.start();
        clock.advance(IDLE);

        scheduler.task.run();

        assertThat(live()).isEmpty();
    }

    @Test
    void overTheDiskCapAViewersIdleSessionGoesFirstThoughTheOwnersIsOlder() {
        String owners = create(OWNER, 1);
        String friends = create(FRIEND, 2);
        files.sizes.put(HLS, 1500L);
        files.sizes.put(HLS.resolve(owners), 700L);
        files.sizes.put(HLS.resolve(friends), 800L);
        manager.start();
        clock.advance(IDLE);

        scheduler.task.run();

        assertThat(live()).containsExactly(owners);
    }

    @Test
    void whatAViewerIsStillWritingDoesNotPushOutTheOwnersIdleSession() {
        String owners = create(OWNER, 1);
        manager.start();
        clock.advance(IDLE);
        String friends = create(FRIEND, 2);
        files.sizes.put(HLS, 1600L);
        files.sizes.put(HLS.resolve(owners), 600L);
        files.sizes.put(HLS.resolve(friends), 1000L);

        scheduler.task.run();

        assertThat(live()).containsExactly(owners, friends);
    }

    @Test
    void theOwnersIdleSessionStillGoesWhenTheOwnersOwnFilesPassTheCap() {
        String owners = create(OWNER, 1);
        manager.start();
        clock.advance(IDLE);
        String friends = create(FRIEND, 2);
        files.sizes.put(HLS, 1601L);
        files.sizes.put(HLS.resolve(owners), 1001L);
        files.sizes.put(HLS.resolve(friends), 600L);

        scheduler.task.run();

        assertThat(live()).containsExactly(friends);
    }

    @Test
    void endingAUserEndsTheirLiveAndRememberedSessionsAndNobodyElses() {
        String quietFriends = create(FRIEND, 7);
        String quietOthers = create(OTHER, 7);
        quiet();
        String owners = create(OWNER, 7);
        String friends = create(FRIEND, 8);

        manager.endUser(FRIEND, 1);

        assertThat(live()).containsExactly(owners);
        assertNoSuch(friends, FRIEND);
        assertNoSuch(quietFriends, FRIEND);
        assertThat(manager.userOf(quietFriends)).isEmpty();
        assertThat(manager.userOf(quietOthers)).hasValue(OTHER);
    }

    @Test
    void endingAUserLeavesTheSessionsOfASignInTheChangeDidNotRevoke() {
        String older = create(FRIEND, 7, 1);
        quiet();
        String rememberedSince = create(FRIEND, 8, 2);
        quiet();
        String newer = create(FRIEND, 9, 2);

        manager.endUser(FRIEND, 2);

        assertThat(live()).containsExactly(newer);
        assertThat(manager.userOf(older)).isEmpty();
        assertThat(manager.userOf(rememberedSince)).hasValue(FRIEND);
    }

    @Test
    void aRevokedSignInsLateSessionIsRefusedAndTakesNothingFromTheNewerOne() {
        String newer = create(FRIEND, 7, 2);

        assertThatThrownBy(() -> create(FRIEND, 7, 1)).isInstanceOf(AuthenticationCredentialsNotFoundException.class)
            .hasMessage("The sign-in has ended");

        assertThat(live()).containsExactly(newer);
        quiet();
        assertThatThrownBy(() -> create(FRIEND, 8, 1))
            .isInstanceOf(AuthenticationCredentialsNotFoundException.class);
        assertThat(manager.userOf(newer)).hasValue(FRIEND);
        String owners = create(OWNER, 7, 0);
        String others = create(OTHER, 7, 1);
        assertThat(live()).containsExactlyInAnyOrder(owners, others);
    }

    @Test
    void aRememberedSessionOfAnOlderSignInIsNotRebuiltOverANewerOne() {
        String older = create(FRIEND, 7, 1);
        quiet();
        String newer = create(FRIEND, 8, 2);

        assertNoSuch(older, FRIEND);

        assertThat(live()).containsExactly(newer);
    }
}
