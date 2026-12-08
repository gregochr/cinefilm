package gregochr.cinefilm.transcode.speedkit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import gregochr.cinefilm.transcode.CutList;
import gregochr.cinefilm.transcode.EncoderMode;
import gregochr.cinefilm.transcode.FfmpegCommandBuilder;
import gregochr.cinefilm.transcode.FloorEncoder;
import gregochr.cinefilm.transcode.Rung;
import gregochr.cinefilm.transcode.TranscodePlan;
import gregochr.cinefilm.transcode.speedkit.FloorSpeedPlans.Film;
import gregochr.cinefilm.transcode.speedkit.FloorSpeedPlans.Run;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

class FloorSpeedPlansTest {

    private static final String HEADER = "path,cuts,duration_ms,fps,height,codec,pixel_format\n";
    private static final String CUTS = "0,4000,8000,12000,16000,20000,24000,28000,32000,36000";
    /** A path with a comma, as a real library can hold. */
    private static final String F1_ROW = "\"Sample, Folder/F1.mkv\",\"" + CUTS + "\",40000,23.976,1080,H.264,yuv420p\n";
    private static final String F2_ROW = "F2.mkv,\"" + CUTS + "\",40000,,1080,HEVC,yuv420p10le\n";
    private static final JsonMapper JSON = JsonMapper.builder().build();

    private static Film film(String label, String codec, String pixelFormat, int height) {
        return new Film(label, label + ".mkv", CUTS, 40_000, 25.0, height, codec, pixelFormat);
    }

    private static List<String> names(List<Run> runs) {
        return runs.stream().map(Run::name).toList();
    }

    private static Run named(List<Run> runs, String name) {
        return runs.stream().filter(run -> run.name().equals(name)).findFirst().orElseThrow();
    }

    private static TranscodePlan reference(Path source, String run, List<Rung> rungs, int start, EncoderMode mode,
                                           Double fps, boolean hardware, FloorEncoder encoder) {
        return new TranscodePlan(source, Path.of("/app/cache/floor-speed/" + run), rungs, 0, CutList.parse(CUTS,
            40_000), start, mode, 2, fps, hardware, "/dev/dri/renderD128", 0, 0, false, encoder);
    }

    private static final List<Rung> TODAY = List.of(new Rung("original", 1080, 5_000_000, true),
        new Rung("720p", 720, 2_500_000, false), new Rung("480p", 480, 1_000_000, false),
        new Rung("360p", 360, 600_000, false), new Rung("240p", 240, 250_000, false));
    private static final List<Rung> FLOOR_352 = List.of(TODAY.get(0), TODAY.get(1), TODAY.get(2), TODAY.get(3),
        new Rung("352p", 352, 250_000, false));

    // ---- CSV -------------------------------------------------------------------------------------------------

    @Test
    void readsAQuotedPathWithACommaAndTheCutsAsOneField(@TempDir Path dir) throws IOException {
        Files.writeString(dir.resolve("F1.csv"), HEADER + F1_ROW);
        Files.writeString(dir.resolve("F2.csv"), HEADER + F2_ROW);
        Files.writeString(dir.resolve("notes.txt"), "not a CSV");

        List<Film> films = FloorSpeedPlans.readFilms(dir);

        assertThat(films).containsExactly(
            new Film("F1", "Sample, Folder/F1.mkv", CUTS, 40_000, 23.976, 1080, "H.264", "yuv420p"),
            new Film("F2", "F2.mkv", CUTS, 40_000, null, 1080, "HEVC", "yuv420p10le"));
    }

    @Test
    void readsEscapedQuotesLineBreaksCrlfAndBlankLines() {
        List<List<String>> records = FloorSpeedPlans.parseRecords("a,\"b \"\"q\"\", c\"\r\n\r\n\"x\ny\",,z\r\nlast,1");

        assertThat(records).containsExactly(List.of("a", "b \"q\", c"), List.of("x\ny", "", "z"),
            List.of("last", "1"));
        assertThat(FloorSpeedPlans.parseRecords("")).isEmpty();
        assertThat(FloorSpeedPlans.parseFilms("x", "")).isEmpty();
    }

    @Test
    void refusesBadInput(@TempDir Path dir) throws IOException {
        assertThatThrownBy(() -> FloorSpeedPlans.parseRecords("a,\"open")).hasMessageContaining("quoted");
        assertThatThrownBy(() -> FloorSpeedPlans.parseFilms("F1", "path\nx")).hasMessageContaining("no column");
        assertThatThrownBy(() -> FloorSpeedPlans.parseFilms("F1", HEADER + "x.mkv\n")).hasMessageContaining(
            "a row has no");
        assertThatThrownBy(() -> FloorSpeedPlans.parseFilms("a b", HEADER + F1_ROW)).hasMessageContaining("label");
        assertThatThrownBy(() -> FloorSpeedPlans.readFilms(dir)).hasMessageContaining("no film rows");
        Files.writeString(dir.resolve("F1.csv"), HEADER + F1_ROW + F1_ROW);
        assertThatThrownBy(() -> FloorSpeedPlans.readFilms(dir)).hasMessageContaining("same label");
    }

    // ---- Runs ------------------------------------------------------------------------------------------------

    @Test
    void listsTheRunsOfEachFilmInOrderWithTheInformationRunsOnTheFirstOnly() {
        List<Run> runs = FloorSpeedPlans.runs(List.of(film("F1", "H.264", "yuv420p", 1080),
            film("F2", "HEVC", "yuv420p10le", 1080)));

        assertThat(names(runs)).containsExactly(
            "F1-today-whole", "F1-c-whole", "F1-e-whole",
            "F1-today-seek10", "F1-c-seek10", "F1-today-seek25", "F1-c-seek25", "F1-today-seek50", "F1-c-seek50",
            "F1-today-seek75", "F1-c-seek75", "F1-today-seek90", "F1-c-seek90",
            "F1-software-whole", "F1-today-pinned-whole", "F1-c-pinned-whole",
            "F2-today-whole", "F2-c-whole",
            "F2-today-seek10", "F2-c-seek10", "F2-today-seek25", "F2-c-seek25", "F2-today-seek50", "F2-c-seek50",
            "F2-today-seek75", "F2-c-seek75", "F2-today-seek90", "F2-c-seek90");
        assertThat(runs.stream().filter(run -> !run.gate()).map(Run::name)).containsExactly("F1-e-whole",
            "F1-software-whole", "F1-today-pinned-whole", "F1-c-pinned-whole");
    }

    @Test
    void everyArgumentListIsTheBuilderOutputForTheRunsPlan() {
        Path source = Path.of("/media/F1.mkv");
        List<Run> runs = FloorSpeedPlans.runs(List.of(film("F1", "H.264", "yuv420p", 1080)));

        assertThat(named(runs, "F1-today-whole").args()).isEqualTo(FfmpegCommandBuilder.build("ffmpeg",
            reference(source, "F1-today-whole", TODAY, 0, EncoderMode.VAAPI, 25.0, true, FloorEncoder.VAAPI)));
        assertThat(named(runs, "F1-c-whole").args()).isEqualTo(FfmpegCommandBuilder.build("ffmpeg",
            reference(source, "F1-c-whole", FLOOR_352, 0, EncoderMode.VAAPI, 25.0, true, FloorEncoder.X264)));
        assertThat(named(runs, "F1-e-whole").args()).isEqualTo(FfmpegCommandBuilder.build("ffmpeg",
            reference(source, "F1-e-whole", FLOOR_352, 0, EncoderMode.VAAPI, 25.0, true, FloorEncoder.VAAPI)));
        assertThat(named(runs, "F1-c-pinned-whole").args()).isEqualTo(FfmpegCommandBuilder.build("ffmpeg",
            reference(source, "F1-c-pinned-whole", List.of(FLOOR_352.get(4)), 0, EncoderMode.VAAPI, 25.0, true,
                FloorEncoder.X264)));
        assertThat(named(runs, "F1-today-pinned-whole").plan().rungs()).containsExactly(TODAY.get(4));
    }

    @Test
    void theThreeVariantsEncodeTheFloorAsTheKitSays() {
        List<Run> runs = FloorSpeedPlans.runs(List.of(film("F1", "H.264", "yuv420p", 1080)));
        List<String> today = named(runs, "F1-today-whole").args();
        List<String> c = named(runs, "F1-c-whole").args();
        List<String> e = named(runs, "F1-e-whole").args();

        assertThat(today).doesNotContain("libx264", "-maxrate").contains("h264_vaapi");
        assertThat(String.join(" ", today)).contains("scale_vaapi=w=-2:h=240").doesNotContain("352");
        assertThat(String.join(" ", c)).contains("hwdownload,format=nv12,scale=w=-2:h=352:flags=lanczos,"
            + "format=yuv420p", "-c:v libx264 -preset veryfast -tune film", "-maxrate 300000 -bufsize 500000")
            .contains("/app/cache/floor-speed/F1-c-whole/352p/seg-%d.ts");
        assertThat(String.join(" ", e)).contains("scale_vaapi=w=-2:h=352").doesNotContain("libx264", "-maxrate");
    }

    @Test
    void aSoftwareDecodeFilmGetsNoERunAndItsFloorScalesOnTheCpuAfterNoDownload() {
        List<Run> runs = FloorSpeedPlans.runs(List.of(film("F1", "HEVC", "yuv420p10le", 1080)));

        assertThat(names(runs)).doesNotContain("F1-e-whole").contains("F1-c-whole");
        String c = String.join(" ", named(runs, "F1-c-whole").args());
        assertThat(c).contains("scale=w=-2:h=352:flags=lanczos,format=yuv420p").doesNotContain("hwdownload",
            "-hwaccel");
        assertThat(named(runs, "F1-today-whole").args()).containsSequence("-vaapi_device", "/dev/dri/renderD128");
    }

    @Test
    void aSeekRunStartsAtTheCutAtOrBeforeThePercentageOfTheDuration() {
        List<Run> runs = FloorSpeedPlans.runs(List.of(film("F1", "H.264", "yuv420p", 1080)));

        // 10% = 4,000 (a cut), 25% = 10,000 (cut 8,000), 50% = 20,000, 75% = 30,000 (cut 28,000), 90% = 36,000.
        assertThat(List.of(10, 25, 50, 75, 90)).extracting(p -> named(runs, "F1-c-seek" + p).plan().startSegment())
            .containsExactly(1, 2, 5, 7, 9);
        assertThat(named(runs, "F1-today-seek25").plan().startSegment()).isEqualTo(2);
        assertThat(named(runs, "F1-c-seek25").args()).containsSequence("-noaccurate_seek", "-ss", "8.001");
        assertThat(named(runs, "F1-c-whole").args()).doesNotContain("-ss");
    }

    @Test
    void aRelativePathGetsTheMediaRootAndAContainerPathIsKept() {
        Film relative = new Film("F1", "a, b/F1.mkv", CUTS, 40_000, null, 1080, "H.264", "yuv420p");
        Film absolute = new Film("F2", "/mnt/x/F2.mkv", CUTS, 40_000, null, 1080, "H.264", "yuv420p");

        List<Run> runs = FloorSpeedPlans.runs(List.of(relative, absolute));

        assertThat(named(runs, "F1-c-whole").args()).containsSequence("-i", "/media/a, b/F1.mkv");
        assertThat(named(runs, "F2-c-whole").args()).containsSequence("-i", "/mnt/x/F2.mkv");
    }

    @Test
    void aShortSourceKeepsItsOwnFloorAndALadderWithoutOneIsLeftAlone() {
        List<Rung> small = List.of(new Rung("original", 300, 1_000_000, true), new Rung("240p", 240, 250_000,
            false));
        List<Rung> noFloor = List.of(new Rung("240p", 240, 400_000, false));

        assertThat(FloorSpeedPlans.withFloor(small)).isEqualTo(small);
        assertThat(FloorSpeedPlans.withFloor(noFloor)).isEqualTo(noFloor);
        assertThat(FloorSpeedPlans.withFloor(TODAY)).isEqualTo(FLOOR_352);
        assertThat(FloorSpeedPlans.floorOf(TODAY)).isEqualTo(TODAY.get(4));
        assertThat(FloorSpeedPlans.floorOf(noFloor)).isEqualTo(noFloor.get(0));
    }

    // ---- Output ----------------------------------------------------------------------------------------------

    @Test
    void writesThePlansTheRunListAndOneNulSeparatedArgumentFileAndInfoFilePerRun(@TempDir Path dir)
        throws IOException {
        List<Film> films = FloorSpeedPlans.parseFilms("F1", HEADER + F1_ROW);
        List<Run> runs = FloorSpeedPlans.runs(films);

        FloorSpeedPlans.write(dir, films);

        JsonNode root = JSON.readTree(Files.readString(dir.resolve("plans.json")));
        assertThat(root.get("films").get("F1").get("durationMs").asLong()).isEqualTo(40_000);
        assertThat(root.get("films").get("F1").get("hardwareDecode").asBoolean()).isTrue();
        assertThat(root.get("films").get("F1").get("cuts")).hasSize(10);
        assertThat(root.get("films").get("F1").get("cuts").get(9).asLong()).isEqualTo(36_000);
        assertThat(root.get("runs")).hasSize(runs.size());
        JsonNode c = root.get("runs").get(1);
        assertThat(c.get("run").asText()).isEqualTo("F1-c-whole");
        assertThat(c.get("film").asText()).isEqualTo("F1");
        assertThat(c.get("variant").asText()).isEqualTo("c");
        assertThat(c.get("kind").asText()).isEqualTo("whole");
        assertThat(c.get("seekPercent").isNull()).isTrue();
        assertThat(c.get("gate").asBoolean()).isTrue();
        assertThat(c.get("floorRung").asText()).isEqualTo("352p");
        assertThat(c.get("rungs")).extracting(JsonNode::asText).containsExactly("original", "720p", "480p", "360p",
            "352p");
        assertThat(c.get("args")).extracting(JsonNode::asText).isEqualTo(runs.get(1).args());
        JsonNode seek = root.get("runs").get(5);
        assertThat(seek.get("run").asText()).isEqualTo("F1-today-seek25");
        assertThat(seek.get("seekPercent").asInt()).isEqualTo(25);
        assertThat(seek.get("startSegment").asInt()).isEqualTo(2);
        assertThat(root.get("runs").get(runs.size() - 3).get("gate").asBoolean()).isFalse();

        assertThat(Files.readAllLines(dir.resolve("runs.txt"))).isEqualTo(names(runs));
        for (Run run : runs) {
            String raw = Files.readString(dir.resolve("args").resolve(run.name() + ".args"), StandardCharsets.UTF_8);
            List<String> fields = new ArrayList<>(Arrays.asList(raw.split("\0", -1)));
            assertThat(fields.remove(fields.size() - 1)).isEmpty();
            assertThat(fields).isEqualTo(run.args()).containsSequence("-i", "/media/Sample, Folder/F1.mkv");
        }
        assertThat(Files.readString(dir.resolve("args/F1-c-whole.info"))).isEqualTo(
            "kind=whole\nfloor=352p\nrungs=original 720p 480p 360p 352p\nstartNumber=0\n");
        assertThat(Files.readString(dir.resolve("args/F1-c-seek50.info"))).startsWith("kind=seek\n").endsWith(
            "startNumber=5\n");
        assertThat(Files.readString(dir.resolve("args/F1-today-pinned-whole.info"))).isEqualTo(
            "kind=whole\nfloor=240p\nrungs=240p\nstartNumber=0\n");
    }
}
