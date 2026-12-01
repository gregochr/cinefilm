package gregochr.cinefilm.journey;

import static gregochr.cinefilm.journey.PointState.BAD;
import static gregochr.cinefilm.journey.PointState.GOOD;
import static gregochr.cinefilm.journey.PointState.UNKNOWN;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;

import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * Every position is made up: a line due north at 20.0 W from 0.5 N, measured in metres from its start. On a meridian
 * the distance between two points is exactly their difference in metres, so each boundary is hit exactly.
 */
class LinkStretchesTest {

    private static final double METRES_PER_DEGREE = 6_371_000 * Math.PI / 180;

    private static final double SPEED = 50.0;

    private static final double EARTH_RADIUS_M = 6_371_000;

    private static final double TOLERANCE = 1e-9;

    private static TrackPoint pt(double northM, long t, PointState state, Double speed) {
        return new TrackPoint(0.5 + northM / METRES_PER_DEGREE, -20.0, 0.0, speed, t, state);
    }

    private static TrackPoint pt(double northM, long t, PointState state) {
        return pt(northM, t, state, SPEED);
    }

    /** Points every 500 m from {@code startM}, {@code step} seconds apart, in the given states. */
    private static List<TrackPoint> line(double startM, long step, PointState... states) {
        List<TrackPoint> points = new ArrayList<>();
        for (int i = 0; i < states.length; i++) {
            points.add(pt(startM + i * 500.0, i * step, states[i]));
        }
        return points;
    }

    private static List<TrackPoint> line(PointState... states) {
        return line(0, 10, states);
    }

    @SafeVarargs
    private static List<LinkMap.Track> build(List<TrackPoint>... tracks) {
        return LinkStretches.build(List.of(tracks));
    }

    private static void assertStretch(LinkMap.Stretch actual, long from, long to, double need) {
        assertThat(actual.from()).isEqualTo(from);
        assertThat(actual.to()).isEqualTo(to);
        assertThat(actual.need()).isCloseTo(need, within(TOLERANCE));
    }

    @Test
    void oneGoodPointInsideARunIsAllowedAndTwoEndTheRun() {
        List<LinkMap.Track> one = build(line(GOOD, BAD, GOOD, BAD, GOOD));
        List<LinkMap.Track> two = build(line(GOOD, BAD, GOOD, GOOD, BAD, GOOD));

        assertThat(one.get(0).stretches()).hasSize(1);
        assertStretch(one.get(0).stretches().get(0), 10, 30, 40 * 1.25 + 60);
        assertThat(two.get(0).stretches()).hasSize(2);
        assertStretch(two.get(0).stretches().get(0), 10, 10, 85);
        assertStretch(two.get(0).stretches().get(1), 40, 40, 85);
    }

    @Test
    void oneUnknownPointInsideARunIsAllowedAndAnUnknownThenAGoodPointEndIt() {
        List<LinkMap.Track> one = build(line(GOOD, BAD, UNKNOWN, BAD, GOOD));
        List<LinkMap.Track> two = build(line(GOOD, BAD, UNKNOWN, GOOD, BAD, GOOD));

        assertThat(one.get(0).stretches()).hasSize(1);
        assertThat(two.get(0).stretches()).hasSize(2);
    }

    @Test
    void aGapTooLongForASegmentEndsARunAndCountsAsLeavingTheExtent() {
        List<TrackPoint> track = List.of(pt(0, 0, GOOD), pt(500, 10, BAD), pt(1000, 80, BAD), pt(1500, 90, GOOD));

        List<LinkMap.Stretch> stretches = build(track).get(0).stretches();

        assertThat(stretches).hasSize(2);
        assertStretch(stretches.get(0), 10, 10, 60);
        assertStretch(stretches.get(1), 80, 80, 60);
    }

    @Test
    void aStandstillLongerThanASegmentMayJoinSplitsTheTrackOnTheExtentIntoTwoStretches() {
        List<TrackPoint> track = List.of(pt(0, 0, GOOD), pt(500, 10, BAD), pt(500, 100, BAD), pt(1000, 110, GOOD));

        List<LinkMap.Stretch> stretches = build(track).get(0).stretches();

        assertThat(stretches).hasSize(2);
        // The two runs are single points 0 m apart: the 300 m added for the second run, at 50 m/s.
        assertStretch(stretches.get(0), 10, 10, 300.0 / 50 * 1.25 + 60);
        assertStretch(stretches.get(1), 100, 100, 300.0 / 50 * 1.25 + 60);
    }

    @Test
    void aTrackWithNoBadPointCarriesNoStretchAndTheMapKeepsItsPointsAndNullCourse() {
        TrackPoint first = new TrackPoint(0.5, -20.0, null, null, 0, GOOD);
        TrackPoint second = new TrackPoint(0.501, -20.0, 12.5, 30.0, 40, UNKNOWN);

        LinkMap.Track track = LinkStretches.build(List.<List<TrackPoint>>of(List.of(first, second))).get(0);

        assertThat(track.stretches()).isEmpty();
        assertThat(track.points()).containsExactly(new LinkMap.Point(0.5, -20.0, null, 0),
            new LinkMap.Point(0.501, -20.0, 12.5, 40));
    }

    @Test
    void aTrackOfUnderTwoPointsIsDropped() {
        List<LinkMap.Track> map = build(List.of(pt(0, 0, BAD)), List.of(), line(GOOD, BAD, GOOD));

        assertThat(map).hasSize(1);
        assertThat(map.get(0).points()).hasSize(3);
    }

    @Test
    void noTracksIsAnEmptyMap() {
        assertThat(LinkStretches.build(List.of())).isEmpty();
    }

    @Test
    void runsExactly300MetresApartAreOneStretchAndJustOverAreTwo() {
        List<TrackPoint> a = line(GOOD, BAD, BAD, GOOD);
        List<TrackPoint> atTheLimit = List.of(pt(800, 0, GOOD, 25.0), pt(1300, 10, BAD, 25.0),
            pt(1800, 20, GOOD, 25.0));
        List<TrackPoint> justOver = List.of(pt(800, 0, GOOD, 25.0), pt(1300.01, 10, BAD, 25.0),
            pt(1800, 20, GOOD, 25.0));

        List<LinkMap.Track> merged = build(a, atTheLimit);
        List<LinkMap.Track> apart = build(a, justOver);

        // Merged: neither track went through the whole extent. Its length is the sum of the runs' own paths, a's
        // 500 m (the lone bad point has none), plus 300 m for the second run: 800 m at the slowest moving speed
        // inside it (25): 32 s, 100.
        assertThat(merged.get(0).stretches()).hasSize(1);
        assertStretch(merged.get(0).stretches().get(0), 10, 30, 100);
        assertThat(merged.get(1).stretches()).hasSize(1);
        assertStretch(merged.get(1).stretches().get(0), 0, 10, 100);
        // Apart: a took 30 s from its point before its run to its point after; each track carries the other run too.
        assertThat(apart.get(0).stretches()).hasSize(2);
        assertStretch(apart.get(0).stretches().get(0), 10, 20, 97.5);
        assertStretch(apart.get(0).stretches().get(1), 30, 30, 85);
        assertThat(apart.get(1).stretches()).hasSize(2);
        assertStretch(apart.get(1).stretches().get(0), 0, 0, 97.5);
        assertStretch(apart.get(1).stretches().get(1), 10, 10, 85);
    }

    @Test
    void aShortRunInTheMiddleOfALongOneIsMergedWithItWhicheverIsFirst() {
        List<TrackPoint> longRun = List.of(pt(-500, 0, GOOD), pt(0, 10, BAD), pt(1000, 20, BAD), pt(1500, 30, GOOD));
        List<TrackPoint> inTheMiddle = List.of(pt(200, 0, GOOD), pt(500, 10, BAD), pt(800, 20, GOOD));

        List<LinkMap.Track> map = build(longRun, inTheMiddle);

        assertStretch(map.get(0).stretches().get(0), 10, 20, 97.5);
        assertStretch(map.get(1).stretches().get(0), 0, 20, 97.5);
    }

    @Test
    void aTrackThatDoublesBackCarriesTheStretchAtBothPassages() {
        List<TrackPoint> doubledBack = List.of(pt(0, 0, GOOD), pt(500, 10, BAD), pt(1000, 20, GOOD),
            pt(1500, 30, GOOD), pt(1000, 40, GOOD), pt(500, 50, BAD), pt(0, 60, GOOD));

        List<LinkMap.Stretch> stretches = build(doubledBack).get(0).stretches();

        // The two passes are one passage of the track, all its links joined: its 60 s from first point to last, the
        // time away between them counted (an overstatement, the safe direction): 60 x 1.25 + 60.
        assertThat(stretches).hasSize(2);
        assertStretch(stretches.get(0), 10, 10, 135);
        assertStretch(stretches.get(1), 50, 50, 135);
    }

    @Test
    void aTrackThatPassesTheStretchLeavesAndComesBackWithinOneJoinedSectionCountsTheTimeAway() {
        List<TrackPoint> through = List.of(pt(0, 0, GOOD), pt(500, 10, BAD), pt(1000, 20, GOOD));
        List<TrackPoint> returns = List.of(pt(0, 0, GOOD), pt(500, 10, GOOD), pt(1000, 20, GOOD), pt(500, 30, GOOD),
            pt(0, 40, GOOD));

        List<LinkMap.Track> map = build(through, returns);

        // The return track's passes are one passage of 40 s, longer than the 20 s of the first track: 40 x 1.25 + 60
        // (110), not 85 for either pass alone.
        assertStretch(map.get(0).stretches().get(0), 10, 10, 110);
        assertThat(map.get(1).stretches()).hasSize(2);
        assertStretch(map.get(1).stretches().get(0), 10, 10, 110);
        assertStretch(map.get(1).stretches().get(1), 30, 30, 110);
    }

    @Test
    void aChainOfOverlapsMergesEvenWhenTheEndsAreFarApart() {
        List<TrackPoint> a = List.of(pt(-1000, 0, GOOD), pt(0, 10, BAD), pt(1000, 20, GOOD));
        List<TrackPoint> b = List.of(pt(-750, 0, GOOD), pt(250, 10, BAD), pt(1250, 20, GOOD));
        List<TrackPoint> c = List.of(pt(-500, 0, GOOD), pt(500, 10, BAD), pt(1500, 20, GOOD));
        List<TrackPoint> d = List.of(pt(-400, 0, GOOD), pt(0, 50, GOOD), pt(250, 100, GOOD), pt(500, 150, GOOD),
            pt(900, 200, GOOD));

        List<LinkMap.Track> map = build(a, b, c, d);

        // The slow good track D went through all of 0 m to 500 m, from its point before to its point after: 200 s.
        assertStretch(map.get(0).stretches().get(0), 10, 10, 310);
        assertStretch(map.get(1).stretches().get(0), 10, 10, 310);
        assertStretch(map.get(2).stretches().get(0), 10, 10, 310);
        assertStretch(map.get(3).stretches().get(0), 50, 150, 310);
    }

    @Test
    void aTrackThatStartsInsideTheExtentIsNotCounted() {
        List<TrackPoint> through = line(GOOD, BAD, BAD, BAD, GOOD);
        List<TrackPoint> slowStart = line(500, 50, BAD, BAD, BAD, GOOD);

        List<LinkMap.Track> map = build(through, slowStart);

        assertStretch(map.get(0).stretches().get(0), 10, 30, 110);
        assertStretch(map.get(1).stretches().get(0), 0, 100, 110);
    }

    @Test
    void aTrackThatEndsInsideTheExtentIsNotCounted() {
        List<TrackPoint> through = line(GOOD, BAD, BAD, BAD, GOOD);
        List<TrackPoint> slowEnd = List.of(pt(2000, 0, GOOD), pt(1500, 50, BAD), pt(1000, 100, BAD),
            pt(500, 150, BAD));

        List<LinkMap.Track> map = build(through, slowEnd);

        assertStretch(map.get(0).stretches().get(0), 10, 30, 110);
        assertStretch(map.get(1).stretches().get(0), 50, 150, 110);
    }

    @Test
    void aTrackThatLeavesTheLineHalfWayDidNotGoThroughTheWholeExtent() {
        List<TrackPoint> through = line(GOOD, BAD, BAD, BAD, GOOD);
        List<TrackPoint> leaves = List.of(pt(0, 0, GOOD), pt(500, 40, BAD), at(500, 400, 80, BAD));

        List<LinkMap.Track> map = build(through, leaves);

        // The other run is a spur 400 m east, past the 300 m the first track's path covers, so it did not go through
        // all of the extent. The sum of the runs' paths, 1,000 m of the line and the spur's 400 m, and 300 m for the
        // second run: 1,700 m at 50 m/s.
        assertNear(map.get(0).stretches().get(0), 10, 30, 1700.0 / 50 * 1.25 + 60);
    }

    @Test
    void theFallbackLengthIsTheWholeMergedExtentNotTheLongestRun() {
        // Two all-bad tracks, 0 m to 1,000 m and 1,000 m to 2,000 m, a point every 500 m at 50 m/s.
        List<TrackPoint> first = line(BAD, BAD, BAD);
        List<TrackPoint> second = line(1000, 10, BAD, BAD, BAD);

        List<LinkMap.Track> map = build(first, second);

        // The two runs' 1,000 m each and 300 m for the second run, not the 1,000 m of either run: 2,300 m at 50 m/s.
        assertStretch(map.get(0).stretches().get(0), 0, 20, 2300.0 / 50 * 1.25 + 60);
        assertStretch(map.get(1).stretches().get(0), 0, 20, 2300.0 / 50 * 1.25 + 60);
    }

    @Test
    void aChainOfOverlappingPartialTracksIsTheSumOfTheirPaths() {
        List<TrackPoint> a = List.of(pt(0, 0, BAD, 50.0), pt(500, 10, BAD, 50.0), pt(1000, 20, BAD, 50.0));
        List<TrackPoint> b = List.of(pt(800, 0, BAD, 50.0), pt(1300, 10, BAD, 25.0), pt(1800, 20, BAD, 50.0));
        List<TrackPoint> c = List.of(pt(1600, 0, BAD, 50.0), pt(2100, 10, BAD, 50.0), pt(2600, 20, BAD, 50.0));

        List<LinkMap.Track> map = build(a, b, c);

        // The sum of the three 1,000 m runs, the overlaps counted twice (the hull is 2,600 m), and 300 m for each of
        // the two runs after the first: 3,600 m at the slowest 25 m/s is 144 s: 144 x 1.25 + 60 on every track.
        assertStretch(map.get(0).stretches().get(0), 0, 20, 240);
        assertStretch(map.get(1).stretches().get(0), 0, 20, 240);
        assertStretch(map.get(2).stretches().get(0), 0, 20, 240);
    }

    @Test
    void aTrackThatOnlyTouchesTheExtentThroughALaterOneStillHasItsStretch() {
        List<TrackPoint> a = List.of(pt(0, 0, BAD, 50.0), pt(500, 10, BAD, 50.0), pt(1000, 20, BAD, 50.0));
        List<TrackPoint> b = List.of(pt(800, 0, BAD, 50.0), pt(1300, 10, BAD, 25.0), pt(1800, 20, BAD, 50.0));
        List<TrackPoint> c = List.of(pt(1600, 0, BAD, 50.0), pt(2100, 10, BAD, 50.0), pt(2600, 20, BAD, 50.0));

        // C is listed before B, which it can only reach through: the merge joins them all, and the sum of the three
        // runs and 600 m for two more is 3,600 m at 25 m/s on every track.
        List<LinkMap.Track> map = build(a, c, b);

        assertStretch(map.get(0).stretches().get(0), 0, 20, 240);
        assertStretch(map.get(1).stretches().get(0), 0, 20, 240);
        assertStretch(map.get(2).stretches().get(0), 0, 20, 240);
    }

    @Test
    void segmentsThatCrossEachOtherAreMergedAndShareOneStretch() {
        List<TrackPoint> eastWest = List.of(at(0, -1500, 0, BAD), at(0, 1500, 50, BAD));
        List<TrackPoint> northSouth = List.of(at(-1500, 0, 0, BAD), at(1500, 0, 50, BAD));

        List<LinkMap.Track> map = build(eastWest, northSouth);

        // Every point is 1,500 m from the other line, but the segments cross: one stretch. The two 3,000 m paths and
        // 300 m for the second run, 6,300 m at 50 m/s.
        assertNear(map.get(0).stretches().get(0), 0, 50, 6300.0 / 50 * 1.25 + 60);
        assertNear(map.get(1).stretches().get(0), 0, 50, 6300.0 / 50 * 1.25 + 60);
        assertThat(map.get(0).stretches()).hasSize(1);
        assertThat(map.get(1).stretches()).hasSize(1);
    }

    @Test
    void aSegmentWhoseLineCrossesAnotherButWhichStopsShortOfItIsNotMerged() {
        List<TrackPoint> shortOne = List.of(at(0, 0, 0, BAD, 50.0), at(100, 0, 10, BAD, 50.0));
        List<TrackPoint> across = List.of(at(500, -1000, 0, BAD, 50.0), at(500, 1000, 40, BAD, 50.0));

        List<LinkMap.Track> map = build(shortOne, across);

        // 400 m between them: each is its own length at its own speed (100 m and 2,000 m at 50 m/s).
        assertStretch(map.get(0).stretches().get(0), 0, 10, 100.0 / 50 * 1.25 + 60);
        assertNear(map.get(1).stretches().get(0), 0, 40, 2000.0 / 50 * 1.25 + 60);
    }

    @Test
    void eachTrackCarriesTheMergedStretchInItsOwnSecondsEvenWhenReadBackwards() {
        List<TrackPoint> forward = line(GOOD, BAD, BAD, BAD, GOOD);
        List<TrackPoint> backwards = List.of(pt(2000, 0, GOOD), pt(1500, 15, BAD), pt(1000, 30, BAD),
            pt(500, 45, BAD), pt(0, 60, GOOD));
        List<TrackPoint> goodThroughout = List.of(pt(-500, 0, GOOD), pt(500, 25, GOOD), pt(1500, 55, GOOD),
            pt(2500, 80, GOOD));

        List<LinkMap.Track> map = build(forward, backwards, goodThroughout);

        // The good track took 80 s from its point before the extent to its point after, the longest of the three.
        assertStretch(map.get(0).stretches().get(0), 10, 30, 160);
        assertStretch(map.get(1).stretches().get(0), 15, 45, 160);
        assertStretch(map.get(2).stretches().get(0), 25, 55, 160);
    }

    @Test
    void theNeedIsTheLongestThroughTimeTimes125PlusSixtyAtExactValues() {
        assertStretch(build(line(0, 10, GOOD, BAD, BAD, GOOD)).get(0).stretches().get(0), 10, 20, 97.5);
        assertStretch(build(line(0, 40, GOOD, BAD, BAD, BAD, GOOD)).get(0).stretches().get(0), 40, 120, 260);
        assertStretch(build(line(0, 30, GOOD, BAD, GOOD)).get(0).stretches().get(0), 30, 30, 135);
    }

    @Test
    void withNoTrackThroughItTheLengthAtTheSlowestMovingSpeedIsUsedAndFiveMetresASecondCounts() {
        List<TrackPoint> startsInside = List.of(pt(0, 0, BAD, 40.0), pt(500, 10, BAD, 5.0), pt(1000, 20, BAD, 40.0),
            pt(1500, 30, GOOD, 40.0));

        // 1,000 m at 5 m/s is 200 s.
        assertStretch(build(startsInside).get(0).stretches().get(0), 0, 20, 310);
    }

    @Test
    void aSpeedBelowFiveIsNotMovingAndZeroOrMissingSpeedsAreSkipped() {
        List<TrackPoint> slowBit = List.of(pt(0, 0, BAD, 40.0), pt(500, 10, BAD, 4.99), pt(1000, 20, BAD, 0.0),
            pt(1250, 25, BAD, null), pt(1500, 30, BAD, 40.0), pt(2000, 40, GOOD, 40.0));

        // 1,500 m at the slowest speed that counts, 40 m/s: 37.5 s.
        assertStretch(build(slowBit).get(0).stretches().get(0), 0, 30, 37.5 * 1.25 + 60);
    }

    @Test
    void withNoMovingSampleInsideTheStretchIsLeftOut() {
        List<TrackPoint> allBelow = List.of(pt(0, 0, BAD, 4.99), pt(500, 10, BAD, 0.0), pt(1000, 20, BAD, null),
            pt(1500, 30, GOOD, 40.0));

        LinkMap.Track track = build(allBelow).get(0);

        assertThat(track.stretches()).isEmpty();
        assertThat(track.points()).hasSize(4);
    }

    @Test
    void aMovingSampleOutsideTheExtentDoesNotSaveIt() {
        List<TrackPoint> fastOnlyOutside = List.of(pt(0, 0, BAD, 1.0), pt(500, 10, BAD, 1.0), pt(2500, 20, GOOD, 40.0),
            pt(3000, 30, GOOD, 40.0));

        assertThat(build(fastOnlyOutside).get(0).stretches()).isEmpty();
    }

    @Test
    void aPathOfNoLengthTakesNoTimeSoTheNeedIsTheSixtySecondsAlone() {
        List<TrackPoint> starts = List.of(pt(0, 0, BAD, 40.0), pt(500, 10, GOOD, 40.0));
        List<TrackPoint> identical = List.of(pt(0, 0, BAD, 40.0), pt(0, 10, BAD, 40.0), pt(0, 20, GOOD, 40.0));

        // A path of no length at 40 m/s takes no time: the need is the sixty seconds alone.
        assertStretch(build(starts).get(0).stretches().get(0), 0, 0, 60);
        assertStretch(build(identical).get(0).stretches().get(0), 0, 20, 60);
    }

    private static TrackPoint at(double northM, double eastM, long t, PointState state) {
        return at(northM, eastM, t, state, SPEED);
    }

    private static TrackPoint at(double northM, double eastM, long t, PointState state, double speed) {
        double latitude = 0.5 + northM / METRES_PER_DEGREE;
        double longitude = -20.0 + eastM / (METRES_PER_DEGREE * Math.cos(Math.toRadians(latitude)));
        return new TrackPoint(latitude, longitude, 0.0, speed, t, state);
    }

    /** For positions given east and north: their flat distances differ from the exact ones by a few parts in 10^9. */
    private static void assertNear(LinkMap.Stretch actual, long from, long to, double need) {
        assertThat(actual.from()).isEqualTo(from);
        assertThat(actual.to()).isEqualTo(to);
        assertThat(actual.need()).isCloseTo(need, within(1e-3));
    }

    @Test
    void theDurationRunsFromThePointBeforeTheRunToThePointAfterIt() {
        List<TrackPoint> track = List.of(pt(0, 0, GOOD), pt(500, 5, BAD), pt(1000, 50, GOOD));

        // 50 s between its neighbours, not the 0 s of the one bad point: 50 x 1.25 + 60.
        assertStretch(build(track).get(0).stretches().get(0), 5, 5, 122.5);
    }

    @Test
    void aSegmentThatPassesThroughAStretchWithNoPointNearCarriesItAtInterpolatedSeconds() {
        List<TrackPoint> a = List.of(pt(0, 0, GOOD), pt(1500, 30, BAD), pt(3000, 60, GOOD));
        List<TrackPoint> b = List.of(pt(750, 0, GOOD), pt(2250, 30, GOOD));

        List<LinkMap.Track> map = build(a, b);

        // A took 60 s from the point before its bad point to the point after: 60 x 1.25 + 60. B's segment is within
        // 300 m of it from 1,200 m to 1,800 m, 30 percent to 70 percent of its 30 s.
        assertStretch(map.get(0).stretches().get(0), 30, 30, 135);
        assertThat(map.get(1).stretches()).hasSize(1);
        assertStretch(map.get(1).stretches().get(0), 9, 21, 135);
    }

    @Test
    void aTrackThatCrossesTheStretchBetweenTwoPointsCountsAsThroughWithTheTimeBetweenThem() {
        List<TrackPoint> a = List.of(pt(0, 0, GOOD), pt(1500, 10, BAD), pt(3000, 20, GOOD));
        List<TrackPoint> b = List.of(pt(750, 0, GOOD), pt(2250, 60, GOOD));

        List<LinkMap.Track> map = build(a, b);

        // The 60 s between B's two points is longer than A's 20 s: 60 x 1.25 + 60 on both.
        assertStretch(map.get(0).stretches().get(0), 10, 10, 135);
        assertStretch(map.get(1).stretches().get(0), 18, 42, 135);
    }

    @Test
    void twoSegmentsInARowThatPassNearAreOneCrossing() {
        List<TrackPoint> a = List.of(pt(500, 0, GOOD), pt(1500, 10, BAD), pt(2500, 20, GOOD));
        // A bend 320 m to the side of the stretch, 350 m before it and 350 m after: both segments pass within 300 m.
        List<TrackPoint> b = List.of(at(1150, 0, 0, GOOD), at(1500, 320, 10, GOOD), at(1850, 0, 20, GOOD));

        List<LinkMap.Track> map = build(a, b);

        // The first segment is within 300 m from 15.5 percent of it (entry 1.55 s, rounded down), the second until
        // 84.5 percent of it (exit 18.45 s, rounded up).
        assertStretch(map.get(0).stretches().get(0), 10, 10, 85);
        assertThat(map.get(1).stretches()).hasSize(1);
        assertStretch(map.get(1).stretches().get(0), 1, 19, 85);
    }

    @Test
    void aTrackThatCrossesTheStretchTwiceCarriesItTwice() {
        List<TrackPoint> a = List.of(pt(0, 0, GOOD), pt(1500, 30, BAD), pt(3000, 60, GOOD));
        List<TrackPoint> b = List.of(pt(750, 0, GOOD), pt(2250, 30, GOOD), pt(2250, 40, GOOD), pt(750, 70, GOOD));

        List<LinkMap.Stretch> stretches = build(a, b).get(1).stretches();

        // Both crossings are one passage, as all its links join: 70 s from its first point to its last, which counts
        // the 28 s away from the stretch between them (it overstates, the safe direction): 70 x 1.25 + 60.
        assertThat(stretches).hasSize(2);
        assertStretch(stretches.get(0), 9, 21, 147.5);
        assertStretch(stretches.get(1), 49, 61, 147.5);
    }

    @Test
    void aTrackThatCrossesAnExtentItDidNotCoverFallsBackToTheLengthAtTheSlowestSpeed() {
        // The extent runs 2,000 m east to west along 1,500 m north; B crosses it going north between two points.
        List<TrackPoint> a = List.of(at(1500, -1000, 0, BAD), at(1500, 1000, 20, BAD), at(1500, 1500, 30, GOOD));
        List<TrackPoint> b = List.of(at(750, 0, 0, GOOD, 10.0), at(2250, 0, 30, GOOD, 10.0));

        List<LinkMap.Track> map = build(a, b);

        // A started inside it and B did not cover it all: 2,000 m at 50 m/s is 40 s: 40 x 1.25 + 60. B's 10 m/s at
        // the two points of its crossing are not on the extent and do not count (they would make it 200 s, 310).
        assertStretch(map.get(0).stretches().get(0), 0, 20, 110);
        assertStretch(map.get(1).stretches().get(0), 9, 21, 110);
    }

    @Test
    void manyPointsCloseTogetherAreOneRun() {
        List<TrackPoint> track = new ArrayList<>();
        for (int i = 0; i < 8; i++) {
            track.add(pt(i * 50.0, i * 5L, BAD));
        }
        track.add(pt(1000, 40, GOOD));

        // 350 m at 50 m/s is 7 s.
        assertStretch(build(track).get(0).stretches().get(0), 0, 35, 7 * 1.25 + 60);
    }

    @Test
    void aSegmentThatPassesJustOver300MetresOfTheStretchCarriesNothing() {
        List<TrackPoint> a = List.of(pt(0, 0, GOOD), pt(1500, 30, BAD), pt(3000, 60, GOOD));
        List<TrackPoint> b = List.of(at(750, 300.5, 0, GOOD), at(2250, 300.5, 30, GOOD));

        assertThat(build(a, b).get(1).stretches()).isEmpty();
    }

    @Test
    void aSegmentOfAnotherStretchDoesNotCarryThisOne() {
        List<TrackPoint> a = List.of(pt(0, 0, GOOD), pt(500, 10, BAD), pt(1000, 20, GOOD));
        List<TrackPoint> b = List.of(pt(5000, 0, GOOD), pt(6500, 30, BAD), pt(8000, 60, GOOD));
        List<TrackPoint> c = List.of(pt(5750, 0, GOOD), pt(7250, 30, GOOD));

        List<LinkMap.Track> map = build(a, b, c);

        assertThat(map.get(0).stretches()).hasSize(1);
        assertThat(map.get(2).stretches()).hasSize(1);
        assertStretch(map.get(2).stretches().get(0), 9, 21, 135);
    }

    /** A bad run from 500 m to 1,000 m with a good point 500 m before and another 500 m after, the gaps as given. */
    private static List<TrackPoint> withGaps(long before, long after) {
        return List.of(pt(0, 0, GOOD), pt(500, before, BAD), pt(1000, before + 10, BAD),
            pt(1500, before + 10 + after, GOOD));
    }

    @Test
    void sixtySecondsBeforeTheExtentStillGoesThroughAndSixtyOneDoesNot() {
        // Through: 60 + 10 + 10 = 80 s between its neighbours: 80 x 1.25 + 60. Not through: the 500 m of the extent
        // at 50 m/s, 10 s: 10 x 1.25 + 60.
        assertStretch(build(withGaps(60, 10)).get(0).stretches().get(0), 60, 70, 160);
        assertStretch(build(withGaps(61, 10)).get(0).stretches().get(0), 61, 71, 72.5);
    }

    @Test
    void sixtySecondsAfterTheExtentStillGoesThroughAndSixtyOneDoesNot() {
        assertStretch(build(withGaps(10, 60)).get(0).stretches().get(0), 10, 20, 160);
        assertStretch(build(withGaps(10, 61)).get(0).stretches().get(0), 10, 20, 72.5);
    }

    @Test
    void theFallbackLengthIsTheSameWhicheverWayEachPartialTrackIsReadAndInWhicheverOrder() {
        List<TrackPoint> lower = line(BAD, BAD, BAD);
        List<TrackPoint> upper = line(1000, 10, BAD, BAD, BAD);
        List<TrackPoint> upperBackwards = List.of(pt(2000, 0, BAD), pt(1500, 10, BAD), pt(1000, 20, BAD));
        List<TrackPoint> lowerBackwards = List.of(pt(1000, 0, BAD), pt(500, 10, BAD), pt(0, 20, BAD));

        // Each pair is 2,000 m of path and 300 m for the second run, at 50 m/s whichever comes first and whichever way
        // a run is read.
        double need = 2300.0 / 50 * 1.25 + 60;
        assertStretch(build(upper, lower).get(0).stretches().get(0), 0, 20, need);
        assertStretch(build(lower, upperBackwards).get(1).stretches().get(0), 0, 20, need);
        assertStretch(build(upper, lowerBackwards).get(1).stretches().get(0), 0, 20, need);
        assertStretch(build(upperBackwards, lower).get(0).stretches().get(0), 0, 20, need);
    }

    @Test
    void singleBadPointsHaveNoPathSoTheyAddNoLength() {
        List<TrackPoint> a = List.of(pt(0, 0, BAD), pt(2000, 10, GOOD));
        List<TrackPoint> b = List.of(pt(250, 0, BAD), pt(2250, 10, GOOD));
        List<TrackPoint> c = List.of(pt(500, 0, BAD), pt(2500, 10, GOOD));

        List<LinkMap.Track> map = build(a, b, c);

        // 0 m, 250 m and 500 m, each a single point with no path of its own: the two links of up to 300 m that
        // joined them are the whole length, 600 m at 50 m/s.
        assertStretch(map.get(0).stretches().get(0), 0, 0, 600.0 / 50 * 1.25 + 60);
        assertStretch(map.get(2).stretches().get(0), 0, 0, 600.0 / 50 * 1.25 + 60);
    }

    @Test
    void theFallbackLengthIsNeverBelowTheExtentWhenRunsAreJoinedAcrossGapsOf300Metres() {
        List<TrackPoint> a = List.of(pt(0, 0, BAD, 5.0), pt(500, 50, BAD, 5.0), pt(1000, 100, BAD, 5.0));
        List<TrackPoint> b = List.of(pt(1300, 0, BAD, 5.0), pt(1800, 50, BAD, 5.0), pt(2300, 100, BAD, 5.0));

        List<LinkMap.Track> map = build(a, b);

        // The extent runs 0 m to 2,300 m. The runs' own paths are 1,000 m each and the gap between them is 300 m: the
        // 300 m added for the second run makes 2,300 m at 5 m/s, 460 s, so 635 s: exactly the extent's.
        assertStretch(map.get(0).stretches().get(0), 0, 100, 2300.0 / 5 * 1.25 + 60);
        assertStretch(map.get(1).stretches().get(0), 0, 100, 2300.0 / 5 * 1.25 + 60);
    }

    private static List<TrackPoint> path(double... northEast) {
        List<TrackPoint> points = new ArrayList<>();
        for (int i = 0; i < northEast.length; i += 2) {
            points.add(at(northEast[i], northEast[i + 1], i * 5L, BAD));
        }
        return points;
    }

    @Test
    void aDetourOffTheLineAddsItsOwnPath() {
        List<TrackPoint> line = path(0, 0, 500, 0, 1000, 0, 1500, 0, 2000, 0);
        List<TrackPoint> detour = path(800, 0, 800, 600, 1200, 600, 1200, 0);

        // The line's 2,000 m, the detour's 1,600 m (600 m out, 400 m along, 600 m back) and 300 m for the second run.
        assertNear(build(line, detour).get(0).stretches().get(0), 0, 40, 3900.0 / 50 * 1.25 + 60);
    }

    /**
     * A short run beside which, 310 m to 370 m to the east, other short runs of the given state lie. They are placed
     * (224 m east of the origin) so that all of them fall in one 400 m cell of the search grid.
     */
    private static List<List<TrackPoint>> beside(PointState state) {
        List<List<TrackPoint>> tracks = new ArrayList<>();
        tracks.add(List.of(at(0, 224, 0, BAD), at(100, 224, 10, BAD)));
        for (int east = 310; east <= 370; east += 20) {
            tracks.add(List.of(at(0, 224 + east, 0, state), at(100, 224 + east, 10, state)));
        }
        return tracks;
    }

    @Test
    void shortStretchesJustOver300MetresApartInOneAreaStayApartAndEachIsMeasuredAlone() {
        List<LinkMap.Track> map = LinkStretches.build(beside(BAD));

        // 100 m at 50 m/s is 2 s: 2 x 1.25 + 60. The runs to the east are 80 m wide and merge with each other, not
        // with the first.
        assertNear(map.get(0).stretches().get(0), 0, 10, 62.5);
        // The four runs to the east are one stretch: 4 x 100 m and three links of 300 m, 1,300 m at 50 m/s.
        for (int i = 1; i <= 4; i++) {
            assertThat(map.get(i).stretches()).hasSize(1);
            assertNear(map.get(i).stretches().get(0), 0, 10, 1300.0 / 50 * 1.25 + 60);
        }
    }

    @Test
    void goodTracksJustOver300MetresFromAStretchCarryNothing() {
        List<LinkMap.Track> map = LinkStretches.build(beside(GOOD));

        assertNear(map.get(0).stretches().get(0), 0, 10, 62.5);
        for (int i = 1; i < map.size(); i++) {
            assertThat(map.get(i).stretches()).isEmpty();
        }
    }

    @Test
    void theLengthUsesEachPointsOwnLatitudeNotTheMeanOfAllTheTracks() {
        // 1,000 m east to west at 0.5 N, and another at 50 N, whose mean latitude would shrink or stretch both.
        List<TrackPoint> low = List.of(at(0, 0, 0, BAD), at(0, 1000, 10, BAD));
        double high = 50.0;
        double lonStep = 1000 / (METRES_PER_DEGREE * Math.cos(Math.toRadians(high)));
        List<TrackPoint> far = List.of(new TrackPoint(high, -20.0, 0.0, SPEED, 0, BAD),
            new TrackPoint(high, -20.0 + lonStep, 0.0, SPEED, 10, BAD));

        List<LinkMap.Track> map = build(low, far);

        // 1,000 m at 50 m/s is 20 s: 20 x 1.25 + 60 on each.
        assertNear(map.get(0).stretches().get(0), 0, 10, 85);
        assertNear(map.get(1).stretches().get(0), 0, 10, 85);
    }

    /** A vertical extent, 600 m north from (0, 0), of two bad points that start it: none went through it. */
    private static List<TrackPoint> extent() {
        return List.of(at(0, 0, 0, BAD), at(600, 0, 10, BAD));
    }

    @Test
    void aPointExactly300MetresFromTheExtentIsOnItAndOneAt300AndAHalfIsNot() {
        List<TrackPoint> longer = List.of(at(0, 0, 0, BAD), at(0, 500, 10, BAD), at(0, 1000, 20, BAD));
        List<TrackPoint> on = List.of(at(300, 500, 0, GOOD, 10.0), at(5000, 500, 10, GOOD, 10.0));
        List<TrackPoint> off = List.of(at(300.5, 500, 0, GOOD, 10.0), at(5000, 500, 10, GOOD, 10.0));

        List<LinkMap.Track> withOn = build(longer, on);
        List<LinkMap.Track> withOff = build(longer, off);

        // The point 300 m north is on the extent, and its 10 m/s the slowest on it: 1,000 m at 10 m/s, 185. Its
        // next point is far off.
        assertStretch(withOn.get(0).stretches().get(0), 0, 20, 185);
        assertThat(withOn.get(1).stretches()).hasSize(1);
        assertStretch(withOn.get(1).stretches().get(0), 0, 0, 185);
        // At 300.5 m it is not on it, its speed does not count (20 s: 85) and it carries no stretch.
        assertStretch(withOff.get(0).stretches().get(0), 0, 20, 85);
        assertThat(withOff.get(1).stretches()).isEmpty();
    }

    @Test
    void aPathPassingExactly300MetresFromAnExtentPointWentThroughAndAt300AndAHalfDidNot() {
        // Across the extent's middle, 300 m from both its ends, or 300.5 m from the first.
        List<TrackPoint> exact = List.of(at(300, -600, 0, GOOD), at(300, -200, 10, GOOD), at(300, 200, 20, GOOD),
            at(300, 600, 30, GOOD));
        List<TrackPoint> over = List.of(at(300.5, -600, 0, GOOD), at(300.5, -200, 10, GOOD),
            at(300.5, 200, 20, GOOD), at(300.5, 600, 30, GOOD));

        List<LinkMap.Track> through = build(extent(), exact);
        List<LinkMap.Track> notThrough = build(extent(), over);

        // Through: its 30 s from the point before to the point after: 97.5 on both.
        assertStretch(through.get(0).stretches().get(0), 0, 10, 97.5);
        assertStretch(through.get(1).stretches().get(0), 10, 20, 97.5);
        // Not through: the extent's 600 m at 50 m/s, 12 s: 75.
        assertStretch(notThrough.get(0).stretches().get(0), 0, 10, 75);
        assertStretch(notThrough.get(1).stretches().get(0), 10, 20, 75);
    }

    @Test
    void aSegmentPassingExactly300MetresFromTheExtentIsACrossingAndAt300AndAHalfIsNot() {
        // East-west, 300 m or 300.5 m north of the extent's north end: nearest at its middle.
        List<TrackPoint> exact = List.of(at(900, -300, 0, GOOD), at(900, 300, 60, GOOD));
        List<TrackPoint> over = List.of(at(900.5, -300, 0, GOOD), at(900.5, 300, 60, GOOD));

        List<LinkMap.Track> touching = build(extent(), exact);
        List<LinkMap.Track> missing = build(extent(), over);

        // It is within 300 m (and the 1 micrometre allowed) only 2.4 cm either side of its middle, 0.0024 s: 29 s to
        // 31 s once rounded outwards. It is not through (its path is 900 m from the extent's start): 12 s, 75.
        assertStretch(touching.get(0).stretches().get(0), 0, 10, 75);
        assertThat(touching.get(1).stretches()).hasSize(1);
        assertStretch(touching.get(1).stretches().get(0), 29, 31, 75);
        assertThat(missing.get(1).stretches()).isEmpty();
    }

    @Test
    void aCrossingIsClippedToWhereTheSegmentIsWithin300MetresOfTheExtent() {
        // 1,200 m across the extent's middle in 60 s (0.05 s a metre), going east or west.
        List<TrackPoint> east = List.of(at(300, -599.6, 0, GOOD), at(300, 600.4, 60, GOOD));
        List<TrackPoint> west = List.of(at(300, 600.4, 0, GOOD), at(300, -599.6, 60, GOOD));

        List<LinkMap.Track> map = build(extent(), east, west);

        // Within 300 m of the extent from 299.6 m in and until 899.6 m in: 14.98 s to 44.98 s, rounded outwards to
        // 14 and 45. Going west it is 300.4 m in and 900.4 m: 15.02 s to 45.02 s, 15 and 46. A limit of 299 m or
        // 301 m moves one of the ends past a whole second in each direction. Both go through: 60 x 1.25 + 60.
        assertStretch(map.get(1).stretches().get(0), 14, 45, 135);
        assertStretch(map.get(2).stretches().get(0), 15, 46, 135);
        assertStretch(map.get(0).stretches().get(0), 0, 10, 135);
    }

    @Test
    void aSegmentOfAGapTooLongToJoinIsNotACrossingEvenWhereItPassesOverTheExtent() {
        List<TrackPoint> gap = List.of(at(300, -1000, 0, GOOD), at(300, 1000, 90, GOOD));

        List<LinkMap.Track> map = build(extent(), gap);

        // Nothing is known between the ends of the 90 s segment over the extent: 12 s, 75, and no stretch.
        assertStretch(map.get(0).stretches().get(0), 0, 10, 75);
        assertThat(map.get(1).stretches()).isEmpty();
    }

    /** A bad run 2,000 m east, from (0, 0) to (0, 2000), with no good point before it: it went through nothing. */
    private static List<TrackPoint> eastRun() {
        return List.of(at(0, 0, 0, BAD), at(0, 2000, 40, BAD));
    }

    @Test
    void aTrackThatTouchesBothEndsOfARunButTentsAwayFromItsMiddleDidNotGoThrough() {
        // Its points are 566 m, 2,000 m and 566 m from the run, but each of its two segments passes within 300 m
        // of one end of it, and the middle of the run is 1,008 m from both.
        List<TrackPoint> tent = List.of(at(-400, -400, 0, GOOD), at(2000, 1000, 30, GOOD), at(-400, 2400, 60, GOOD));

        List<LinkMap.Track> map = build(eastRun(), tent);

        // Not through: 2,000 m at 50 m/s is 40 s, 110, not the 60 s of the tent (135). The tent is within 300 m of
        // the run from 0.102164 of its first segment (3.06 s, 3) until as far from the end of its second (56.94 s, 57).
        assertStretch(map.get(0).stretches().get(0), 0, 40, 110);
        assertThat(map.get(1).stretches()).hasSize(1);
        assertStretch(map.get(1).stretches().get(0), 3, 57, 110);
    }

    @Test
    void aTrackWhoseEveryPointIsOnTheRunButWhosePathLeavesItsMiddleDidNotGoThrough() {
        // The run goes from A (0, 0) to B (0, 2000) and on to C (2000, 0). The track visits A, C and B, each of its
        // points on a point of the run, one run of points with a joined point before and after.
        List<TrackPoint> run = List.of(at(0, 0, 0, BAD), at(0, 2000, 40, BAD), at(2000, 0, 80, BAD));
        List<TrackPoint> visits = List.of(at(-400, -400, 0, GOOD), at(0, 0, 10, GOOD), at(2000, 0, 30, GOOD),
            at(0, 2000, 50, GOOD), at(-400, 2400, 70, GOOD));

        List<LinkMap.Track> map = build(run, visits);

        // The middle of A to B is 1,000 m from the track's segment A to C and 707 m from C to B: not through, so
        // the run's 2,000 m and 2,000 x sqrt 2 m at 50 m/s, not the track's 70 s (147.5).
        double need = (2000 + 2000 * Math.sqrt(2)) / 50 * 1.25 + 60;
        assertNear(map.get(0).stretches().get(0), 0, 80, need);
        assertNear(map.get(1).stretches().get(0), 10, 50, need);
    }

    @Test
    void aTrackThatZigzagsAcrossTheRunLeavingGapsOfAboutThirtyMetresDidNotGoThroughIt() {
        // Every point is 400 m from the run and each segment crosses it, but the run's points at east 490.5 m and
        // 1,471.5 m are 310 m from the path, each in a gap of about 31.6 m that samples 300 m or 600 m apart miss.
        List<TrackPoint> zigzag = List.of(at(-400, -490.5, 0, GOOD), at(400, 490.5, 20, GOOD),
            at(-400, 1471.5, 40, GOOD), at(400, 2452.5, 60, GOOD));

        List<LinkMap.Track> map = build(eastRun(), zigzag);

        // Not through: 2,000 m at 50 m/s, 110, not the track's 60 s (135). The track is within 300 m of the run from
        // 5.26 s (rounded down) to 55.19 s (rounded up).
        assertStretch(map.get(0).stretches().get(0), 0, 40, 110);
        assertStretch(map.get(1).stretches().get(0), 5, 56, 110);
    }

    /** A bad run 2,000 m north, from (0, 0) to (2000, 0), with no good point before it: it went through nothing. */
    private static List<TrackPoint> northRun() {
        return List.of(at(0, 0, 0, BAD), at(2000, 0, 40, BAD));
    }

    @Test
    void aCrossingAndThePointsBesideItAreOnePassageForTheTimeThroughTheRun() {
        // Its first segment crosses the run, its point 305 m east is off it, and it ends on and past the run's end:
        // a crossing and a run of points that touch at the second point, whose path covers the whole run (it comes
        // within 299 m of the run's middle) though neither does alone.
        List<TrackPoint> passage = List.of(at(-500, 0, 0, GOOD), at(1000, 305, 60, GOOD), at(2000, 0, 100, GOOD),
            at(2500, 0, 120, GOOD));

        List<LinkMap.Track> map = build(northRun(), passage);

        // Through, in 120 s: 120 x 1.25 + 60, not the 2,000 m at 50 m/s of 110. The crossing is within 300 m of the
        // run from 8.11 s (8) to 59.02 s (60); the point on the run's end is at 100 s.
        assertStretch(map.get(0).stretches().get(0), 0, 40, 210);
        assertThat(map.get(1).stretches()).hasSize(2);
        assertStretch(map.get(1).stretches().get(0), 8, 60, 210);
        assertStretch(map.get(1).stretches().get(1), 100, 100, 210);
    }

    @Test
    void aCrossingThenPointsThenACrossingAreOneChainedPassage() {
        List<TrackPoint> chain = List.of(at(-500, 0, 0, GOOD), at(1000, 305, 60, GOOD), at(2000, 0, 100, GOOD),
            at(2500, 0, 120, GOOD), at(1000, -305, 180, GOOD));

        List<LinkMap.Track> map = build(northRun(), chain);

        // The three runs touch end to end: 180 s, 180 x 1.25 + 60, not the 120 s of the first two (210).
        assertStretch(map.get(0).stretches().get(0), 0, 40, 285);
        assertThat(map.get(1).stretches()).hasSize(3);
        assertStretch(map.get(1).stretches().get(0), 8, 60, 285);
        assertStretch(map.get(1).stretches().get(1), 100, 100, 285);
        assertStretch(map.get(1).stretches().get(2), 128, 180, 285);
    }

    @Test
    void aCrossingAndPointsWithGoodPointsOffTheRunBetweenThemAreTwoPassages() {
        // The crossing ends at the second point; the next two points are off the run and not near it, so the run of
        // points that follows starts two points on: their windows do not touch.
        List<TrackPoint> apart = List.of(at(-500, 0, 0, GOOD), at(1000, 305, 60, GOOD), at(1500, 400, 90, GOOD),
            at(2300, 400, 120, GOOD), at(2000, 0, 150, GOOD), at(2500, 0, 170, GOOD));

        List<LinkMap.Track> map = build(northRun(), apart);

        // Neither passage covers the run: 2,000 m at 50 m/s, 110.
        assertStretch(map.get(0).stretches().get(0), 0, 40, 110);
        assertThat(map.get(1).stretches()).hasSize(2);
        assertStretch(map.get(1).stretches().get(0), 8, 60, 110);
        assertStretch(map.get(1).stretches().get(1), 150, 150, 110);
    }

    @Test
    void runsWhoseWindowsTouchAcrossAGapTooLongToJoinAreNotOnePassage() {
        List<TrackPoint> pointsThenGap = List.of(at(-500, 0, 0, GOOD), at(0, 0, 10, GOOD), at(-500, 0, 100, GOOD),
            at(1000, 305, 130, GOOD));
        List<TrackPoint> crossingThenGap = List.of(at(-500, 0, 0, GOOD), at(1000, 305, 60, GOOD),
            at(2000, 0, 150, GOOD), at(2500, 0, 170, GOOD));

        List<LinkMap.Track> first = build(northRun(), pointsThenGap);
        List<LinkMap.Track> second = build(northRun(), crossingThenGap);

        // The 90 s between the second and third points is no passage: each part alone leaves the run uncovered, and
        // the first has no joined point after its points. 2,000 m at 50 m/s: 110.
        assertStretch(first.get(1).stretches().get(0), 10, 10, 110);
        assertStretch(first.get(1).stretches().get(1), 104, 130, 110);
        assertStretch(second.get(1).stretches().get(0), 8, 60, 110);
        assertStretch(second.get(1).stretches().get(1), 150, 150, 110);
    }

    @Test
    void twoCrossingsWithAPointOffTheRunBetweenThemAreOnePassageWhoseWholePathCoversIt() {
        // Neither crossing covers the run alone, and the 310 m between the points in the middle is off it; the
        // path as a whole is within 300 m of every point of it (290 m at the closest to the middle).
        List<TrackPoint> wander = List.of(at(-300, -300, 0, GOOD), at(1000, 310, 30, GOOD), at(1040, 310, 31, GOOD),
            at(2300, -300, 61, GOOD));

        List<LinkMap.Track> map = build(northRun(), wander);

        // One passage of 61 s, all its links joined: 61 x 1.25 + 60, not 2,000 m at 50 m/s (110).
        assertStretch(map.get(0).stretches().get(0), 0, 40, 136.25);
        assertThat(map.get(1).stretches()).hasSize(2);
        assertStretch(map.get(1).stretches().get(0), 2, 30, 136.25);
        assertStretch(map.get(1).stretches().get(1), 31, 59, 136.25);
    }

    /** The same point with no speed recorded. */
    private static TrackPoint unmeasured(TrackPoint p) {
        return new TrackPoint(p.latitude(), p.longitude(), p.courseDeg(), null, p.secondsFromStart(), p.state());
    }

    private static List<TrackPoint> startsOnTheRun() {
        return List.of(at(1000, 0, 0, GOOD), at(1000, 2000, 50, GOOD), at(-500, 2000, 100, GOOD),
            at(-500, 0, 140, GOOD), at(2500, 0, 200, GOOD));
    }

    @Test
    void aPassageThatStartsOnTheRunStillCountsItsLaterRunsThatWentThrough() {
        List<LinkMap.Track> map = build(northRun(), startsOnTheRun());

        // The first point is on the run with no point before it, but the last segment, 60 s, crosses all of it: 60 x
        // 1.25 + 60, not 2,000 m at 50 m/s (110). The segment is within 300 m of the run from 4 s in to 56 s in.
        assertStretch(map.get(0).stretches().get(0), 0, 40, 135);
        assertThat(map.get(1).stretches()).hasSize(2);
        assertStretch(map.get(1).stretches().get(0), 0, 0, 135);
        assertStretch(map.get(1).stretches().get(1), 144, 196, 135);
    }

    @Test
    void aPassageThatEndsOnTheRunStillCountsItsEarlierRunsThatWentThrough() {
        List<TrackPoint> endsOnTheRun = List.of(at(-500, 0, 0, GOOD), at(2500, 0, 60, GOOD),
            at(2500, 2000, 110, GOOD), at(1000, 2000, 160, GOOD), at(1000, 0, 210, GOOD));

        List<LinkMap.Track> map = build(northRun(), endsOnTheRun);

        assertStretch(map.get(0).stretches().get(0), 0, 40, 135);
        assertThat(map.get(1).stretches()).hasSize(2);
        assertStretch(map.get(1).stretches().get(0), 4, 56, 135);
        assertStretch(map.get(1).stretches().get(1), 210, 210, 135);
    }

    @Test
    void aPassageThatStartsOnTheRunCountsWhenNoSpeedWasRecordedAnywhere() {
        List<TrackPoint> run = northRun().stream().map(LinkStretchesTest::unmeasured).toList();
        List<TrackPoint> track = startsOnTheRun().stream().map(LinkStretchesTest::unmeasured).toList();

        List<LinkMap.Track> map = build(run, track);

        // With no speed the length cannot be used, but the passage's own time does not need one.
        assertStretch(map.get(0).stretches().get(0), 0, 40, 135);
        assertStretch(map.get(1).stretches().get(1), 144, 196, 135);
    }

    @Test
    void aGapTooLongToJoinSplitsTheTrackIntoPassagesThatAreNotChained() {
        List<TrackPoint> split = List.of(at(-500, 0, 0, GOOD), at(0, 0, 10, GOOD), at(-500, 0, 100, GOOD),
            at(2500, 0, 130, GOOD));

        List<LinkMap.Track> map = build(northRun(), split);

        // The points before the 90 s gap have no joined point after them, so the passage after it alone counts: its
        // 30 s, 30 x 1.25 + 60, not the 130 s across the gap (222.5).
        assertStretch(map.get(0).stretches().get(0), 0, 40, 97.5);
        assertThat(map.get(1).stretches()).hasSize(2);
        assertStretch(map.get(1).stretches().get(0), 10, 10, 97.5);
        assertStretch(map.get(1).stretches().get(1), 102, 128, 97.5);
    }

    @Test
    void aTrackAlongTheWholeRunWentThroughWithTheTimeBetweenItsNeighbours() {
        List<TrackPoint> along = List.of(at(-400, -400, 0, GOOD), at(0, 0, 10, GOOD), at(0, 1000, 25, GOOD),
            at(0, 2000, 40, GOOD), at(-400, 2400, 55, GOOD));

        List<LinkMap.Track> map = build(eastRun(), along);

        // Through, its 55 s from the point before to the point after: 55 x 1.25 + 60.
        assertStretch(map.get(0).stretches().get(0), 0, 40, 128.75);
        assertStretch(map.get(1).stretches().get(0), 10, 40, 128.75);
    }

    @Test
    void aTrackThatCoversTheRunButNotALoneBadPointBesideItDidNotGoThrough() {
        List<TrackPoint> alongside = List.of(at(-500, -400, 0, GOOD), at(-100, 0, 10, GOOD), at(-100, 1000, 25, GOOD),
            at(-100, 2000, 40, GOOD), at(-500, 2400, 55, GOOD));
        List<TrackPoint> lone = List.of(at(290, 1000, 0, BAD), at(5000, 1000, 10, GOOD));

        List<LinkMap.Track> map = build(eastRun(), alongside, lone);

        // The track is 100 m from the run but 390 m from the bad point (290 m north of the run): not through, so the
        // runs' 2,000 m and 300 m for the point's run, at 50 m/s: 46 s, not the track's 55 s (128.75).
        assertStretch(map.get(0).stretches().get(0), 0, 40, 117.5);
        assertStretch(map.get(1).stretches().get(0), 10, 40, 117.5);
        assertStretch(map.get(2).stretches().get(0), 0, 0, 117.5);
    }

    private static TrackPoint geo(double latitude, double longitude, long t, PointState state) {
        return new TrackPoint(latitude, longitude, 0.0, SPEED, t, state);
    }

    /**
     * A track going through a line of two bad points, and a second track of two bad points {@code apart} metres east
     * of it at {@code latitude}; with {@code far} more points at 0 N to move the mean latitude. The first line is
     * {@code cellOffset} m into a 400 m cell of the search grid.
     */
    private static List<List<TrackPoint>> sideBySide(double latitude, double apart, int far, double cellOffset) {
        double meanLatitude = (8 * latitude + 0.005) / (8 + far);
        double gridMetresPerRadian = EARTH_RADIUS_M * Math.cos(Math.toRadians(meanLatitude));
        double gridX = Math.round(Math.toRadians(-20.0) * gridMetresPerRadian / 400) * 400 + cellOffset;
        double west = Math.toDegrees(gridX / gridMetresPerRadian);
        double east = west + Math.toDegrees(apart / (EARTH_RADIUS_M * Math.cos(Math.toRadians(latitude))));
        List<List<TrackPoint>> tracks = new ArrayList<>();
        tracks.add(List.of(geo(latitude - 0.01, west, 0, GOOD), geo(latitude - 0.001, west, 10, GOOD),
            geo(latitude, west, 20, BAD), geo(latitude + 0.001, west, 30, BAD), geo(latitude + 0.002, west, 40, GOOD),
            geo(latitude + 0.012, west, 50, GOOD)));
        tracks.add(List.of(geo(latitude, east, 0, BAD), geo(latitude + 0.001, east, 10, BAD)));
        if (far > 0) {
            List<TrackPoint> equator = new ArrayList<>();
            for (int i = 0; i < far; i++) {
                equator.add(geo(0.0, -20.0, i * 10L, GOOD));
            }
            tracks.add(equator);
        }
        return tracks;
    }

    /** The first track went through the extent (50 s: 122.5): the second has it only if merged (alone, 62.8). */
    private static void assertMerged(List<LinkMap.Track> map) {
        assertThat(map.get(0).stretches()).hasSize(1);
        assertStretch(map.get(0).stretches().get(0), 10, 40, 122.5);
        assertThat(map.get(1).stretches()).hasSize(1);
        assertStretch(map.get(1).stretches().get(0), 0, 10, 122.5);
    }

    @Test
    void runs290MetresApartAt80NorthAreMergedWhenOtherPointsMoveTheMeanLatitudeToNear40() {
        // On the grid at the mean latitude (40 N) the 290 m reads 1,279 m, more than two searches of 303 m reach:
        // the margin is scaled by the ratio of the cosines. The second line is three cells on from the first.
        assertMerged(LinkStretches.build(sideBySide(80.0, 290, 8, 40)));
    }

    /**
     * A line of two bad points 100 m long, running north or east, and a track of two good points {@code apart} m
     * east or west (north or south) of it. The line is {@code offset} m into a 400 m cell of the search grid across
     * that axis, so the cell edge lies between the line and the points.
     */
    private static List<LinkMap.Track> pointsAcross(boolean lineRunsNorth, double apart, double offset) {
        double r = EARTH_RADIUS_M;
        double length = 100 / METRES_PER_DEGREE;
        double latitude = 0.5;
        double longitude = -20.0;
        if (lineRunsNorth) {
            double cosRef = Math.cos(Math.toRadians(latitude + length / 2));
            double x = Math.round(Math.toRadians(longitude) * r * cosRef / 400) * 400 + offset;
            longitude = Math.toDegrees(x / (r * cosRef));
        } else {
            latitude = Math.toDegrees((Math.round(Math.toRadians(latitude) * r / 400) * 400 + offset) / r);
        }
        double cosLatitude = Math.cos(Math.toRadians(latitude));
        double along = Math.toDegrees(100 / (r * cosLatitude));
        double across = Math.toDegrees(apart / (r * cosLatitude));
        double high = Math.toDegrees(apart / r);
        TrackPoint end = lineRunsNorth ? geo(latitude + length, longitude, 10, BAD)
            : geo(latitude, longitude + along, 10, BAD);
        List<TrackPoint> beside = lineRunsNorth
            ? List.of(geo(latitude, longitude + across, 0, GOOD), geo(latitude + length, longitude + across, 10, GOOD))
            : List.of(geo(latitude + high, longitude, 0, GOOD), geo(latitude + high, longitude + along, 10, GOOD));
        return LinkStretches.build(List.of(List.of(geo(latitude, longitude, 0, BAD), end), beside));
    }

    @Test
    void pointsJust295MetresFromAnExtentAcrossACellEdgeAreOnItInEveryDirection() {
        // The line's 100 m at 50 m/s is 2 s: 2 x 1.25 + 60, and the track beside it, in the next 400 m cell, has
        // the stretch too. Each case needs another side of the point's search box: east, west, north, south.
        double[][] cases = {{395, 295}, {5, -295}, {395, 295}, {5, -295}};
        for (int c = 0; c < cases.length; c++) {
            List<LinkMap.Track> map = pointsAcross(c < 2, cases[c][1], cases[c][0]);

            assertThat(map.get(0).stretches()).hasSize(1);
            assertStretch(map.get(0).stretches().get(0), 0, 10, 62.5);
            assertThat(map.get(1).stretches()).hasSize(1);
            assertStretch(map.get(1).stretches().get(0), 0, 10, 62.5);
        }
    }
}
