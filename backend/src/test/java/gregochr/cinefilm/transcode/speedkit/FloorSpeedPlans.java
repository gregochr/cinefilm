package gregochr.cinefilm.transcode.speedkit;

import gregochr.cinefilm.transcode.CutList;
import gregochr.cinefilm.transcode.EncoderMode;
import gregochr.cinefilm.transcode.FfmpegCommandBuilder;
import gregochr.cinefilm.transcode.FloorEncoder;
import gregochr.cinefilm.transcode.Ladder;
import gregochr.cinefilm.transcode.Rung;
import gregochr.cinefilm.transcode.SourceFormat;
import gregochr.cinefilm.transcode.TranscodePlan;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import tools.jackson.databind.json.JsonMapper;

/**
 * The floor-speed kit's command printer (floor-rung-plan.md section 3, step 2). Test-scope: it reads one CSV per film
 * from step 1's export, builds a real {@link TranscodePlan} for every run of the kit with {@link FfmpegCommandBuilder},
 * and writes what the server's run script and {@code scripts/floor-speed/read.mjs} need. No command is written by
 * hand: every argument list comes from the builder.
 *
 * <p><b>Input</b> (CSV with a header row, written by {@code \copy ... WITH (FORMAT csv, HEADER)}): {@code path}
 * (relative to the library root, or already a container path starting with {@code /}), {@code cuts}
 * (comma-separated segment starts in ms), {@code duration_ms}, {@code fps} (may be empty), {@code height},
 * {@code codec} (the display name stored, such as {@code H.264}) and {@code pixel_format}. The film's label is the
 * file's name without {@code .csv}.
 *
 * <p><b>Output</b>, under the output directory: {@code plans.json} (for read.mjs), {@code runs.txt} (the run names, in
 * the order to run them), and per run {@code args/<run>.args} (the command, NUL-separated, program first, so the run
 * script parses no JSON) and {@code args/<run>.info} ({@code kind=whole|seek}, {@code floor=<floor rung id>},
 * {@code rungs=<ids, space-separated>} and {@code startNumber=<first segment number written>}, one per line).
 *
 * <p><b>Runs</b> per film: whole-film today (the builder at {@code vaapi}, today's ladder), C (x264 floor at 352) and
 * E (h264_vaapi floor at 352; hardware-decode films only), and seeks at 10, 25, 50, 75 and 90 percent for today and
 * C, each moved back to the cut at or before it. Today and C are the gate's runs ({@code gate} true); E is
 * information only, as is, on the first film, a SOFTWARE-mode run.
 */
final class FloorSpeedPlans {

    static final String MEDIA_ROOT = "/media/";
    static final String OUTPUT_ROOT = "/app/cache/floor-speed/";
    static final String FFMPEG = "ffmpeg";
    static final int THREADS = 2;
    static final int FLOOR_HEIGHT = 352;
    static final String FLOOR_ID = "352p";
    static final List<Integer> SEEK_PERCENTS = List.of(10, 25, 50, 75, 90);

    private static final Pattern NAME = Pattern.compile("[A-Za-z0-9_-]{1,40}");
    private static final JsonMapper JSON = JsonMapper.builder().build();

    /** One film's row of the export. */
    record Film(String label, String path, String cuts, long durationMs, Double fps, int height, String codec,
                String pixelFormat) {
    }

    /** One run: its name, what it is, and the plan it was built from. */
    record Run(String name, String film, String variant, String kind, Integer seekPercent, boolean gate,
               TranscodePlan plan, List<String> args) {
    }

    private FloorSpeedPlans() {
    }

    // ---- CSV -------------------------------------------------------------------------------------------------

    /** Reads every {@code *.csv} in the directory, in name order. */
    static List<Film> readFilms(Path inputDir) throws IOException {
        List<Path> files;
        try (Stream<Path> list = Files.list(inputDir)) {
            files = list.filter(file -> file.getFileName().toString().endsWith(".csv")).sorted().toList();
        }
        List<Film> films = new ArrayList<>();
        for (Path file : files) {
            String name = file.getFileName().toString();
            films.addAll(parseFilms(name.substring(0, name.length() - ".csv".length()),
                Files.readString(file, StandardCharsets.UTF_8)));
        }
        if (films.isEmpty()) {
            throw new IllegalArgumentException("no film rows in " + inputDir);
        }
        List<String> labels = films.stream().map(Film::label).toList();
        if (labels.stream().distinct().count() != labels.size()) {
            throw new IllegalArgumentException("two films have the same label: " + labels);
        }
        return films;
    }

    /** The films of one CSV text: a header row, then one row per film. */
    static List<Film> parseFilms(String defaultLabel, String csv) {
        List<List<String>> records = parseRecords(csv);
        if (records.isEmpty()) {
            return List.of();
        }
        List<String> header = records.get(0);
        List<Film> films = new ArrayList<>();
        for (List<String> row : records.subList(1, records.size())) {
            if (!NAME.matcher(defaultLabel).matches()) {
                throw new IllegalArgumentException("a film label must be letters, digits, - or _: " + defaultLabel);
            }
            String fps = cell(header, row, "fps");
            films.add(new Film(defaultLabel, cell(header, row, "path"), cell(header, row, "cuts"),
                Long.parseLong(cell(header, row, "duration_ms")), fps.isEmpty() ? null : Double.valueOf(fps),
                Integer.parseInt(cell(header, row, "height")), cell(header, row, "codec"),
                cell(header, row, "pixel_format")));
        }
        return films;
    }

    private static String cell(List<String> header, List<String> row, String column) {
        int index = header.indexOf(column);
        if (index < 0) {
            throw new IllegalArgumentException("the CSV has no column " + column);
        }
        if (index >= row.size()) {
            throw new IllegalArgumentException("a row has no " + column);
        }
        return row.get(index).trim();
    }

    /**
     * RFC 4180: comma-separated fields, a field in double quotes may hold commas, line breaks and {@code ""} for a
     * quote; rows end in LF or CRLF; blank lines are skipped.
     */
    static List<List<String>> parseRecords(String text) {
        List<List<String>> records = new ArrayList<>();
        List<String> row = new ArrayList<>();
        StringBuilder field = new StringBuilder();
        boolean quoted = false;
        boolean any = false;
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (quoted) {
                if (c == '"' && i + 1 < text.length() && text.charAt(i + 1) == '"') {
                    field.append('"');
                    i++;
                } else if (c == '"') {
                    quoted = false;
                } else {
                    field.append(c);
                }
            } else if (c == '"') {
                quoted = true;
                any = true;
            } else if (c == ',') {
                row.add(field.toString());
                field.setLength(0);
                any = true;
            } else if (c == '\n' || c == '\r') {
                if (c == '\r' && i + 1 < text.length() && text.charAt(i + 1) == '\n') {
                    i++;
                }
                if (any) {
                    row.add(field.toString());
                    records.add(row);
                }
                row = new ArrayList<>();
                field.setLength(0);
                any = false;
            } else {
                field.append(c);
                any = true;
            }
        }
        if (quoted) {
            throw new IllegalArgumentException("the CSV ends inside a quoted field");
        }
        if (any) {
            row.add(field.toString());
            records.add(row);
        }
        return records;
    }

    // ---- Plans -----------------------------------------------------------------------------------------------

    /** Every run of the kit for these films, in the order to run them. */
    static List<Run> runs(List<Film> films) {
        List<Run> runs = new ArrayList<>();
        for (int i = 0; i < films.size(); i++) {
            Film film = films.get(i);
            CutList cuts = CutList.parse(film.cuts(), film.durationMs());
            boolean hardware = SourceFormat.isH264Yuv420(film.codec(), film.pixelFormat());
            List<Rung> floor352 = withFloor(Ladder.forSource(film.height(), 0, film.codec(), film.pixelFormat(),
                () -> cuts, EncoderMode.VAAPI));
            List<Rung> today = withFloor240(floor352);
            runs.add(run(film, cuts, "today", "whole", null, true, today, EncoderMode.VAAPI, FloorEncoder.VAAPI, 0));
            runs.add(run(film, cuts, "c", "whole", null, true, floor352, EncoderMode.VAAPI, FloorEncoder.X264, 0));
            if (hardware) {
                runs.add(run(film, cuts, "e", "whole", null, false, floor352, EncoderMode.VAAPI, FloorEncoder.VAAPI,
                    0));
            }
            for (int percent : SEEK_PERCENTS) {
                int segment = cuts.segmentAt(film.durationMs() * percent / 100);
                runs.add(run(film, cuts, "today", "seek", percent, true, today, EncoderMode.VAAPI,
                    FloorEncoder.VAAPI, segment));
                runs.add(run(film, cuts, "c", "seek", percent, true, floor352, EncoderMode.VAAPI, FloorEncoder.X264,
                    segment));
            }
            if (i == 0) {
                List<Rung> software = withFloor(Ladder.forSource(film.height(), 0, film.codec(),
                    film.pixelFormat(), () -> cuts, EncoderMode.SOFTWARE));
                runs.add(run(film, cuts, "software", "whole", null, false, software, EncoderMode.SOFTWARE,
                    FloorEncoder.X264, 0));
            }
        }
        return List.copyOf(runs);
    }

    /** The ladder with its 250k floor at 352 lines instead (only when 352 is below the ladder's top). */
    static List<Rung> withFloor(List<Rung> ladder) {
        List<Rung> rungs = new ArrayList<>(ladder);
        int last = rungs.size() - 1;
        if (last > 0 && rungs.get(last).isFloor() && FLOOR_HEIGHT < rungs.get(0).height()) {
            rungs.set(last, new Rung(FLOOR_ID, FLOOR_HEIGHT, Rung.FLOOR_VIDEO_BITRATE, false));
        }
        return rungs;
    }

    /** Today's ladder before the 352p floor: a 352p floor goes back to the 240p one at the same bitrate. */
    static List<Rung> withFloor240(List<Rung> ladder) {
        List<Rung> rungs = new ArrayList<>(ladder);
        int last = rungs.size() - 1;
        if (last > 0 && FLOOR_ID.equals(rungs.get(last).id())) {
            rungs.set(last, new Rung(Ladder.Q_240, 240, Rung.FLOOR_VIDEO_BITRATE, false));
        }
        return rungs;
    }

    /** The ladder's floor rung: its last rung that is one, or its last rung when none is. */
    static Rung floorOf(List<Rung> ladder) {
        for (int i = ladder.size() - 1; i >= 0; i--) {
            if (ladder.get(i).isFloor()) {
                return ladder.get(i);
            }
        }
        return ladder.get(ladder.size() - 1);
    }

    private static Run run(Film film, CutList cuts, String variant, String kind, Integer percent, boolean gate,
                           List<Rung> rungs, EncoderMode mode, FloorEncoder encoder, int startSegment) {
        String name = film.label() + "-" + variant + "-" + (percent == null ? kind : "seek" + percent);
        Path source = Path.of(film.path().startsWith("/") ? film.path() : MEDIA_ROOT + film.path());
        TranscodePlan plan = new TranscodePlan(source, Path.of(OUTPUT_ROOT + name), rungs, 0, cuts, startSegment,
            mode, THREADS, film.fps(), SourceFormat.isH264Yuv420(film.codec(), film.pixelFormat()),
            TranscodePlan.DEFAULT_DEVICE, 0, 0, false, encoder);
        return new Run(name, film.label(), variant, kind, percent, gate, plan,
            FfmpegCommandBuilder.build(FFMPEG, plan));
    }

    // ---- Output ----------------------------------------------------------------------------------------------

    /** Writes {@code plans.json}, {@code runs.txt} and {@code args/} under the directory. */
    static void write(Path outputDir, List<Film> films) throws IOException {
        List<Run> runs = runs(films);
        Path args = outputDir.resolve("args");
        Files.createDirectories(args);
        Map<String, Object> filmMap = new LinkedHashMap<>();
        for (Film film : films) {
            CutList cuts = CutList.parse(film.cuts(), film.durationMs());
            List<Long> starts = new ArrayList<>();
            for (int n = 0; n < cuts.segmentCount(); n++) {
                starts.add(cuts.startMs(n));
            }
            Map<String, Object> entry = new LinkedHashMap<>();
            entry.put("durationMs", film.durationMs());
            entry.put("cuts", starts);
            entry.put("hardwareDecode", SourceFormat.isH264Yuv420(film.codec(), film.pixelFormat()));
            filmMap.put(film.label(), entry);
        }
        List<Object> runList = new ArrayList<>();
        StringBuilder names = new StringBuilder();
        for (Run run : runs) {
            TranscodePlan plan = run.plan();
            String floor = floorOf(plan.rungs()).id();
            List<String> rungIds = plan.rungs().stream().map(Rung::id).toList();
            Map<String, Object> entry = new LinkedHashMap<>();
            entry.put("run", run.name());
            entry.put("film", run.film());
            entry.put("variant", run.variant());
            entry.put("kind", run.kind());
            entry.put("seekPercent", run.seekPercent());
            entry.put("gate", run.gate());
            entry.put("floorRung", floor);
            entry.put("rungs", rungIds);
            entry.put("startSegment", plan.startNumber());
            entry.put("args", run.args());
            runList.add(entry);
            names.append(run.name()).append('\n');
            Files.write(args.resolve(run.name() + ".args"), nulSeparated(run.args()));
            Files.writeString(args.resolve(run.name() + ".info"), "kind=" + run.kind() + "\nfloor=" + floor
                + "\nrungs=" + String.join(" ", rungIds) + "\nstartNumber=" + plan.startNumber() + "\n",
                StandardCharsets.UTF_8);
        }
        Map<String, Object> root = new LinkedHashMap<>();
        root.put("films", filmMap);
        root.put("runs", runList);
        Files.writeString(outputDir.resolve("plans.json"),
            JSON.writerWithDefaultPrettyPrinter().writeValueAsString(root) + "\n", StandardCharsets.UTF_8);
        Files.writeString(outputDir.resolve("runs.txt"), names.toString(), StandardCharsets.UTF_8);
    }

    private static byte[] nulSeparated(List<String> args) {
        StringBuilder text = new StringBuilder();
        for (String arg : args) {
            text.append(arg).append('\0');
        }
        return text.toString().getBytes(StandardCharsets.UTF_8);
    }
}
