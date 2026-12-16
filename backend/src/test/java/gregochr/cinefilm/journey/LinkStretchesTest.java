package gregochr.cinefilm.journey;

import static gregochr.cinefilm.journey.PointState.BAD;
import static gregochr.cinefilm.journey.PointState.GOOD;
import static gregochr.cinefilm.journey.PointState.UNKNOWN;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Random;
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
        assertThat(actual.durationS()).isCloseTo((need - 60) / 1.25, within(TOLERANCE));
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
        assertStretch(stretches.get(0), 10, 10, 60);
        assertStretch(stretches.get(1), 100, 100, 60);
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

        // Merged: neither track went through the whole extent. Its length is a's 500 m run and the 300 m connector
        // that bridges to the lone bad point: 800 m at the slowest moving speed inside it (25): 32 s, 100.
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
        // all of the extent. The cover: 1,000 m of the line, and the spur's 400 m, none of it beside the line's
        // steps, which it crosses at a right angle: 1,400 m at 50 m/s.
        assertNear(map.get(0).stretches().get(0), 10, 30, 1400.0 / 50 * 1.25 + 60);
    }

    @Test
    void theFallbackLengthIsTheWholeMergedExtentNotTheLongestRun() {
        // Two all-bad tracks, 0 m to 1,000 m and 1,000 m to 2,000 m, a point every 500 m at 50 m/s.
        List<TrackPoint> first = line(BAD, BAD, BAD);
        List<TrackPoint> second = line(1000, 10, BAD, BAD, BAD);

        List<LinkMap.Track> map = build(first, second);

        // The second run starts where the first ends and none of its steps lies beside the first's: all 2,000 m
        // count, not the 1,000 m of either run, at 50 m/s.
        assertStretch(map.get(0).stretches().get(0), 0, 20, 2000.0 / 50 * 1.25 + 60);
        assertStretch(map.get(1).stretches().get(0), 0, 20, 2000.0 / 50 * 1.25 + 60);
    }

    @Test
    void aChainOfOverlappingPartialTracksIsMeasuredOnceAcrossTheWholeExtent() {
        List<TrackPoint> a = List.of(pt(0, 0, BAD, 50.0), pt(500, 10, BAD, 50.0), pt(1000, 20, BAD, 50.0));
        List<TrackPoint> b = List.of(pt(800, 0, BAD, 50.0), pt(1300, 10, BAD, 25.0), pt(1800, 20, BAD, 50.0));
        List<TrackPoint> c = List.of(pt(1600, 0, BAD, 50.0), pt(2100, 10, BAD, 50.0), pt(2600, 20, BAD, 50.0));

        List<LinkMap.Track> map = build(a, b, c);

        // 2,600 m, the overlaps counted once and nothing lost at the carry-ons, at the slowest 25 m/s is 104 s:
        // 104 x 1.25 + 60 on every track.
        assertStretch(map.get(0).stretches().get(0), 0, 20, 190);
        assertStretch(map.get(1).stretches().get(0), 0, 20, 190);
        assertStretch(map.get(2).stretches().get(0), 0, 20, 190);
    }

    @Test
    void aTrackThatOnlyTouchesTheExtentThroughALaterOneIsStillMeasured() {
        List<TrackPoint> a = List.of(pt(0, 0, BAD, 50.0), pt(500, 10, BAD, 50.0), pt(1000, 20, BAD, 50.0));
        List<TrackPoint> b = List.of(pt(800, 0, BAD, 50.0), pt(1300, 10, BAD, 25.0), pt(1800, 20, BAD, 50.0));
        List<TrackPoint> c = List.of(pt(1600, 0, BAD, 50.0), pt(2100, 10, BAD, 50.0), pt(2600, 20, BAD, 50.0));

        // C is listed before B, which it can only reach through: the runs are taken in along the joins (A, B, C), not
        // in the order of the tracks, so the same 2,600 m at 25 m/s on every track.
        List<LinkMap.Track> map = build(a, c, b);

        assertStretch(map.get(0).stretches().get(0), 0, 20, 190);
        assertStretch(map.get(1).stretches().get(0), 0, 20, 190);
        assertStretch(map.get(2).stretches().get(0), 0, 20, 190);
    }

    @Test
    void twoSparseSegmentsThatCrossAreOneStretchWhateverTheDistanceBetweenTheirPoints() {
        // 40 s between points: every end of one segment is over 300 m from the other, yet they cross.
        List<TrackPoint> a = List.of(at(0, -1000, 0, BAD), at(0, 1000, 40, BAD));
        List<TrackPoint> b = List.of(at(-400, -1000, 0, BAD), at(400, 1000, 40, BAD));

        List<LinkMap.Track> map = build(a, b);

        // One stretch per track. The longer segment (2,154.07 m) counts in full. The shorter one crosses it, so its
        // nearest point is 0 m from it and the connector is nothing. Its own steps count except the 20 (500 m) whose
        // both ends, from -250 m to 250 m, are within 100 m of the longer one and nearly parallel to it: 1,500 m.
        // 3,654.07 m at 50 m/s.
        double need = (Math.hypot(2000, 800) + 1500) / 50 * 1.25 + 60;
        assertThat(map.get(0).stretches()).hasSize(1);
        assertThat(map.get(1).stretches()).hasSize(1);
        assertNear(map.get(0).stretches().get(0), 0, 40, need);
        assertNear(map.get(1).stretches().get(0), 0, 40, need);
    }

    @Test
    void parallelSegmentsAt299MetresAreMergedAndCountedTwiceTheSafeDirectionAndAt301AreNotMerged() {
        List<TrackPoint> a = List.of(at(0, 0, 0, BAD, 50.0), at(1000, 0, 40, BAD, 50.0));

        List<LinkMap.Track> near = build(a, List.of(at(0, 299, 0, BAD, 20.0), at(1000, 299, 40, BAD, 20.0)));
        List<LinkMap.Track> apart = build(a, List.of(at(0, 301, 0, BAD, 20.0), at(1000, 301, 40, BAD, 20.0)));

        // Merged: the slowest speed of either, 20 m/s. Over 100 m apart, so both 1,000 m runs count, and the
        // 299 m connector between them, which runs across them: 2,299 m, an overstatement of the 1,000 m line, in
        // the safe direction. Apart: 1,000 m at 50 m/s.
        assertNear(near.get(0).stretches().get(0), 0, 40, 2299.0 / 20 * 1.25 + 60);
        assertStretch(apart.get(0).stretches().get(0), 0, 40, 1000.0 / 50 * 1.25 + 60);
        assertStretch(apart.get(1).stretches().get(0), 0, 40, 1000.0 / 20 * 1.25 + 60);
    }

    @Test
    void segmentsThatCrossEachOtherAreMergedAndShareOneStretch() {
        List<TrackPoint> eastWest = List.of(at(0, -1500, 0, BAD), at(0, 1500, 50, BAD));
        List<TrackPoint> northSouth = List.of(at(-1500, 0, 0, BAD), at(1500, 0, 50, BAD));

        List<LinkMap.Track> map = build(eastWest, northSouth);

        // Every point is 1,500 m from the other line, but the segments cross: one stretch. The two 3,000 m paths
        // cross at a right angle, so none of either is beside the other: 6,000 m at 50 m/s.
        assertNear(map.get(0).stretches().get(0), 0, 50, 6000.0 / 50 * 1.25 + 60);
        assertNear(map.get(1).stretches().get(0), 0, 50, 6000.0 / 50 * 1.25 + 60);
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
        assertThat(actual.durationS()).isCloseTo((need - 60) / 1.25, within(1e-3));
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

        // Each pair is 2,000 m at 50 m/s whichever comes first and whichever way a run is read.
        double need = 2000.0 / 50 * 1.25 + 60;
        assertStretch(build(upper, lower).get(0).stretches().get(0), 0, 20, need);
        assertStretch(build(lower, upperBackwards).get(1).stretches().get(0), 0, 20, need);
        assertStretch(build(upper, lowerBackwards).get(1).stretches().get(0), 0, 20, need);
        assertStretch(build(upperBackwards, lower).get(0).stretches().get(0), 0, 20, need);
    }

    @Test
    void runsJoinedAcrossAGapOf300MetresAreMeasuredFromEndToEnd() {
        List<TrackPoint> a = List.of(pt(0, 0, BAD, 5.0), pt(500, 50, BAD, 5.0), pt(1000, 100, BAD, 5.0));
        List<TrackPoint> b = List.of(pt(1300, 0, BAD, 5.0), pt(1800, 50, BAD, 5.0), pt(2300, 100, BAD, 5.0));

        List<LinkMap.Track> map = build(a, b);

        // The extent runs 0 m to 2,300 m: each run's 1,000 m and the 300 m connector between them, at 5 m/s, 460 s,
        // so 635 s.
        assertStretch(map.get(0).stretches().get(0), 0, 100, 2300.0 / 5 * 1.25 + 60);
        assertStretch(map.get(1).stretches().get(0), 0, 100, 2300.0 / 5 * 1.25 + 60);
    }

    @Test
    void singleBadPointsAreBridgedByTheirConnectorsOneToTheNext() {
        List<TrackPoint> a = List.of(pt(0, 0, BAD), pt(2000, 10, GOOD));
        List<TrackPoint> b = List.of(pt(250, 0, BAD), pt(2250, 10, GOOD));
        List<TrackPoint> c = List.of(pt(500, 0, BAD), pt(2500, 10, GOOD));

        List<LinkMap.Track> map = build(a, b, c);

        // 0 m, 250 m and 500 m, each a single point: each connects to the one before, 500 m at 50 m/s.
        assertStretch(map.get(0).stretches().get(0), 0, 0, 72.5);
        assertStretch(map.get(2).stretches().get(0), 0, 0, 72.5);
    }

    @Test
    void twoPartialTracksRoundABendAreMeasuredAlongTheirPaths() {
        // The first goes 1,000 m north, then 500 m east round the corner; the second starts 250 m along the east leg
        // and carries on east to 1,250 m.
        List<TrackPoint> first = List.of(at(0, 0, 0, BAD), at(1000, 0, 40, BAD), at(1000, 500, 60, BAD));
        List<TrackPoint> second = List.of(at(1000, 250, 0, BAD), at(1000, 750, 40, BAD), at(1000, 1250, 80, BAD));

        List<LinkMap.Track> map = build(first, second);

        // 1,500 m for the first; the second's first 10 steps (250 m to 500 m) are beside the first's east leg, its
        // other 750 m count from the first's end: 2,250 m, not the 1,600 m straight line from start to end.
        assertNear(map.get(0).stretches().get(0), 0, 60, 2250.0 / 50 * 1.25 + 60);
        assertNear(map.get(1).stretches().get(0), 0, 80, 2250.0 / 50 * 1.25 + 60);
    }

    /** Like {@link #path}, every point moved {@code k} times 10 m north and 7 m east, to fall in other grid cells. */
    private static List<TrackPoint> pathShifted(int k, double... northEast) {
        double[] moved = northEast.clone();
        for (int i = 0; i < moved.length; i += 2) {
            moved[i] += 10.0 * k;
            moved[i + 1] += 7.0 * k;
        }
        return path(moved);
    }

    private static List<TrackPoint> path(double... northEast) {
        List<TrackPoint> points = new ArrayList<>();
        for (int i = 0; i < northEast.length; i += 2) {
            points.add(at(northEast[i], northEast[i + 1], i * 5L, BAD));
        }
        return points;
    }

    @Test
    void aBaseEndingInAStoppedTrainsJitterStillHasTheNextRunsExtensionCounted() {
        List<TrackPoint> backJitter = path(0, 0, 500, 0, 1000, 0, 1500, 0, 1495, 0);
        List<TrackPoint> sideJitter = path(0, 0, 500, 0, 1000, 0, 1500, 0, 1500, 10);
        List<TrackPoint> onward = path(1000, 0, 1500, 0, 2000, 0, 2500, 0);

        // The base is 1,505 m (1,510 m). The onward run's 20 steps up to 1,500 m are beside the base's steps and its
        // other 1,000 m count: a step is hidden only where both its ends are beside a step that runs nearly the same
        // way, so the base's last step (south by 5 m, or east by 10 m) hides none of the steps past 1,500 m. 2,505 m
        // with the 5 m of backing, 2,510 m with the 10 m sideways.
        assertNear(build(backJitter, onward).get(1).stretches().get(0), 0, 30, 2505.0 / 50 * 1.25 + 60);
        assertNear(build(sideJitter, onward).get(1).stretches().get(0), 0, 30, 2510.0 / 50 * 1.25 + 60);
    }

    @Test
    void aBaseThatTurnsAtItsEndStillHasTheNextRunsExtensionCounted() {
        List<TrackPoint> turns = path(0, 0, 500, 0, 1000, 0, 1500, 0, 1500, 400);
        List<TrackPoint> onward = path(1000, 0, 1500, 0, 2000, 0, 2500, 0);

        // The base is 1,900 m (1,500 m north, then 400 m east). The east leg runs across the onward run, so none of
        // it hides any: the onward run's 20 steps up to 1,500 m are beside the north leg and its other 1,000 m
        // count, 2,900 m in all, the 2,900 m the two cover.
        assertNear(build(turns, onward).get(1).stretches().get(0), 0, 30, 2900.0 / 50 * 1.25 + 60);
    }

    @Test
    void runsThatTouchTheExtentOnlyThroughAnotherRunStillCount() {
        List<TrackPoint> a = path(0, 0, 500, 0, 1000, 0, 1500, 0, 2000, 0);
        List<TrackPoint> b = path(0, 280, 500, 280, 1000, 280, 1500, 280, 2000, 280);
        List<TrackPoint> c = path(0, 560, 500, 560, 1000, 560, 1500, 560, 2000, 560);

        List<LinkMap.Track> map = build(a, c, b);

        // A and C are 560 m apart (B within 300 m of both): over 100 m from each other, so all three runs count in
        // full, 2,000 m each, and so do the connectors of B (to A) and of C (to B), 280 m each, which run across
        // them. 6,560 m at 50 m/s, whatever order the tracks come in. A parallel run 100 to 300 m away counts twice,
        // and the width between them too: the safe direction.
        assertNear(map.get(0).stretches().get(0), 0, 40, 6560.0 / 50 * 1.25 + 60);
        assertNear(map.get(1).stretches().get(0), 0, 40, 6560.0 / 50 * 1.25 + 60);
        assertNear(map.get(2).stretches().get(0), 0, 40, 6560.0 / 50 * 1.25 + 60);
    }

    @Test
    void aDetourOffTheLineAddsItsOwnPath() {
        List<TrackPoint> line = path(0, 0, 500, 0, 1000, 0, 1500, 0, 2000, 0);
        List<TrackPoint> detour = path(800, 0, 800, 600, 1200, 600, 1200, 0);

        // The line's 2,000 m, and the detour's 1,600 m (600 m out, 400 m along, 600 m back): its legs run across the
        // line, so none of them is beside the line's steps.
        assertNear(build(line, detour).get(0).stretches().get(0), 0, 40, 3600.0 / 50 * 1.25 + 60);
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
        // The four runs to the east are one stretch: the first run's 100 m, the other three lie side by side with it
        // and add only the 20 m connector each (20 m apart) to the run before: 160 m at 50 m/s.
        for (int i = 1; i <= 4; i++) {
            assertThat(map.get(i).stretches()).hasSize(1);
            assertNear(map.get(i).stretches().get(0), 0, 10, 160.0 / 50 * 1.25 + 60);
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
    void parallelRunsAt50MetresCountOnceAndAt299MetresTwiceWhichIsTheSafeDirection() {
        List<TrackPoint> a = List.of(at(0, 0, 0, BAD, 50.0), at(1000, 0, 40, BAD, 50.0));

        List<LinkMap.Track> close = build(a, List.of(at(0, 50, 0, BAD, 50.0), at(1000, 50, 40, BAD, 50.0)));
        List<LinkMap.Track> wide = build(a, List.of(at(0, 299, 0, BAD, 50.0), at(1000, 299, 40, BAD, 50.0)));

        // The line, and the 50 m connector across to the run beside it (which runs across, so it counts): 1,050 m.
        assertNear(close.get(0).stretches().get(0), 0, 40, 1050.0 / 50 * 1.25 + 60);
        // 2,299 m: both runs, and the 299 m connector between them.
        assertNear(wide.get(0).stretches().get(0), 0, 40, 2299.0 / 50 * 1.25 + 60);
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

    /** The need of a track's first stretch is the length at 50 m/s: the metres it was measured as. */
    private static void assertMetres(List<LinkMap.Track> map, int track, double metres) {
        assertThat(map.get(track).stretches().get(0).need()).isCloseTo(metres / 50 * 1.25 + 60, within(1e-6));
    }

    /** A track of a single bad point, and a good one far off so that the track is a track. */
    private static List<TrackPoint> lone(double northM) {
        return List.of(at(northM, 0, 0, BAD), at(northM + 5000, 0, 10, GOOD));
    }

    @Test
    void aRunThatCarriesOnPastAnother1300MetresOutIsBridgedFromTheEndWithNothingLost() {
        List<TrackPoint> a = path(0, 0, 500, 0, 1000, 0);
        List<TrackPoint> b = path(1300, 0, 1800, 0, 2300, 0);

        // The 300 m connector from b's start to a's end, and b's own 1,000 m: 0 to 2,300 m.
        assertMetres(build(a, b), 0, 2300);
        assertMetres(build(b, a), 0, 2300);
    }

    @Test
    void lonePointsBeyondARunAreBridgedOneToTheNext() {
        List<TrackPoint> a = path(0, 0, 500, 0, 1000, 0);

        // 0 to 1,600 m: the run's 1,000 m, then 300 m to the point at 1,300 m and 300 m on to the one at 1,600 m.
        assertMetres(build(a, lone(1300), lone(1600)), 0, 1600);
    }

    @Test
    void fiveShortRunsWith290MetreGapsAreMeasuredFromTheFirstToTheLast() {
        List<List<TrackPoint>> runs = new ArrayList<>();
        for (int i = 0; i < 5; i++) {
            runs.add(path(i * 390, 0, i * 390 + 100, 0));
        }

        // Five runs of 100 m and four connectors of 290 m: 0 to 1,660 m.
        assertMetres(LinkStretches.build(runs), 0, 1660);
    }

    @Test
    void tenLonePoints280MetresApartAreMeasuredFromTheFirstToTheLast() {
        List<List<TrackPoint>> points = new ArrayList<>();
        for (int i = 0; i < 10; i++) {
            points.add(lone(i * 280));
        }

        assertMetres(LinkStretches.build(points), 0, 2520);
    }

    @Test
    void twentyDriftingRunsLoseNothingAtTheirCarryOns() {
        List<List<TrackPoint>> runs = new ArrayList<>();
        for (int j = 0; j < 20; j++) {
            runs.add(path(j * 150, 0, j * 150 + 500, 0, j * 150 + 1000, 0, j * 150 + 1500, 0));
        }

        List<LinkMap.Track> map = LinkStretches.build(runs);

        // Each run of 1,500 m starts 150 m after the last: 0 to 4,350 m, every step of the carry-ons counted.
        assertMetres(map, 0, 4350);
    }

    @Test
    void tenShortRunsEndToEndAreOneThousandMetresInEitherOrder() {
        List<List<TrackPoint>> ascending = new ArrayList<>();
        for (int i = 0; i < 10; i++) {
            ascending.add(path(i * 100, 0, i * 100 + 100, 0));
        }
        List<List<TrackPoint>> descending = new ArrayList<>(ascending);
        Collections.reverse(descending);

        assertMetres(LinkStretches.build(ascending), 0, 1000);
        assertMetres(LinkStretches.build(descending), 0, 1000);
    }

    /** A point north and east, in metres, of the place at the latitude and 20 W; one east offset is a straight line. */
    private static TrackPoint atLatitude(double latitude, double northM, double eastM, long t) {
        double lat = latitude + northM / METRES_PER_DEGREE;
        return new TrackPoint(lat, -20.0 + eastM / (METRES_PER_DEGREE * Math.cos(Math.toRadians(latitude))), 0.0, SPEED,
            t, BAD);
    }

    private static List<List<TrackPoint>> pairsBeside(double metres) {
        return List.of(
            List.of(atLatitude(0.5, 0, 0, 0), atLatitude(0.5, 1000, 0, 40)),
            List.of(atLatitude(0.5, 0, metres, 0), atLatitude(0.5, 1000, metres, 40)),
            List.of(atLatitude(50.0, 0, 0, 0), atLatitude(50.0, 1000, 0, 40)),
            List.of(atLatitude(50.0, 0, metres, 0), atLatitude(50.0, 1000, metres, 40)));
    }

    @Test
    void runs95MetresApartCountOnceAndRuns105CountTwiceAtAnyLatitudeWhateverTheMeanOfAllTheTracks() {
        List<LinkMap.Track> near = LinkStretches.build(pairsBeside(95));
        List<LinkMap.Track> wide = LinkStretches.build(pairsBeside(105));

        // The pair at 50 N is 40 percent wider in the grid (centred on the mean latitude), and the pair at 0.5 N
        // narrower: both are told apart by their own latitude. Once: the line and the connector across (95 m), twice:
        // both runs and the connector (105 m).
        assertNear(near.get(0).stretches().get(0), 0, 40, 1095.0 / 50 * 1.25 + 60);
        assertNear(near.get(2).stretches().get(0), 0, 40, 1095.0 / 50 * 1.25 + 60);
        assertNear(wide.get(0).stretches().get(0), 0, 40, 2105.0 / 50 * 1.25 + 60);
        assertNear(wide.get(2).stretches().get(0), 0, 40, 2105.0 / 50 * 1.25 + 60);
    }

    @Test
    void runs99MetresApartAt50NorthAreBesideEachOtherWhereverTheyFallInTheSearchGrid() {
        // A long track at 0.5 N pulls the mean latitude down to 15 N, where a grid metre at 50 N is 1.5 true metres:
        // 99 m apart there reads as 149 m, beyond the 125 m of the cover distance and a step. A hundred pairs, 1,013 m
        // apart, fall at a hundred places against the grid's cells; each must still count once.
        List<List<TrackPoint>> tracks = new ArrayList<>();
        List<TrackPoint> filler = new ArrayList<>();
        for (int i = 0; i < 1000; i++) {
            filler.add(new TrackPoint(0.5 + i * 0.0001, -20.0, 0.0, SPEED, i * 10L, GOOD));
        }
        tracks.add(filler);
        for (int pair = 0; pair < 100; pair++) {
            double east = pair * 1013.0;
            tracks.add(List.of(atLatitude(50.0, 0, east, 0), atLatitude(50.0, 1000, east, 40)));
            tracks.add(List.of(atLatitude(50.0, 0, east + 99, 0), atLatitude(50.0, 1000, east + 99, 40)));
        }

        List<LinkMap.Track> map = LinkStretches.build(tracks);

        for (int pair = 0; pair < 100; pair++) {
            assertNear(map.get(1 + 2 * pair).stretches().get(0), 0, 40, 1099.0 / 50 * 1.25 + 60);
        }
    }

    /** Like {@link #assertMetres}, for positions given east and north: flat distances differ a few parts in 10^9. */
    private static void assertMetresNear(List<LinkMap.Track> map, int track, double metres) {
        assertThat(map.get(track).stretches().get(0).need()).isCloseTo(metres / 50 * 1.25 + 60, within(1e-3));
    }

    /** The distance between two points, flat around the second. */
    private static double metres(TrackPoint from, TrackPoint to) {
        double north = Math.toRadians(to.latitude() - from.latitude()) * 6_371_000;
        double east = Math.toRadians(to.longitude() - from.longitude()) * 6_371_000
            * Math.cos(Math.toRadians(to.latitude()));
        return Math.hypot(east, north);
    }

    /** A run of points from a place north, of a length, one every so many metres, a set distance east. */
    private static List<TrackPoint> run(double from, double length, double spacing, double east) {
        List<TrackPoint> points = new ArrayList<>();
        int parts = Math.max(1, (int) Math.ceil(length / spacing));
        for (int i = 0; i <= parts; i++) {
            points.add(at(from + length * i / parts, east, i * 10L, BAD));
        }
        return points;
    }

    @Test
    void aSidewaysLastFixDoesNotHideTheRunThatCarriesOnPastIt() {
        for (int sideways : new int[] {20, 40, 80}) {
            List<TrackPoint> a = path(0, 0, 1000, 0, 2000, 0, 2000, sideways);
            List<TrackPoint> c = path(2000, 0, 2300, 0, 2600, 0);

            // The fix across the line is a piece that runs across it, so it hides none of the run on to 2,600 m:
            // 2,000 m, the sideways metres, and the run's 600 m.
            assertMetres(build(a, c), 0, 2600 + sideways);
        }
    }

    @Test
    void aLonePointAndARunBesideTheLineAreBridgedAndNeverLeftShort() {
        List<TrackPoint> a = run(1000, 2000, 500, 0);
        List<TrackPoint> c = run(0, 880, 440, -15);
        List<TrackPoint> lone = List.of(at(999, -30, 0, BAD), at(100_998, -30, 1000, GOOD));

        // Without the lone point: the line's 2,000 m, the run's 880 m, and the connector from the run's end to the
        // line's start, 120 m north and 15 m east.
        assertMetresNear(build(a, c), 0, 2000 + 880 + Math.hypot(120, 15));
        // With it: the connector of the point (30.02 m, across the line) and the run's, from its end to that
        // connector's nearest point. The truth, 3,000 m, is never undercut.
        double toConnector = distanceToSegment(880, -15, 999, -30, 1000, 0);
        assertMetresNear(build(a, lone, c), 0, 2000 + Math.hypot(1, 30) + 880 + toConnector);
    }

    /** Metres from the point (n, e) to the segment (n1, e1) to (n2, e2), in a flat plane. */
    private static double distanceToSegment(double n, double e, double n1, double e1, double n2, double e2) {
        double along = Math.max(0, Math.min(1, ((n - n1) * (n2 - n1) + (e - e1) * (e2 - e1))
            / ((n2 - n1) * (n2 - n1) + (e2 - e1) * (e2 - e1))));
        return Math.hypot(n - (n1 + along * (n2 - n1)), e - (e1 + along * (e2 - e1)));
    }

    @Test
    void aCarryOnStepThatStartsBesideTheEndOfAnotherIsCountedWhole() {
        List<TrackPoint> a = path(0, 0, 500, 0, 1000, 0);
        List<TrackPoint> b = path(987.5, 0, 1097.5, 0);

        // The run's first step, 987.5 m to 1,012.5 m, starts beside the first run's last step but ends past it: it
        // counts whole, 12.5 m of it twice. 1,000 m and 110 m, not the 1,097.5 m between the two ends.
        assertMetres(build(a, b), 0, 1110);
    }

    @Test
    void fiveRunsEachCarryingOnFromTheLastAreOverstatedByAStepAtEachJunctionAndNoMore() {
        List<List<TrackPoint>> runs = new ArrayList<>();
        for (int i = 0; i < 5; i++) {
            runs.add(path(i * 187.5, 0, i * 187.5 + 200, 0));
        }

        // The line from 0 m to 950 m, five runs of 200 m, each starting 12.5 m before the last ends: the junction
        // step counts whole, 12.5 m twice, at each of the four junctions.
        assertMetres(LinkStretches.build(runs), 0, 1000);
    }

    @Test
    void aSecondJourneyOverTheSameBendIsHiddenWhole() {
        List<TrackPoint> first = path(0, 0, 1000, 0, 1000, 500);
        List<TrackPoint> second = path(0, 0, 1000, 0, 1000, 500);

        // 1,000 m north and 500 m east: the second journey's steps, across the corner too, are each beside a step of
        // the first running the same way.
        assertMetres(build(first, second), 0, 1500);
    }

    @Test
    void aShortRunCrossingALongOneAtItsMiddleIsConnectedFromItsNearestPointNotItsEnd() {
        List<TrackPoint> eastWest = path(0, -1500, 0, 0, 0, 1500);
        List<TrackPoint> northSouth = path(-1000, 0, 1000, 0);

        // Its points are 1,000 m from the line, but its steps cross it: the connector is nothing and the two lines'
        // 3,000 m and 2,000 m are all there is, 5,000 m, not the 5,700 m a connector from its end gives.
        assertMetres(build(eastWest, northSouth), 0, 5000);
        assertMetres(build(northSouth, eastWest), 0, 5000);
    }

    /** A point round a bend of the radius: {@code angle} radians along, heading north to begin with. */
    private static TrackPoint onCurve(double radius, double angle, long t) {
        return at(radius * Math.sin(angle), radius * (1 - Math.cos(angle)), t, BAD);
    }

    @Test
    void runsAreTakenInAlongTheirJoinsNotInTheOrderOfTheTracks() {
        double radius = 400;
        List<TrackPoint> a = new ArrayList<>();
        for (int i = 0; i <= 40; i++) {
            a.add(onCurve(radius, Math.PI / 2 * i / 40 * 0.9, i * 5L));
        }
        List<TrackPoint> b = new ArrayList<>();
        for (int i = 0; i <= 20; i++) {
            b.add(onCurve(radius, Math.PI / 2 * 0.9 + Math.PI / 2 * i / 40 * 0.6, i * 5L));
        }
        List<TrackPoint> c = new ArrayList<>();
        for (int i = 0; i <= 20; i++) {
            c.add(onCurve(radius, Math.PI / 2 * 1.2 + 0.4 + Math.PI / 2 * i / 40 * 0.8, i * 5L));
        }

        // Listed A, C, B. A is the longest; B carries on from its end and C lies 160 m beyond B's, joined to B and not
        // to A. Taken in A, B, C: the three arcs as polylines and the 160 m between B's end and C's start. (Taken in
        // the order listed, C would be bridged to A's end across B's length, and B hidden beside both: 1,154.35 m.)
        double expected = 0;
        for (List<TrackPoint> arc : List.of(a, b, c)) {
            for (int i = 1; i < arc.size(); i++) {
                expected += metres(arc.get(i - 1), arc.get(i));
            }
        }
        expected += metres(b.get(b.size() - 1), c.get(0));
        assertMetresNear(build(a, c, b), 0, expected);
        assertThat(expected).isBetween(1164.2, 1164.21);
    }

    @Test
    void aConnectorNeverHidesTheRealPathOfARunThatBowsAcrossTheGapItBridges() {
        List<TrackPoint> a = path(-2000, 0, -1000, 0, 0, 0);
        List<TrackPoint> b = path(290, 0, 1000, 0);
        List<TrackPoint> c = path(0, 0, 145, 95, 290, 0);

        // The line 2,000 m, the bow 2 x hypot(145, 95) = 346.70 m, and the run on from 290 m, 710 m: 3,056.70 m,
        // whichever order the tracks are listed in (the bow, not a straight 290 m link, is the ground between).
        double expected = 2000 + 2 * Math.hypot(145, 95) + 710;
        assertMetresNear(build(a, b, c), 0, expected);
        assertMetresNear(build(a, c, b), 0, expected);
    }

    /** A run of the length through the point, {@code degrees} east of north. */
    private static List<TrackPoint> angled(double centreNorth, double degrees, double half) {
        double radians = Math.toRadians(degrees);
        return List.of(at(centreNorth - half * Math.cos(radians), -half * Math.sin(radians), 0, BAD),
            at(centreNorth + half * Math.cos(radians), half * Math.sin(radians), 20, BAD));
    }

    @Test
    void aRunCrossingAnotherAt44DegreesSharesGroundOnceAndAt46DegreesIsCountedInFull() {
        List<TrackPoint> line = path(0, 0, 1000, 0, 2000, 0);

        // A 1,000 m run through the middle of the 2,000 m line. At 44 degrees its steps within 100 m of the line and
        // nearly parallel to it hide: 10 steps (250 m) from -125 m to 125 m about the crossing, so 750 m count, 2,750
        // m in all. At 46 degrees none are parallel enough: 1,000 m and 2,000 m, 3,000 m.
        assertMetresNear(build(line, angled(1000, 44, 500)), 0, 2750);
        assertMetresNear(build(line, angled(1000, 46, 500)), 0, 3000);
    }

    @Test
    void aRunsBridgeReachesAStretch380MetresAwayThatOnlyAnotherRunTouches() {
        List<TrackPoint> line = path(0, 0, 500, 0, 1000, 0);
        List<TrackPoint> beside = path(0, 90, 1000, 90);
        List<TrackPoint> far = path(400, 380, 600, 380);

        // The run 90 m beside the line is hidden by it (and costs its 90 m connector); the one 290 m beyond that is
        // 380 m from the line, past a 300 m reach but within 500 m: its 380 m connector and its 200 m count.
        assertMetresNear(build(line, beside, far), 0, 1000 + 90 + 380 + 200);
    }

    @Test
    void aShortRunCrossingALongOneBetweenItsPointsIsConnectedAtTheCrossingNotAtItsNearestPoint() {
        List<TrackPoint> eastWest = List.of(at(0, -2500, 0, BAD), at(0, 0, 20, BAD), at(0, 2500, 40, BAD));
        List<TrackPoint> northSouth = List.of(at(-1500, 0, 0, BAD), at(-400, 0, 20, BAD), at(400, 0, 40, BAD));

        // The run's points are 1,500 m, 400 m and 400 m from the line; it crosses between the second and the third.
        // The step ends round its best point include the crossing: no connector. 5,000 m and 1,900 m.
        assertMetresNear(build(eastWest, northSouth), 0, 6900);
    }

    @Test
    void manyScatteredRunsAroundALineAreNeverMeasuredShorterThanTheirFarthestPoints() {
        Random random = new Random(42);
        int beyondTheLine = 0;
        for (int scenario = 0; scenario < 400; scenario++) {
            List<List<TrackPoint>> tracks = new ArrayList<>();
            List<double[]> places = new ArrayList<>();
            tracks.add(List.of(at(0, 0, 0, BAD), at(1000, 0, 20, BAD)));
            int others = 2 + random.nextInt(3);
            for (int k = 0; k < others; k++) {
                int points = 1 + random.nextInt(3);
                double north = 600 + random.nextInt(1200);
                double east = random.nextInt(240) - 120;
                List<TrackPoint> run = new ArrayList<>();
                for (int i = 0; i < points; i++) {
                    double[] place = {north + i * (20 + random.nextInt(250)), east + random.nextInt(120) - 60};
                    places.add(place);
                    run.add(at(place[0], place[1], i * 10L, BAD));
                }
                if (points == 1) {
                    run.add(at(north + 90_000, east, 1000, GOOD));
                }
                tracks.add(run);
            }
            places.add(new double[] {0, 0});
            places.add(new double[] {1000, 0});

            // The runs that share the line's stretch (they share its need) all lie in it: it is at least as long as
            // the distance between its two farthest points, whatever the order in which the runs are counted.
            List<LinkMap.Track> map = LinkStretches.build(tracks);
            double need = map.get(0).stretches().get(0).need();
            double farthest = 0;
            for (double[] one : places) {
                for (double[] other : places) {
                    farthest = Math.max(farthest, Math.hypot(one[0] - other[0], one[1] - other[1]));
                }
            }
            boolean allMerged = true;
            for (LinkMap.Track track : map) {
                allMerged &= track.stretches().size() == 1 && track.stretches().get(0).need() == need;
            }
            if (allMerged) {
                assertThat((need - 60) / 1.25 * 50).isGreaterThanOrEqualTo(farthest - 1e-6);
                beyondTheLine += farthest > 1000 ? 1 : 0;
            }
        }
        // Enough scenarios were merged into one stretch reaching beyond the line for the check to have teeth.
        assertThat(beyondTheLine).isGreaterThan(50);
    }

    @Test
    void runsWhoseHiddenStepsLeaveTheCoverShortAreNeverMeasuredUnderTheirFarthestPoints() {
        // The cover of these three runs is 200 m (the two short ones are beside the long one and their connectors
        // are nothing), yet their ends (0, -99) and (200, 99) are hypot(200, 198) = 281.42 m apart.
        List<TrackPoint> long200 = List.of(at(0, 0, 0, BAD, 5.0), at(200, 0, 10, BAD, 5.0));
        List<TrackPoint> left = List.of(at(100, 0, 0, BAD, 5.0), at(0, -99, 10, BAD, 5.0));
        List<TrackPoint> right = List.of(at(100, 0, 0, BAD, 5.0), at(200, 99, 10, BAD, 5.0));

        List<LinkMap.Track> map = build(long200, left, right);

        // 281.42 m at 5 m/s is 56.28 s: 56.28 x 1.25 + 60 = 130.36, not the 200 m of 110.
        double need = Math.hypot(200, 198) / 5 * 1.25 + 60;
        for (LinkMap.Track track : map) {
            assertNear(track.stretches().get(0), 0, 10, need);
        }
    }

    @Test
    void aBentRunLongerThanItsFarthestPointsKeepsItsOwnLength() {
        List<TrackPoint> bent = List.of(at(0, 0, 0, BAD), at(1000, 0, 20, BAD), at(1000, 1000, 40, BAD));

        // 2,000 m along the bend at 50 m/s, not the 1,414 m between its ends: 40 s, 110.
        assertNear(build(bent).get(0).stretches().get(0), 0, 40, 110);
    }

    @Test
    void collinearRepeatedAndSinglePointsHaveTheirOwnDiameter() {
        List<TrackPoint> line = List.of(at(0, 0, 0, BAD), at(0, 500, 10, BAD), at(0, 1000, 20, BAD),
            at(0, 1500, 30, BAD));

        // Collinear, and repeated by a second track: 1,500 m at 50 m/s is 30 s, 97.5; a lone point has none: 60.
        assertNear(build(line, line).get(0).stretches().get(0), 0, 30, 97.5);
        assertNear(build(List.of(at(0, 0, 0, BAD), at(5000, 0, 10, GOOD))).get(0).stretches().get(0), 0, 0, 60);
    }

    @Test
    void theHullKeepsOnlyTheCornersOfTheConvexOutline() {
        double[] a = {0, 0};
        double[] b = {4, 0};
        double[] c = {4, 4};
        double[] d = {0, 4};

        assertThat(LinkStretches.hull(List.of(new double[] {2, 2}, c, a, new double[] {2, 0}, d, b, a)))
            .containsExactly(a, b, c, d);
        assertThat(LinkStretches.hull(List.of(a, new double[] {1, 1}, new double[] {2, 2}, new double[] {3, 3})))
            .containsExactly(a, new double[] {3, 3});
        assertThat(LinkStretches.hull(List.of(a, a, a))).hasSize(2).allMatch(p -> p[0] == 0 && p[1] == 0);
        assertThat(LinkStretches.hull(List.of(a))).containsExactly(a);
        assertThat(LinkStretches.hull(List.of(b, a))).containsExactly(a, b);
    }

    @Test
    void manyTightRunsAreNeverMeasuredShorterThanTheirFarthestPoints() {
        Random random = new Random(7);
        int checked = 0;
        for (int scenario = 0; scenario < 400; scenario++) {
            List<List<TrackPoint>> tracks = new ArrayList<>();
            List<double[]> places = new ArrayList<>();
            for (int k = 0; k < 3; k++) {
                double[] first = {random.nextInt(300), random.nextInt(300)};
                double[] second = {random.nextInt(300), random.nextInt(300)};
                places.add(first);
                places.add(second);
                tracks.add(List.of(at(first[0], first[1], 0, BAD, 5.0), at(second[0], second[1], 10, BAD, 5.0)));
            }
            List<LinkMap.Track> map = LinkStretches.build(tracks);
            double farthest = 0;
            for (double[] one : places) {
                for (double[] other : places) {
                    farthest = Math.max(farthest, Math.hypot(one[0] - other[0], one[1] - other[1]));
                }
            }
            double need = map.get(0).stretches().get(0).need();
            boolean oneStretch = map.stream().allMatch(t -> t.stretches().size() == 1
                && t.stretches().get(0).need() == need);
            if (oneStretch) {
                checked++;
                assertThat((need - 60) / 1.25 * 5).isGreaterThanOrEqualTo(farthest - 1e-3);
            }
        }
        assertThat(checked).isGreaterThan(300);
    }

    /** Like {@link #assertMetresNear}, for a figure that holds to within {@code tolerance} metres. */
    private static void assertMetresAbout(List<LinkMap.Track> map, int track, double metres, double tolerance) {
        assertThat((map.get(track).stretches().get(0).need() - 60) / 1.25 * 50)
            .isCloseTo(metres, within(tolerance));
    }

    @Test
    void aRunThatBridgesTwoFarOnesIsTakenInFirstWhateverTheOrderOfTheTracks() {
        for (int k = 0; k < 40; k++) {
            assertBridgeWhereverItFalls(k);
        }
    }

    private void assertBridgeWhereverItFalls(int k) {
        List<TrackPoint> line = pathShifted(k, 0, 0, 0, 3000);
        List<TrackPoint> across = pathShifted(k, 700, 1500, -700, 1500);
        List<TrackPoint> beyond = pathShifted(k, 600, 1700, 600, 2500);
        List<TrackPoint> further = pathShifted(k, 600, 2700, 600, 2900);

        // The run across crosses the line (the ends of both others are 600 m or 700 m from it), so it is taken in
        // first: the line 3,000 m, the run across 1,400 m, then the 200 m from its end to the next run, which is
        // 800 m, and so on: 5,400 m, and 200 m + 200 m more for the one beyond that. Never the 5,200 m of a run
        // taken in first with no way back to the line.
        assertMetresNear(build(line, across, beyond), 0, 5400);
        assertMetresNear(build(line, beyond, across), 0, 5400);
        assertMetresNear(build(line, across, beyond, further), 0, 5800);
        assertMetresNear(build(line, beyond, further, across), 0, 5800);
    }

    @Test
    void aBridgeJustWithin600MetresOfTheLineIsTakenInBeforeTheRunsBeyondIt() {
        List<TrackPoint> line = path(0, 0, 0, 3000);
        List<TrackPoint> across = path(600, 1500, -600, 1500);
        List<TrackPoint> beyond = path(600, 1700, 600, 2500);

        // Line 3,000 m, the run across 1,200 m, the 200 m from its end to the run beyond and its 800 m: 5,200 m.
        assertMetresNear(build(line, beyond, across), 0, 5200);
        assertMetresNear(build(line, across, beyond), 0, 5200);
    }

    @Test
    void aRunOnAnEarlierConnectorLineIsCountedInFullAndItsOwnConnectorIsNothing() {
        List<TrackPoint> line = path(0, 0, 0, 2000);
        List<TrackPoint> up = path(80, 1000, 1080, 1000);
        List<TrackPoint> forward = path(10, 1000, 60, 1000);
        List<TrackPoint> backward = path(60, 1000, 10, 1000);

        // The run up starts 80 m off the line: its connector (80 m) runs along the line of the 50 m run, which is
        // not hidden by it, and is joined to it by a connector of nothing: 2,000 + 80 + 1,000 + 50 = 3,130 m,
        // whichever way the short run is read.
        assertMetresNear(build(line, up, forward), 0, 3130);
        assertMetresNear(build(line, up, backward), 0, 3130);
    }

    @Test
    void aConnectorBesideAnEarlierConnectorIsHiddenAndRunsAreTakenInByTheirNearerEndFirstByIdWithin100Metres() {
        List<TrackPoint> line = path(0, 0, 0, 2000);
        List<TrackPoint> up = path(99, 1000, 1099, 1000);
        List<TrackPoint> upBackwards = path(1099, 1000, 99, 1000);
        List<TrackPoint> beside = path(90, 1095, 90, 1595);

        // The run up (99 m off the line) is taken in first, though the run beside is nearer (90 m): the first by id
        // that ends within 100 m. Its connector counts (99 m), the run beside the line is hidden by the line, and
        // its connector, 95 m beside the earlier one and running the same way, is hidden by that: 2,000 + 99 +
        // 1,000 = 3,099 m. Reading the run up from its other end changes nothing.
        assertMetresNear(build(line, up, beside), 0, 3099);
        assertMetresNear(build(line, upBackwards, beside), 0, 3099);
    }

    @Test
    void aBridgingStepEndFarFromEveryPointOfARunIsFoundAndTheNearestPointWinsWhenOneIsWithin500Metres() {
        for (int k = 0; k < 40; k++) {
            assertCrossingWhereverItFalls(k);
        }
    }

    private void assertCrossingWhereverItFalls(int k) {
        List<TrackPoint> line = pathShifted(k, 0, -1000, 0, 4000);
        List<TrackPoint> far = pathShifted(k, 600, 1500, 1200, 2500, -700, 2600);
        List<TrackPoint> near = pathShifted(k, 450, 1500, 1200, 2500, -700, 2600);

        // The run's points are all over 500 m from the line, but its second segment crosses it: the connector is
        // from the step end nearest the crossing (7.14 m off it), not from a point (600 m). 5,000 m and 3,068.82 m.
        assertMetresAbout(build(line, far), 0, 5000 + Math.hypot(600, 1000) + Math.hypot(1900, 100) + 7.14, 0.5);
        // Its first point is 450 m from the line, within 500 m: the connector is from there, 450 m, and the crossing
        // further on is not looked for. 5,000 m, 3,152.63 m and 450 m.
        assertMetresAbout(build(line, near), 0, 5000 + Math.hypot(750, 1000) + Math.hypot(1900, 100) + 450, 0.5);
    }

    @Test
    void parallelRunsExactly100MetresApartCountOnceAndAt101TwiceWhichPinsTheCoverDistance() {
        List<TrackPoint> line = List.of(at(0, 0, 0, BAD), at(1000, 0, 40, BAD));

        // The run 100 m beside the line is within the cover distance, so it is hidden: the line's 1,000 m and the
        // 100 m connector across to it, 1,100 m. At 101 m it is not: 1,000 m, 1,000 m and a 101 m connector.
        assertMetresNear(build(line, List.of(at(0, 100, 0, BAD), at(1000, 100, 40, BAD))), 0, 1100);
        assertMetresNear(build(line, List.of(at(0, 101, 0, BAD), at(1000, 101, 40, BAD))), 0, 2101);
    }

    @Test
    void theRunWithTheNearestStepEndIsTakenInFirstEvenWhenAnotherHasANearerFirstPoint() {
        for (int k = 0; k < 40; k++) {
            // The line runs south, so the last piece added to the search box is at its south end.
            List<TrackPoint> line = pathShifted(k, 3000, 0, 0, 0);
            List<TrackPoint> across = pathShifted(k, 1500, -700, 1500, 700);
            List<TrackPoint> beside = pathShifted(k, 1380, 250, 1380, 900);

            // No run ends within 100 m of the line. The run across has no point within 500 m of it, but a step end
            // on it (0 m), so it is taken in first: 3,000 m and 1,400 m, then the run beside it, 120 m from the
            // run across and not 250 m from the line, whose connector is 120 m: 3,000 + 1,400 + 120 + 650 = 5,170 m.
            // Taken in first, the run beside would be bridged to the line (250 m): 5,300 m.
            assertMetresNear(build(line, beside, across), 0, 5170);
            assertMetresNear(build(line, across, beside), 0, 5170);
        }
    }

    @Test
    void theNearestApproachOfARunDecidesWhichIsTakenInFirstWhetherItIsAtTheFirstPointOrTheLast() {
        for (int k = 0; k < 40; k++) {
            List<TrackPoint> line = pathShifted(k, 0, 0, 0, 3000);
            List<TrackPoint> other = pathShifted(k, 203, 1150, 203, 1750);
            List<TrackPoint> awayFromIt = pathShifted(k, 200, 1000, 705, 1000);
            List<TrackPoint> towardIt = pathShifted(k, 705, 1000, 200, 1000);

            // No run ends within 100 m of the line: the run that starts (or ends) 200 m from it is nearer than the
            // other (203 m), so it is taken in first, and the other is bridged to it, 150 m, not to the line (203 m):
            // 3,000 + 200 + 505 + 150 + 600 = 4,455 m. Taken in the other order it would be 4,458 m. The nearest
            // point is the first point or the last, never a step end (the next is 25 m further, or 5 m further for
            // the last step end of a run 505 m long, whose step ends fall at 5 m past each 25 m).
            assertMetresNear(build(line, other, awayFromIt), 0, 4455);
            assertMetresNear(build(line, other, towardIt), 0, 4455);
        }
    }

    @Test
    void aRunNearestToTheLineAtAStepEndFarBeyondItsFirstOnesIsFoundWhereverItIs() {
        for (int k = 0; k < 40; k++) {
            List<TrackPoint> line = pathShifted(k, 0, 0, 0, 3000);
            List<TrackPoint> crossing = pathShifted(k, 150, 1000, -150, 1000);
            List<TrackPoint> doubling = pathShifted(k, 200, 1030, 50, 1030, 200, 1030);

            // The run across the line has a step end on it (0 m) after step ends at 125 m and 100 m; the run that
            // goes down to 50 m and back has 50 m. The first is taken in first, though the second is listed first:
            // 3,000 m, 300 m, and then 100 m of the second (50 m of each end, the rest beside the first run, its
            // connector hidden by the line): 3,400 m, not the 3,550 m of the second taken in first.
            assertMetresNear(build(line, crossing, doubling), 0, 3400);
            assertMetresNear(build(line, doubling, crossing), 0, 3400);
        }
    }

    @Test
    void theRunNearestAtAStepEndIsTakenInBeforeOneWhoseEndsAreNearerButWhichIsFartherAtItsNearestEnd() {
        for (int k = 0; k < 40; k++) {
            List<TrackPoint> line = pathShifted(k, 0, 0, 0, 3000);
            List<TrackPoint> dips = pathShifted(k, 300, 1000, 200, 1100, 300, 1200);
            List<TrackPoint> beyond = pathShifted(k, 260, 1350, 260, 1950);

            // Neither run has a point within 100 m of the line, and the run beyond has the nearer end (260 m, not
            // 300 m); but the run that dips to 200 m is nearer by a step end, so it is taken in first: the reach
            // of the pick is more than the 125 m of a run ending nearly beside the line. 3,000 m, the dip's 2 x
            // hypot(100, 100), a 200 m connector, the run beyond's 600 m and its 155.24 m connector to the dip.
            double expected = 3000 + 2 * Math.hypot(100, 100) + 200 + 600 + Math.hypot(40, 150);
            assertMetresNear(build(line, beyond, dips), 0, expected);
            assertMetresNear(build(line, dips, beyond), 0, expected);
        }
    }

    @Test
    void aRunNearestAtAStepEndBetween300And500MetresIsStillTakenInFirst() {
        for (int k = 0; k < 40; k++) {
            List<TrackPoint> line = pathShifted(k, 0, 0, 0, 3000);
            List<TrackPoint> dips = pathShifted(k, 395, 1000, 295, 1100, 395, 1200);
            List<TrackPoint> beyond = pathShifted(k, 350, 1350, 350, 1950);

            // The run beyond has the nearer end (350 m, not 395 m); the dip is nearer by a step end (301.07 m, its
            // point at 295 m falling between two step ends), more than the 300 m the runs merge within but less
            // than the 500 m reach of the pick: it is taken in first. 3,000 m, a 295 m connector, the dip's
            // 2 x hypot(100, 100), the run beyond's 600 m and its connector to the dip, hypot(45, 150) = 156.60 m:
            // 4,334.45 m. Taken in the other order it would be 4,389.45 m.
            double expected = 3000 + 295 + 2 * Math.hypot(100, 100) + Math.hypot(45, 150) + 600;
            assertMetresNear(build(line, beyond, dips), 0, expected);
            assertMetresNear(build(line, dips, beyond), 0, expected);
        }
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
        // run's 2,000 m and the 290 m connector to the point, at 50 m/s: 45.8 s, not the track's 55 s (128.75).
        assertStretch(map.get(0).stretches().get(0), 0, 40, 117.25);
        assertStretch(map.get(1).stretches().get(0), 10, 40, 117.25);
        assertStretch(map.get(2).stretches().get(0), 0, 0, 117.25);
    }

    /** A track that waits at the 500 m mark with a bad link for 1,790 s, one point every 10 s. */
    private static List<TrackPoint> standing() {
        List<TrackPoint> points = new ArrayList<>();
        points.add(pt(0, 0, GOOD));
        for (long t = 10; t <= 1800; t += 10) {
            points.add(pt(500, t, BAD));
        }
        points.add(pt(0, 1810, GOOD));
        return points;
    }

    @Test
    void aTrackThatStoodStillInsideTheRunLeavesTheCrossingOfTheOneThatWentThrough() {
        List<TrackPoint> through = line(GOOD, BAD, BAD, BAD, BAD, GOOD);
        List<TrackPoint> stood = standing();

        List<LinkMap.Track> map = build(through, stood);

        // The track that went through took 50 s from the point before the run to the one after: 50 x 1.25 + 60. The
        // other stood in the run, so its stretch is 1,000 s long in its own seconds, but the crossing is the 50.
        LinkMap.Stretch stretch = map.get(0).stretches().get(0);
        assertThat(stretch.durationS()).isCloseTo(50, within(TOLERANCE));
        assertThat(stretch.need()).isCloseTo(122.5, within(TOLERANCE));
        assertThat(map.get(1).stretches().get(0).durationS()).isCloseTo(50, within(TOLERANCE));
        assertThat(map.get(1).stretches().get(0).need()).isCloseTo(122.5, within(TOLERANCE));
        assertThat(map.get(1).stretches()).hasSize(1);
        assertThat(map.get(1).stretches().get(0).from()).isEqualTo(10L);
        assertThat(map.get(1).stretches().get(0).to()).isEqualTo(1800L);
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
