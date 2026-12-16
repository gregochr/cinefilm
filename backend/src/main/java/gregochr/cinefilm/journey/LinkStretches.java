package gregochr.cinefilm.journey;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.BitSet;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.SortedSet;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.function.Consumer;
import java.util.function.DoubleUnaryOperator;
import java.util.function.LongConsumer;

/**
 * Decision 6 of the train look-ahead plan, from tracks alone (no database, no clock).
 *
 * <p>A stretch is a run of bad points along a track, with at most one good or unknown point between two bad ones;
 * a gap between points too long for a track segment (see {@link TrackPoint#joins}) ends a run. Runs of any tracks
 * whose segments come within {@value #OVERLAP_M} m of each other (0 where they cross) are merged. A track lies
 * on the merged extent where its points are within {@value #OVERLAP_M} m of it, and where a joined segment, whose
 * two points are not, passes
 * within {@value #OVERLAP_M} m of it (a crossing: its entry and exit are interpolated along the segment by
 * distance, for the map only).
 *
 * <p>Duration is the longest any track took through the whole extent, from the joined point just before its run on
 * the extent to the joined point just after it (a crossing: the two points of its segments). A track went through
 * the whole extent only when it has such points and its path between them comes within {@value #OVERLAP_M} m of
 * every point of the extent. With no such track, it is the length of the whole merged extent (a sampled cover of
 * its runs' own paths, see {@link #extentLength}) at the slowest speed of {@value #MIN_MOVING_MPS} m/s or more
 * recorded at its points; with no such speed the stretch is left out. Need is the duration x {@value #GROWTH} +
 * {@value #MARGIN_S} s.
 *
 * <p>Every "within {@value #OVERLAP_M} m" question goes through a grid of cells over a flat projection, so the work
 * grows with the points near a stretch, not with all points times all stretches. The grid only finds candidates; the
 * answer is the exact distance, flat around the point asked about.
 */
final class LinkStretches {

    /** Runs closer than this, in metres, are one stretch; a track point this close to the extent is on it. */
    static final double OVERLAP_M = 300;
    /** The lowest speed, in metres per second, that counts as moving. */
    static final double MIN_MOVING_MPS = 5;
    static final double GROWTH = 1.25;
    static final long MARGIN_S = 60;

    private static final double EARTH_RADIUS_M = 6_371_000;
    /** Absorbs floating-point error so a distance of exactly {@link #OVERLAP_M} counts as within it. */
    private static final double EPSILON_M = 1e-6;
    private static final double LIMIT_M = OVERLAP_M + EPSILON_M;
    private static final double CELL_M = 400;
    /** The length of a step of the cover, in metres, and the distance within which a counted step hides another. */
    private static final double STEP_M = 25;
    private static final double COVER_M = 100;
    private static final double COVER_CELL_M = 2 * COVER_M;
    /** A step's projection may fall this far, in metres, outside the step it is beside (the lines are only flat). */
    private static final double ALONG_TOLERANCE_M = 0.01;
    /** A piece covers a step only when the two are within 45 degrees of parallel: |cos| at least this. */
    private static final double PARALLEL = Math.sqrt(0.5);
    /** How far from a run a counted piece is looked for to join it by a connector. */
    private static final double CONNECT_M = OVERLAP_M + 2 * COVER_M;
    /** Steps of the searches along a segment (a third is lost per ternary step, a half per bisection). */
    private static final int SEARCH_STEPS = 60;
    private static final double SECONDS_EPSILON = 1e-6;
    /** The most, in metres, between the samples that check a run's segment is covered by a track's path. */
    private static final double SAMPLE_M = 25;
    private static final BitSet NO_POINTS = new BitSet();

    private record Bad(int track, int first, int last) {
    }

    /**
     * A run of a track on a merged extent: points {@code first} to {@code last}; a crossing is the joined segments
     * from point {@code first} to point {@code last}, none of whose points is on the extent. {@code from} and
     * {@code to} are the seconds of the stretch on the track.
     */
    private record Run(int track, int first, int last, boolean crossing, long from, long to) {
    }

    /**
     * One passage of a track past a merged extent: the points {@code from} to {@code to}, the window of its path,
     * from the first run of the track in a joined section to the last (see {@code passagesOf}).
     */
    private record Passage(int track, int from, int to) {
    }

    /** A growing list of ints. */
    private static final class IntList {
        private int[] values = new int[4];
        private int size;

        void add(int value) {
            if (size == values.length) {
                values = Arrays.copyOf(values, size * 2);
            }
            values[size++] = value;
        }
    }

    /** A cell of the grid: the elements that touch it. */
    private static final class Cell {
        private final IntList ids = new IntList();
        /** While merging: every run with an element here was found in one group, of which {@code anchor} is one. */
        private boolean uniform;
        private int anchor;
        /** After merging: the one merged stretch every element here belongs to, or -1 when there are several. */
        private int comp = -1;
    }

    private final List<List<TrackPoint>> tracks;
    private final double[][] x;
    private final double[][] y;
    private final double[][] cos;
    /** The joined section of each point of each track: one more at each link too long to join. */
    private final int[][] section;
    private final double margin;
    private final double scale;
    private final double cosRef;
    private final List<Bad> bad = new ArrayList<>();
    /** Elements of the bad runs: {track, point a, point b, bad run}; a single-point run is a segment of no length. */
    private final List<int[]> elements = new ArrayList<>();
    private final Map<Long, Cell> cells = new HashMap<>();
    private int[] stamp = new int[0];
    private int round;
    private int[] compOf;
    private final List<List<Integer>> members = new ArrayList<>();
    private final List<Map<Integer, BitSet>> on = new ArrayList<>();
    private final List<Map<Integer, TreeMap<Integer, double[]>>> crossings = new ArrayList<>();

    private LinkStretches(List<List<TrackPoint>> tracks) {
        this.tracks = tracks;
        double meanLat = tracks.stream().flatMap(List::stream).mapToDouble(TrackPoint::latitude).average().orElse(0);
        this.cosRef = Math.cos(Math.toRadians(meanLat));
        double cosMin = tracks.stream().flatMap(List::stream)
            .mapToDouble(p -> Math.cos(Math.toRadians(p.latitude()))).min().orElse(1);
        // A flat grid in metres at the mean latitude: far from it, a true distance of 300 m reads up to this much more.
        this.scale = 1.01 * Math.max(1, cosRef / cosMin);
        this.margin = LIMIT_M * scale;
        this.x = new double[tracks.size()][];
        this.y = new double[tracks.size()][];
        this.cos = new double[tracks.size()][];
        this.section = new int[tracks.size()][];
        for (int t = 0; t < tracks.size(); t++) {
            List<TrackPoint> points = tracks.get(t);
            double ref = cosRef;
            x[t] = points.stream().mapToDouble(p -> Math.toRadians(p.longitude()) * EARTH_RADIUS_M * ref).toArray();
            y[t] = points.stream().mapToDouble(p -> Math.toRadians(p.latitude()) * EARTH_RADIUS_M).toArray();
            cos[t] = points.stream().mapToDouble(p -> Math.cos(Math.toRadians(p.latitude()))).toArray();
            section[t] = new int[points.size()];
            for (int i = 1; i < points.size(); i++) {
                section[t][i] = section[t][i - 1] + (TrackPoint.joins(points.get(i - 1), points.get(i)) ? 0 : 1);
            }
        }
    }

    /** The tracks as the map: their points and the merged stretches on each. Tracks of under two points are dropped. */
    static List<LinkMap.Track> build(List<List<TrackPoint>> all) {
        return new LinkStretches(all.stream().filter(t -> t.size() >= 2).toList()).run();
    }

    private List<LinkMap.Track> run() {
        for (int t = 0; t < tracks.size(); t++) {
            findBadRuns(t);
        }
        indexBadRuns();
        merge();
        markPoints();
        markCrossings();
        List<List<LinkMap.Stretch>> stretches = new ArrayList<>();
        tracks.forEach(t -> stretches.add(new ArrayList<>()));
        for (int c = 0; c < members.size(); c++) {
            List<Run> runs = runsOf(c);
            Crossing crossing = crossing(c, runs);
            if (crossing != null) {
                for (Run run : runs) {
                    stretches.get(run.track()).add(new LinkMap.Stretch(run.from(), run.to(), crossing.need(),
                        crossing.durationS()));
                }
            }
        }
        List<LinkMap.Track> map = new ArrayList<>();
        for (int t = 0; t < tracks.size(); t++) {
            List<LinkMap.Point> points = tracks.get(t).stream().map(p -> new LinkMap.Point(p.latitude(),
                p.longitude(), p.courseDeg(), p.secondsFromStart())).toList();
            List<LinkMap.Stretch> sorted = stretches.get(t).stream()
                .sorted(Comparator.comparingLong(LinkMap.Stretch::from).thenComparingLong(LinkMap.Stretch::to))
                .toList();
            map.add(new LinkMap.Track(points, sorted));
        }
        return map;
    }

    /** The runs of bad points of one track: two good or unknown points in a row, or a gap, end a run. */
    private void findBadRuns(int track) {
        List<TrackPoint> points = tracks.get(track);
        int first = -1;
        int last = -1;
        for (int i = 0; i < points.size(); i++) {
            if (first >= 0 && (i - last > 2 || !TrackPoint.joins(points.get(i - 1), points.get(i)))) {
                bad.add(new Bad(track, first, last));
                first = -1;
            }
            if (points.get(i).state() == PointState.BAD) {
                first = first < 0 ? i : first;
                last = i;
            }
        }
        if (first >= 0) {
            bad.add(new Bad(track, first, last));
        }
    }

    private void indexBadRuns() {
        for (int r = 0; r < bad.size(); r++) {
            Bad run = bad.get(r);
            if (run.first() == run.last()) {
                addElement(run.track(), run.first(), run.first(), r);
            }
            for (int i = run.first(); i < run.last(); i++) {
                addElement(run.track(), i, i + 1, r);
            }
        }
        stamp = new int[elements.size()];
    }

    private void addElement(int track, int a, int b, int owner) {
        int id = elements.size();
        elements.add(new int[] {track, a, b, owner});
        forCells(CELL_M, Math.min(x[track][a], x[track][b]), Math.min(y[track][a], y[track][b]),
            Math.max(x[track][a], x[track][b]), Math.max(y[track][a], y[track][b]),
            key -> cells.computeIfAbsent(key, k -> new Cell()).ids.add(id));
    }

    private static void forCells(double cell, double minX, double minY, double maxX, double maxY,
                                 LongConsumer action) {
        long x1 = (long) Math.floor(maxX / cell);
        long y1 = (long) Math.floor(maxY / cell);
        for (long cx = (long) Math.floor(minX / cell); cx <= x1; cx++) {
            for (long cy = (long) Math.floor(minY / cell); cy <= y1; cy++) {
                action.accept((cx << 32) ^ (cy & 0xFFFFFFFFL));
            }
        }
    }

    /** Passes each cell that may hold an element within the overlap distance of the box. */
    private void forNear(double minX, double minY, double maxX, double maxY, Consumer<Cell> action) {
        forCells(CELL_M, minX - margin, minY - margin, maxX + margin, maxY + margin, key -> {
            Cell cell = cells.get(key);
            if (cell != null) {
                action.accept(cell);
            }
        });
    }

    /** Groups the bad runs into stretches that overlap, directly or through others, in order of first appearance. */
    private void merge() {
        int[] label = new int[bad.size()];
        List<IntList> groups = new ArrayList<>();
        for (int r = 0; r < label.length; r++) {
            label[r] = r;
            IntList group = new IntList();
            group.add(r);
            groups.add(group);
        }
        for (int[] element : elements) {
            forNear(Math.min(x[element[0]][element[1]], x[element[0]][element[2]]),
                Math.min(y[element[0]][element[1]], y[element[0]][element[2]]),
                Math.max(x[element[0]][element[1]], x[element[0]][element[2]]),
                Math.max(y[element[0]][element[1]], y[element[0]][element[2]]),
                cell -> mergeCell(cell, element, label, groups));
        }
        compOf = new int[bad.size()];
        Map<Integer, Integer> indexOfLabel = new HashMap<>();
        for (int r = 0; r < bad.size(); r++) {
            int component = indexOfLabel.computeIfAbsent(label[r], k -> indexOfLabel.size());
            compOf[r] = component;
            if (component == members.size()) {
                members.add(new ArrayList<>());
                on.add(new HashMap<>());
                crossings.add(new HashMap<>());
            }
            members.get(component).add(r);
        }
        for (Cell cell : cells.values()) {
            int first = compOf[elements.get(cell.ids.values[0])[3]];
            boolean single = true;
            for (int k = 1; k < cell.ids.size; k++) {
                single &= compOf[elements.get(cell.ids.values[k])[3]] == first;
            }
            cell.comp = single ? first : -1;
        }
    }

    /**
     * Joins the element's run to every run with an element in the cell that comes within the overlap distance. A
     * cell whose runs are all in one group is skipped for any element of that group: groups only ever merge, so it
     * stays so, and a dense stretch of many journeys is then not searched again and again.
     */
    private void mergeCell(Cell cell, int[] element, int[] label, List<IntList> groups) {
        if (cell.uniform && label[cell.anchor] == label[element[3]]) {
            return;
        }
        boolean allSame = true;
        for (int k = 0; k < cell.ids.size; k++) {
            int[] other = elements.get(cell.ids.values[k]);
            if (label[other[3]] != label[element[3]]) {
                if (gap(element, other) <= LIMIT_M) {
                    union(label, groups, element[3], other[3]);
                } else {
                    allSame = false;
                }
            }
        }
        if (allSame) {
            cell.uniform = true;
            cell.anchor = element[3];
        }
    }

    /** Puts the two runs' groups together under one label, the smaller group's runs moving to the larger's. */
    private static void union(int[] label, List<IntList> groups, int a, int b) {
        int keep = label[a];
        int gone = label[b];
        if (groups.get(keep).size < groups.get(gone).size) {
            keep = label[b];
            gone = label[a];
        }
        IntList moved = groups.get(gone);
        for (int k = 0; k < moved.size; k++) {
            label[moved.values[k]] = keep;
            groups.get(keep).add(moved.values[k]);
        }
        moved.size = 0;
    }

    /** Marks, per merged stretch, the points of every track that lie within the overlap distance of its extent. */
    private void markPoints() {
        for (int t = 0; t < tracks.size(); t++) {
            int track = t;
            BitSet[] bitsOf = new BitSet[members.size()];
            for (int i = 0; i < tracks.get(t).size(); i++) {
                int point = i;
                forNear(x[t][i], y[t][i], x[t][i], y[t][i], cell -> markPointsIn(cell, track, point, bitsOf));
            }
        }
    }

    private void markPointsIn(Cell cell, int t, int i, BitSet[] bitsOf) {
        for (int k = 0; k < cell.ids.size; k++) {
            int[] element = elements.get(cell.ids.values[k]);
            int c = compOf[element[3]];
            if (bitsOf[c] == null) {
                bitsOf[c] = on.get(c).computeIfAbsent(t, key -> new BitSet());
            }
            if (!bitsOf[c].get(i) && distance(t, i, element) <= LIMIT_M) {
                bitsOf[c].set(i);
            }
            if (cell.comp >= 0 && bitsOf[c].get(i)) {
                return;
            }
        }
    }

    /** Marks the joined segments, with no point on the extent, that pass within the overlap distance of it. */
    private void markCrossings() {
        for (int t = 0; t < tracks.size(); t++) {
            int track = t;
            List<TrackPoint> points = tracks.get(t);
            BitSet[] bitsOf = new BitSet[members.size()];
            for (int i = 0; i + 1 < points.size(); i++) {
                if (TrackPoint.joins(points.get(i), points.get(i + 1))) {
                    int segment = i;
                    round++;
                    forNear(Math.min(x[t][i], x[t][i + 1]), Math.min(y[t][i], y[t][i + 1]),
                        Math.max(x[t][i], x[t][i + 1]), Math.max(y[t][i], y[t][i + 1]),
                        cell -> markCrossingsIn(cell, track, segment, bitsOf));
                }
            }
        }
    }

    private void markCrossingsIn(Cell cell, int t, int i, BitSet[] bitsOf) {
        for (int k = 0; k < cell.ids.size; k++) {
            int id = cell.ids.values[k];
            int[] element = elements.get(id);
            int c = compOf[element[3]];
            if (bitsOf[c] == null) {
                bitsOf[c] = on.get(c).getOrDefault(t, NO_POINTS);
            }
            if (bitsOf[c].get(i) || bitsOf[c].get(i + 1)) {
                if (cell.comp >= 0) {
                    return;
                }
            } else if (stamp[id] != round) {
                stamp[id] = round;
                markCrossing(c, t, i, element);
            }
        }
    }

    private void markCrossing(int c, int t, int i, int[] element) {
        List<TrackPoint> other = tracks.get(element[0]);
        double[] interval = clip(tracks.get(t).get(i), tracks.get(t).get(i + 1), other.get(element[1]),
            other.get(element[2]));
        if (interval != null) {
            double[] hull = crossings.get(c).computeIfAbsent(t, key -> new TreeMap<>())
                .computeIfAbsent(i, key -> new double[] {1, 0});
            hull[0] = Math.min(hull[0], interval[0]);
            hull[1] = Math.max(hull[1], interval[1]);
        }
    }

    /** The runs of every track on a merged stretch: runs of points on it and crossings of it, in track order. */
    private List<Run> runsOf(int c) {
        List<Run> runs = new ArrayList<>();
        SortedSet<Integer> trackIds = new TreeSet<>(on.get(c).keySet());
        trackIds.addAll(crossings.get(c).keySet());
        for (int t : trackIds) {
            List<TrackPoint> points = tracks.get(t);
            BitSet bits = on.get(c).getOrDefault(t, NO_POINTS);
            for (int i = bits.nextSetBit(0); i >= 0; i = bits.nextSetBit(runEnd(points, bits, i) + 1)) {
                int last = runEnd(points, bits, i);
                runs.add(new Run(t, i, last, false, points.get(i).secondsFromStart(),
                    points.get(last).secondsFromStart()));
            }
            List<Integer> segments = new ArrayList<>(crossings.get(c).getOrDefault(t, new TreeMap<>()).keySet());
            for (int k = 0; k < segments.size(); k++) {
                int e = k;
                while (e + 1 < segments.size() && segments.get(e + 1) == segments.get(e) + 1) {
                    e++;
                }
                runs.add(crossing(c, t, segments.get(k), segments.get(e)));
                k = e;
            }
        }
        return runs;
    }

    /** The last point of the run of on points from {@code first}: the next is on and joined to it, or not. */
    private static int runEnd(List<TrackPoint> points, BitSet bits, int first) {
        int last = first;
        while (bits.get(last + 1) && TrackPoint.joins(points.get(last), points.get(last + 1))) {
            last++;
        }
        return last;
    }

    private Run crossing(int c, int t, int firstSegment, int lastSegment) {
        List<TrackPoint> points = tracks.get(t);
        double[] entry = crossings.get(c).get(t).get(firstSegment);
        double[] exit = crossings.get(c).get(t).get(lastSegment);
        double in = lerp(points.get(firstSegment), points.get(firstSegment + 1), entry[0]);
        double out = lerp(points.get(lastSegment), points.get(lastSegment + 1), exit[1]);
        return new Run(t, firstSegment, lastSegment + 1, true, (long) Math.floor(in + SECONDS_EPSILON),
            (long) Math.ceil(out - SECONDS_EPSILON));
    }

    private static double lerp(TrackPoint a, TrackPoint b, double fraction) {
        return a.secondsFromStart() + fraction * (b.secondsFromStart() - a.secondsFromStart());
    }

    /** A merged stretch's crossing duration and the need made from it. */
    private record Crossing(double durationS, double need) {
    }

    /** The crossing of a merged stretch, or null when its duration cannot be known. */
    private Crossing crossing(int c, List<Run> runs) {
        double duration = -1;
        // The longest span that went through is the answer: the longest first, and the first through ends it.
        for (Passage passage : passagesOf(runs).stream().sorted(Comparator.comparingLong(this::span).reversed())
            .toList()) {
            if (wentThrough(c, passage)) {
                duration = span(passage);
                break;
            }
        }
        if (duration < 0) {
            Double speed = slowestMoving(runs);
            if (speed == null) {
                return null;
            }
            duration = extentLength(c) / speed;
        }
        return new Crossing(duration, duration * GROWTH + MARGIN_S);
    }

    private long span(Passage passage) {
        List<TrackPoint> points = tracks.get(passage.track());
        return points.get(passage.to()).secondsFromStart() - points.get(passage.from()).secondsFromStart();
    }

    /**
     * The passages of the runs that came in after a joined point and left before another (a crossing is its own
     * end). All the runs of a track in one joined section of it (every link between its points joins, none is over
     * the gap) are one passage, from the first run's window to the last's: the window of a crossing is its points, of
     * a run of points they and the joined point either side. When the track leaves the extent and comes back within
     * the section, the time away is counted: it overstates, the safe direction. A first run with no joined point
     * before it (the section starts on the extent), or a last run with none after it, is left out of the window and
     * the passage starts after it or ends before it: a smaller window only loses coverage, so nothing is accepted
     * that the whole section would reject.
     */
    private List<Passage> passagesOf(List<Run> runs) {
        List<Passage> passages = new ArrayList<>();
        Comparator<Run> inOrder = Comparator.comparingInt(Run::track).thenComparingInt(LinkStretches::windowStart);
        List<Run> sorted = runs.stream().sorted(inOrder).toList();
        int start = 0;
        for (int i = 1; i <= sorted.size(); i++) {
            if (i == sorted.size() || !sameSection(sorted.get(start), sorted.get(i))) {
                close(passages, sorted.subList(start, i));
                start = i;
            }
        }
        return passages;
    }

    private boolean sameSection(Run one, Run other) {
        return one.track() == other.track()
            && section[one.track()][one.first()] == section[other.track()][other.first()];
    }

    private void close(List<Passage> passages, List<Run> section) {
        int first = joinedBefore(section.get(0)) ? 0 : 1;
        int last = section.size() - (joinedAfter(section.get(section.size() - 1)) ? 1 : 2);
        if (first <= last) {
            passages.add(new Passage(section.get(0).track(), windowStart(section.get(first)),
                windowEnd(section.get(last))));
        }
    }

    private static int windowStart(Run run) {
        return run.crossing() ? run.first() : run.first() - 1;
    }

    private static int windowEnd(Run run) {
        return run.crossing() ? run.last() : run.last() + 1;
    }

    /** Whether the run is entered by a joined point: a crossing is its own, points need one before them. */
    private boolean joinedBefore(Run run) {
        List<TrackPoint> points = tracks.get(run.track());
        return run.crossing()
            || run.first() > 0 && TrackPoint.joins(points.get(run.first() - 1), points.get(run.first()));
    }

    /** Whether the run is left by a joined point: a crossing is its own, points need one after them. */
    private boolean joinedAfter(Run run) {
        List<TrackPoint> points = tracks.get(run.track());
        return run.crossing() || run.last() < points.size() - 1
            && TrackPoint.joins(points.get(run.last()), points.get(run.last() + 1));
    }

    /** Whether the track, on this passage, covers all of the extent. */
    private boolean wentThrough(int c, Passage passage) {
        List<TrackPoint> points = tracks.get(passage.track());
        int from = passage.from();
        int to = passage.to();
        int[] hint = {0};
        for (int r : members.get(c)) {
            Bad member = bad.get(r);
            List<TrackPoint> memberPoints = tracks.get(member.track());
            for (int i = member.first(); i <= member.last(); i++) {
                boolean covered = i < member.last()
                    ? segmentNear(memberPoints.get(i), memberPoints.get(i + 1), points, from, to, hint)
                    : near(memberPoints.get(i), cos[member.track()][i], points, from, to, hint);
                if (!covered) {
                    return false;
                }
            }
        }
        return true;
    }

    /**
     * Whether the segment {@code a} to {@code b} of a run, its first point included and its last left to the caller,
     * is covered by the path: every sample of it is near the path. A sample within {@code d} metres of the path covers
     * the {@code 300 - d} m round it, so the next one is that far on, and never over {@link #SAMPLE_M} m: any point of
     * the segment is then within 12.5 m of a sample that is within 300 m of the path, so none is taken as covered that
     * is more than 312.5 m from it, and none is missed that is within 300 m of one that is.
     */
    private static boolean segmentNear(TrackPoint a, TrackPoint b, List<TrackPoint> path, int from, int to,
                                       int[] hint) {
        double length = Math.hypot(east(b, a, Math.cos(Math.toRadians(a.latitude()))), north(b, a));
        double position = 0;
        while (position < length) {
            double f = position / length;
            double latitude = a.latitude() + f * (b.latitude() - a.latitude());
            TrackPoint sample = new TrackPoint(latitude, a.longitude() + f * (b.longitude() - a.longitude()), null,
                null, 0, PointState.BAD);
            double reach = reach(sample, Math.cos(Math.toRadians(latitude)), path, from, to, hint);
            if (reach < 0) {
                return false;
            }
            position += Math.max(SAMPLE_M, reach);
        }
        return true;
    }

    /** The lowest speed of {@link #MIN_MOVING_MPS} or more at a point on the extent, or null when there is none. */
    private Double slowestMoving(List<Run> runs) {
        Double slowest = null;
        for (Run run : runs) {
            for (int i = run.first(); !run.crossing() && i <= run.last(); i++) {
                Double speed = tracks.get(run.track()).get(i).speedMps();
                if (speed != null && speed >= MIN_MOVING_MPS && (slowest == null || speed < slowest)) {
                    slowest = speed;
                }
            }
        }
        return slowest;
    }

    /** The counted pieces of one kind, with a grid over their midpoints and the piece that last covered a step. */
    private static final class Pieces {
        private final List<double[]> list = new ArrayList<>();
        private final Map<Long, IntList> cells = new HashMap<>();
        private int hint;
    }

    /** The box, in grid metres, round the midpoints of every counted piece of both kinds. */
    private static final class Box {
        private double minX = Double.MAX_VALUE;
        private double maxX = -Double.MAX_VALUE;
        private double minY = Double.MAX_VALUE;
        private double maxY = -Double.MAX_VALUE;

        private void add(double x, double y) {
            minX = Math.min(minX, x);
            maxX = Math.max(maxX, x);
            minY = Math.min(minY, y);
            maxY = Math.max(maxY, y);
        }

        /** How far the place is outside the box, in grid metres: 0 or less inside it. */
        private double gap(double x, double y) {
            return Math.max(Math.max(minX - x, x - maxX), Math.max(minY - y, y - maxY));
        }
    }

    /**
     * The length, in metres, of the whole merged extent: a sampled cover. Each member run's own path is walked in
     * steps of {@value #STEP_M} m (exact distances, flat around each point). The longest run is taken first; then,
     * each time, the next is the first (by id) whose end lies within {@value #COVER_M} m of what is counted, or else
     * the one whose end lies nearest to it, so that no run is bridged across ground another could cover.
     *
     * <p>A step counts only when it is not beside a counted step of an earlier run: both its ends within
     * {@value #COVER_M} m of that step's segment, each over the segment's length and within 45 degrees of parallel
     * with it. So a run that carries on past another's end is counted from that end, and two journeys of one line
     * (scatter well under {@value #COVER_M} m) count once; a run's own steps never hide each other. Where two runs
     * cross at under 45 degrees the part within {@value #COVER_M} m of both is shared ground and counts once, so
     * the extent is never below any single run's own path. Every run after the first also has a connector, a
     * straight line from a point of the run near the counted steps to the nearest of them, which is sampled and
     * counted too, before the run's own steps. Connectors are checked only against the steps of runs and other
     * connectors, and never hide a run's own steps; a lone bad point is only its connector. Bends, detours and runs
     * that touch the others only sideways all count. Parallel runs {@value #COVER_M} m to {@value #OVERLAP_M} m
     * apart count twice, and their connectors add the width between them: an overstatement, the safe direction.
     * Steps hidden by others can leave the cover shorter than the ground the runs span, so it is never taken as
     * less than the largest distance between two points of the runs.
     */
    private double extentLength(int c) {
        Pieces runs = new Pieces();
        Pieces links = new Pieces();
        Box box = new Box();
        List<Integer> pending = new ArrayList<>(members.get(c));
        int longest = pending.get(0);
        for (int r : pending) {
            if (pathLength(pathOf(r)) > pathLength(pathOf(longest)) + EPSILON_M) {
                longest = r;
            }
        }
        pending.remove(Integer.valueOf(longest));
        Map<Integer, List<double[]>> stepsOf = new HashMap<>();
        double length = take(pathOf(longest), stepsOf(longest, stepsOf), runs, links, box);
        stepsOf.remove(longest);
        while (!pending.isEmpty()) {
            int pick = 0;
            double reach = Double.MAX_VALUE;
            for (int i = 0; i < pending.size() && reach > COVER_M; i++) {
                double distance = endDistance(pathOf(pending.get(i)), runs, links);
                if (distance < reach) {
                    reach = distance;
                    pick = i;
                }
            }
            if (reach > COVER_M) {
                // No run ends beside what is counted: the one with a point or step end nearest to it, looking no
                // further than the reach of a connector or the best so far. One is always found: every run is
                // within 300 m of another run; a step hidden by counted ones lies within 100 m of a counted step
                // that ends within 12.5 m of a step end; so a pick is never over 300 + 100 + 12.5 + 12.5 = 425 m
                // from what is counted. (Equal distances, none found, would take the lowest id.)
                reach = Double.MAX_VALUE;
                for (int i = 0; i < pending.size() && reach > EPSILON_M; i++) {
                    double distance = stepEndDistance(pathOf(pending.get(i)), stepsOf(pending.get(i), stepsOf),
                        Math.min(CONNECT_M, reach), runs, links, box);
                    if (distance < reach) {
                        reach = distance;
                        pick = i;
                    }
                }
            }
            int next = pending.remove(pick);
            length += take(pathOf(next), stepsOf(next, stepsOf), runs, links, box);
            stepsOf.remove(next);
        }
        return Math.max(length, diameter(c));
    }

    /**
     * The largest distance, in metres, between two points of the merged runs (flat around the pair): the extent is
     * never shorter, though hidden steps can make the cover so. Only the corners of the points' convex hull can be
     * the farthest pair, so only those are paired.
     */
    private double diameter(int c) {
        List<double[]> points = new ArrayList<>();
        for (int r : members.get(c)) {
            Bad member = bad.get(r);
            for (int i = member.first(); i <= member.last(); i++) {
                points.add(new double[] {x[member.track()][i], y[member.track()][i], member.track(), i});
            }
        }
        List<double[]> corners = hull(points);
        double widest = 0;
        for (int i = 0; i < corners.size(); i++) {
            TrackPoint a = tracks.get((int) corners.get(i)[2]).get((int) corners.get(i)[3]);
            for (int j = i + 1; j < corners.size(); j++) {
                TrackPoint b = tracks.get((int) corners.get(j)[2]).get((int) corners.get(j)[3]);
                double cosLat = Math.cos(Math.toRadians((a.latitude() + b.latitude()) / 2));
                widest = Math.max(widest, Math.hypot(east(b, a, cosLat), north(b, a)));
            }
        }
        return widest;
    }

    /**
     * The corners of the convex hull of the points ({@code x}, {@code y} first), by Andrew's monotone chain: fewer
     * than three points are their own hull, and points on a line or repeated are dropped from the corners.
     */
    static List<double[]> hull(List<double[]> points) {
        List<double[]> sorted = points.stream().sorted(Comparator.<double[]>comparingDouble(p -> p[0])
            .thenComparingDouble(p -> p[1])).toList();
        if (sorted.size() < 3) {
            return sorted;
        }
        List<double[]> chain = new ArrayList<>();
        for (double[] p : sorted) {
            extend(chain, 2, p);
        }
        int lower = chain.size() + 1;
        for (int i = sorted.size() - 2; i >= 0; i--) {
            extend(chain, lower, sorted.get(i));
        }
        chain.remove(chain.size() - 1);
        return chain;
    }

    /** Adds the point to the chain after dropping the last corners (past the first {@code keep}) it turns away from. */
    private static void extend(List<double[]> chain, int keep, double[] p) {
        while (chain.size() >= keep && turn(chain.get(chain.size() - 2), chain.get(chain.size() - 1), p) <= 0) {
            chain.remove(chain.size() - 1);
        }
        chain.add(p);
    }

    /** Positive when {@code c} is left of the line from {@code a} to {@code b}. */
    private static double turn(double[] a, double[] b, double[] c) {
        return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    }

    /** The steps along the run's path, worked out once. */
    private List<double[]> stepsOf(int run, Map<Integer, List<double[]>> known) {
        return known.computeIfAbsent(run,
            r -> steps(pathOf(r).stream().map(p -> new double[] {p.latitude(), p.longitude()}).toList()));
    }

    private List<TrackPoint> pathOf(int run) {
        Bad member = bad.get(run);
        return tracks.get(member.track()).subList(member.first(), member.last() + 1);
    }

    /** Counts the run's connector and steps against what is counted, adds them, and returns the metres counted. */
    private double take(List<TrackPoint> path, List<double[]> own, Pieces runs, Pieces links, Box box) {
        double length = 0;
        List<double[]> keptLinks = new ArrayList<>();
        for (double[] step : steps(connector(path, own, runs, links))) {
            if (!covered(step, runs, links)) {
                length += step[4];
                keptLinks.add(step);
            }
        }
        List<double[]> keptSteps = new ArrayList<>();
        for (double[] step : own) {
            if (!covered(step, runs)) {
                length += step[4];
                keptSteps.add(step);
            }
        }
        keptLinks.forEach(piece -> add(links, box, piece));
        keptSteps.forEach(piece -> add(runs, box, piece));
        add(runs, box, point(path.get(0)));
        add(runs, box, point(path.get(path.size() - 1)));
        return length;
    }

    private void add(Pieces pieces, Box box, double[] piece) {
        int id = pieces.list.size();
        pieces.list.add(piece);
        double pieceX = Math.toRadians((piece[1] + piece[3]) / 2) * EARTH_RADIUS_M * cosRef;
        double pieceY = Math.toRadians((piece[0] + piece[2]) / 2) * EARTH_RADIUS_M;
        box.add(pieceX, pieceY);
        forCells(COVER_CELL_M, pieceX, pieceY, pieceX, pieceY,
            key -> pieces.cells.computeIfAbsent(key, k -> new IntList()).add(id));
    }

    /** A piece of no length at the point: it is only ever something to be bridged to. */
    private static double[] point(TrackPoint p) {
        return new double[] {p.latitude(), p.longitude(), p.latitude(), p.longitude(), 0, 0, 0, 0, 0};
    }

    /** How far the nearer end of the path is from what is counted: {@link Double#MAX_VALUE} beyond the reach. */
    private double endDistance(List<TrackPoint> path, Pieces runs, Pieces links) {
        double distance = Double.MAX_VALUE;
        for (TrackPoint end : List.of(path.get(0), path.get(path.size() - 1))) {
            distance = Math.min(distance, nearest(end.latitude(), end.longitude(), CONNECT_M, runs, links)[0]);
        }
        return distance;
    }

    /**
     * How far the run's first point or nearest step end is from what is counted, looking no further than
     * {@code cap}: {@link Double#MAX_VALUE} when there is none. It stops at the first within a micrometre.
     */
    private double stepEndDistance(List<TrackPoint> path, List<double[]> steps, double cap, Pieces runs,
                                   Pieces links, Box box) {
        double distance = nearest(path.get(0).latitude(), path.get(0).longitude(), cap, runs, links)[0];
        double reach = (cap + STEP_M) * scale;
        for (int k = 0; k < steps.size() && distance > EPSILON_M; k++) {
            double x = Math.toRadians(steps.get(k)[3]) * EARTH_RADIUS_M * cosRef;
            double y = Math.toRadians(steps.get(k)[2]) * EARTH_RADIUS_M;
            // A step end outside the box round every counted piece, by the reach, has none within the cap.
            if (box.gap(x, y) <= reach) {
                distance = Math.min(distance, nearest(steps.get(k)[2], steps.get(k)[3], cap, runs, links)[0]);
            }
        }
        return distance;
    }

    /**
     * The straight line from a point of the run near the counted pieces to the nearest point on them, as
     * {latitude, longitude} pairs; a single point when nothing is counted yet (the first run). The points looked
     * at are the run's own, then the ends of its steps next to the best of them, or all of them when none of the
     * points is within reach of a counted piece (a crossing between sparse points). The point chosen is a nearby
     * one, not always the nearest: the error is a longer connector, the safe direction.
     */
    private List<double[]> connector(List<TrackPoint> path, List<double[]> own, Pieces runs, Pieces links) {
        TrackPoint first = path.get(0);
        if (runs.list.isEmpty()) {
            return List.of(new double[] {first.latitude(), first.longitude()});
        }
        double[] best = {Double.MAX_VALUE, first.latitude(), first.longitude(), first.latitude(), first.longitude()};
        int at = -1;
        for (int i = 0; i < path.size(); i++) {
            double[] found = nearest(path.get(i).latitude(), path.get(i).longitude(), CONNECT_M, runs, links);
            if (found[0] < best[0]) {
                best = new double[] {found[0], found[1], found[2], path.get(i).latitude(), path.get(i).longitude()};
                at = i;
            }
        }
        int fromStep = 0;
        int toStep = own.size() - 1;
        if (at >= 0) {
            fromStep = (int) Math.floor(pathLength(path.subList(0, Math.max(at - 1, 0) + 1)) / STEP_M);
            toStep = Math.min(toStep, (int) Math.ceil(pathLength(path.subList(0, Math.min(at + 1, path.size() - 1) + 1))
                / STEP_M));
        }
        for (int k = fromStep; k <= toStep; k++) {
            double[] found = nearest(own.get(k)[2], own.get(k)[3], CONNECT_M, runs, links);
            if (found[0] < best[0]) {
                best = new double[] {found[0], found[1], found[2], own.get(k)[2], own.get(k)[3]};
            }
        }
        return List.of(new double[] {best[3], best[4]}, new double[] {best[1], best[2]});
    }

    /**
     * The nearest counted piece to the place: {metres, latitude, longitude of its nearest point}, with
     * {@link Double#MAX_VALUE} metres when none is within {@code maxRadius}. The search widens until a piece is found
     * within its radius.
     */
    private double[] nearest(double latitude, double longitude, double maxRadius, Pieces... all) {
        double cosLat = Math.cos(Math.toRadians(latitude));
        double pointX = Math.toRadians(longitude) * EARTH_RADIUS_M * cosRef;
        double pointY = Math.toRadians(latitude) * EARTH_RADIUS_M;
        double[] best = {Double.MAX_VALUE, 0, 0};
        double radius = Math.min(COVER_M + STEP_M, maxRadius);
        while (true) {
            double reach = (radius + STEP_M) * scale;
            for (Pieces pieces : all) {
                forCells(COVER_CELL_M, pointX - reach, pointY - reach, pointX + reach, pointY + reach, key -> {
                    IntList ids = pieces.cells.get(key);
                    for (int k = 0; ids != null && k < ids.size; k++) {
                        double[] piece = pieces.list.get(ids.values[k]);
                        double ax = east(piece[1], longitude, cosLat);
                        double ay = north(piece[0], latitude);
                        double dx = east(piece[3], longitude, cosLat) - ax;
                        double dy = north(piece[2], latitude) - ay;
                        double length2 = dx * dx + dy * dy;
                        double along = length2 == 0 ? 0 : Math.min(1, Math.max(0, -(ax * dx + ay * dy) / length2));
                        double metres = Math.sqrt((ax + along * dx) * (ax + along * dx)
                            + (ay + along * dy) * (ay + along * dy));
                        if (metres < best[0]) {
                            best[0] = metres;
                            best[1] = piece[0] + along * (piece[2] - piece[0]);
                            best[2] = piece[1] + along * (piece[3] - piece[1]);
                        }
                    }
                });
            }
            if (best[0] <= radius) {
                return best;
            }
            if (radius >= maxRadius) {
                return new double[] {Double.MAX_VALUE, 0, 0};
            }
            radius = Math.min(radius * 2, maxRadius);
        }
    }

    /**
     * The steps along a polyline of {latitude, longitude} pairs: {from latitude, from longitude, to latitude, to
     * longitude, metres} for each {@value #STEP_M} m, the last the partial remainder.
     */
    private static List<double[]> steps(List<double[]> line) {
        double[] cumulative = new double[line.size()];
        for (int i = 1; i < line.size(); i++) {
            double[] to = line.get(i);
            double[] from = line.get(i - 1);
            double eastward = east(to[1], from[1], Math.cos(Math.toRadians(to[0])));
            double northward = north(to[0], from[0]);
            cumulative[i] = cumulative[i - 1] + Math.sqrt(eastward * eastward + northward * northward);
        }
        double total = cumulative[line.size() - 1];
        List<double[]> steps = new ArrayList<>();
        double[] start = line.get(0);
        int segment = 0;
        double[] cosines = line.stream().mapToDouble(p -> Math.cos(Math.toRadians(p[0]))).toArray();
        for (int k = 0; k * STEP_M < total; k++) {
            double from = k * STEP_M;
            double to = Math.min(total, from + STEP_M);
            while (segment < line.size() - 2 && cumulative[segment + 1] < to) {
                segment++;
            }
            double along = (to - cumulative[segment]) / Math.max(cumulative[segment + 1] - cumulative[segment], 1e-9);
            double[] a = line.get(segment);
            double[] b = line.get(segment + 1);
            double[] end = {a[0] + along * (b[0] - a[0]), a[1] + along * (b[1] - a[1])};
            // The cosine of the latitude, taken at the segment's end: the step is a few metres of it.
            double cosine = cosines[segment + 1];
            double eastward = east(end[1], start[1], cosine);
            double northward = north(end[0], start[0]);
            steps.add(new double[] {start[0], start[1], end[0], end[1], to - from, eastward, northward,
                Math.sqrt(eastward * eastward + northward * northward), cosine});
            start = end;
        }
        return steps;
    }

    /**
     * Whether the step lies beside counted steps: both its ends, each within the cover distance of a counted step's
     * segment, over its length, and within 45 degrees of parallel with it. The {@code hint} of each kind of pieces
     * is the piece that last covered an end: the pieces of one run are next to each other, so the pieces round it
     * are tried before the grid.
     */
    private boolean covered(double[] step, Pieces pieces) {
        return besideCounted(step[0], step[1], step, pieces) && besideCounted(step[2], step[3], step, pieces);
    }

    private boolean covered(double[] step, Pieces pieces, Pieces more) {
        return (besideCounted(step[0], step[1], step, pieces) || besideCounted(step[0], step[1], step, more))
            && (besideCounted(step[2], step[3], step, pieces) || besideCounted(step[2], step[3], step, more));
    }

    private boolean besideCounted(double latitude, double longitude, double[] step, Pieces pieces) {
        double cosLat = step[8];
        for (int id = pieces.hint; id < Math.min(pieces.hint + 3, pieces.list.size()); id++) {
            if (beside(pieces.list.get(id), latitude, longitude, cosLat, step)) {
                pieces.hint = id;
                return true;
            }
        }
        double pointX = Math.toRadians(longitude) * EARTH_RADIUS_M * cosRef;
        double pointY = Math.toRadians(latitude) * EARTH_RADIUS_M;
        double reach = (COVER_M + STEP_M) * scale;
        int[] found = {-1};
        forCells(COVER_CELL_M, pointX - reach, pointY - reach, pointX + reach, pointY + reach, key -> {
            IntList ids = pieces.cells.get(key);
            for (int k = 0; ids != null && found[0] < 0 && k < ids.size; k++) {
                if (beside(pieces.list.get(ids.values[k]), latitude, longitude, cosLat, step)) {
                    found[0] = ids.values[k];
                }
            }
        });
        if (found[0] >= 0) {
            pieces.hint = found[0];
        }
        return found[0] >= 0;
    }

    private static boolean beside(double[] piece, double latitude, double longitude, double cosLat, double[] step) {
        double length = piece[7];
        if (length == 0 || Math.abs(step[5] * piece[5] + step[6] * piece[6]) < PARALLEL * step[7] * length) {
            return false;
        }
        double ax = east(piece[1], longitude, cosLat);
        double ay = north(piece[0], latitude);
        double along = -(ax * piece[5] + ay * piece[6]) / length;
        double across = Math.abs(ax * piece[6] - ay * piece[5]) / length;
        return along >= -ALONG_TOLERANCE_M && along <= length + ALONG_TOLERANCE_M && across <= COVER_M + EPSILON_M;
    }

    private static double pathLength(List<TrackPoint> points) {
        double length = 0;
        for (int i = 1; i < points.size(); i++) {
            length += distanceM(points.get(i), Math.cos(Math.toRadians(points.get(i).latitude())),
                points.get(i - 1), points.get(i - 1));
        }
        return length;
    }

    /** Metres between two bad-run segments: 0 where they cross, otherwise the least distance of an end to the other. */
    private double gap(int[] first, int[] second) {
        List<TrackPoint> one = tracks.get(first[0]);
        List<TrackPoint> two = tracks.get(second[0]);
        return gap(one.get(first[1]), one.get(first[2]), two.get(second[1]), two.get(second[2]),
            cos[first[0]][first[1]]);
    }

    private static double gap(TrackPoint a, TrackPoint b, TrackPoint c, TrackPoint d, double cosLat) {
        double bx = east(b, a, cosLat);
        double by = north(b, a);
        double cx = east(c, a, cosLat);
        double cy = north(c, a);
        double dx = east(d, a, cosLat);
        double dy = north(d, a);
        double ex = dx - cx;
        double ey = dy - cy;
        boolean crossing = (bx * cy - by * cx) * (bx * dy - by * dx) < 0
            && (ex * -cy - ey * -cx) * (ex * (by - cy) - ey * (bx - cx)) < 0;
        return crossing ? 0 : Math.min(Math.min(flat(0, 0, cx, cy, dx, dy), flat(bx, by, cx, cy, dx, dy)),
            Math.min(flat(cx, cy, 0, 0, bx, by), flat(dx, dy, 0, 0, bx, by)));
    }

    /** Metres from the track point to an element (a segment of a bad run). */
    private double distance(int track, int point, int[] element) {
        List<TrackPoint> other = tracks.get(element[0]);
        return distanceM(tracks.get(track).get(point), cos[track][point], other.get(element[1]),
            other.get(element[2]));
    }

    /**
     * Whether the point is within the overlap distance of the path through points {@code from} to {@code to}. The
     * {@code hint} is the segment where the last answer was found, tried first, as a run's points follow the line.
     */
    private static boolean near(TrackPoint p, double cosLat, List<TrackPoint> path, int from, int to,
                                int[] hint) {
        return reach(p, cosLat, path, from, to, hint) >= 0;
    }

    /**
     * How far, in metres, round the point the path is within the overlap distance of every point (the overlap
     * distance less the point's distance to the nearer of the segment found and the next); negative when the point is
     * not near the path.
     */
    private static double reach(TrackPoint p, double cosLat, List<TrackPoint> path, int from, int to, int[] hint) {
        int segments = to - from;
        for (int k = 0; k < segments; k++) {
            int i = from + (hint[0] + k) % segments;
            double found = distanceM(p, cosLat, path.get(i), path.get(i + 1));
            if (found <= LIMIT_M) {
                hint[0] = i - from;
                double next = i + 1 < to ? distanceM(p, cosLat, path.get(i + 1), path.get(i + 2)) : found;
                return LIMIT_M - Math.min(found, next);
            }
        }
        return -1;
    }

    /** Metres from {@code p} to the segment {@code a} to {@code b}, flat around {@code p}. */
    private static double distanceM(TrackPoint p, double cosLat, TrackPoint a, TrackPoint b) {
        return flat(0, 0, east(a, p, cosLat), north(a, p), east(b, p, cosLat), north(b, p));
    }

    /** Metres from (px, py) to the segment (ax, ay) to (bx, by). */
    private static double flat(double px, double py, double ax, double ay, double bx, double by) {
        double rx = ax - px;
        double ry = ay - py;
        double dx = bx - ax;
        double dy = by - ay;
        double length2 = dx * dx + dy * dy;
        double f = length2 == 0 ? 0 : Math.min(1, Math.max(0, -(rx * dx + ry * dy) / length2));
        return Math.hypot(rx + f * dx, ry + f * dy);
    }

    /**
     * Where along the segment {@code a} to {@code b} (as fractions of its length) it is within the overlap distance
     * of the segment {@code c} to {@code d}, from the first such fraction to the last; null when it never is. The
     * distance along a straight segment is convex, so a ternary search finds its nearest point and a bisection on
     * each side the two ends.
     */
    private static double[] clip(TrackPoint a, TrackPoint b, TrackPoint c, TrackPoint d) {
        double cosLat = Math.cos(Math.toRadians(a.latitude()));
        double bx = east(b, a, cosLat);
        double by = north(b, a);
        double cx = east(c, a, cosLat);
        double cy = north(c, a);
        double dx = east(d, a, cosLat);
        double dy = north(d, a);
        DoubleUnaryOperator gap = f -> flat(f * bx, f * by, cx, cy, dx, dy);
        double lo = 0;
        double hi = 1;
        for (int n = 0; n < SEARCH_STEPS; n++) {
            double m1 = lo + (hi - lo) / 3;
            double m2 = hi - (hi - lo) / 3;
            if (gap.applyAsDouble(m1) < gap.applyAsDouble(m2)) {
                hi = m2;
            } else {
                lo = m1;
            }
        }
        double nearest = (lo + hi) / 2;
        if (gap.applyAsDouble(nearest) > LIMIT_M) {
            return null;
        }
        double entry = nearest;
        double before = 0;
        double exit = nearest;
        double after = 1;
        for (int n = 0; n < SEARCH_STEPS; n++) {
            double mid = (before + entry) / 2;
            if (gap.applyAsDouble(mid) <= LIMIT_M) {
                entry = mid;
            } else {
                before = mid;
            }
            mid = (exit + after) / 2;
            if (gap.applyAsDouble(mid) <= LIMIT_M) {
                exit = mid;
            } else {
                after = mid;
            }
        }
        return new double[] {entry, exit};
    }

    private static double east(double longitude, double originLongitude, double cosLat) {
        return Math.toRadians(longitude - originLongitude) * EARTH_RADIUS_M * cosLat;
    }

    private static double north(double latitude, double originLatitude) {
        return Math.toRadians(latitude - originLatitude) * EARTH_RADIUS_M;
    }

    private static double east(TrackPoint q, TrackPoint origin, double cosLat) {
        return Math.toRadians(q.longitude() - origin.longitude()) * EARTH_RADIUS_M * cosLat;
    }

    private static double north(TrackPoint q, TrackPoint origin) {
        return Math.toRadians(q.latitude() - origin.latitude()) * EARTH_RADIUS_M;
    }
}
