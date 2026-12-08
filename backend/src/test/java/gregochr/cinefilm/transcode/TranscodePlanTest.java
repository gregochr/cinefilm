package gregochr.cinefilm.transcode;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;

class TranscodePlanTest {

    private static final Rung ORIGINAL = new Rung("original", 1080, 8_000_000, true);
    private static final CutList CUTS = CutList.parse("0,4000", 8000);
    private static final Path SOURCE = Path.of("/films/a.mp4");
    private static final Path OUT = Path.of("/cache/hls/abc");

    @Test
    void theShortConstructorsDefaultTheFloorEncoderToVaapi() {
        TranscodePlan nine = new TranscodePlan(SOURCE, OUT, List.of(ORIGINAL), 0, CUTS, 0, EncoderMode.VAAPI, 2, 25.0);
        TranscodePlan eleven = new TranscodePlan(SOURCE, OUT, List.of(ORIGINAL), 0, CUTS, 0, EncoderMode.VAAPI, 2,
            25.0, false, "/dev/dri/renderD129");
        TranscodePlan fourteen = new TranscodePlan(SOURCE, OUT, List.of(ORIGINAL), 0, CUTS, 0, EncoderMode.VAAPI, 2,
            25.0, true, "/dev/dri/renderD128", 1000, 1, true);

        assertThat(nine.floorEncoder()).isEqualTo(FloorEncoder.VAAPI);
        assertThat(eleven.floorEncoder()).isEqualTo(FloorEncoder.VAAPI);
        assertThat(fourteen.floorEncoder()).isEqualTo(FloorEncoder.VAAPI);
        assertThat(fourteen.partStartMs()).isEqualTo(1000);
        assertThat(fourteen.firstSegment()).isEqualTo(1);
        assertThat(fourteen.padAudio()).isTrue();
    }

    @Test
    void theFullConstructorKeepsTheFloorEncoder() {
        TranscodePlan plan = new TranscodePlan(SOURCE, OUT, List.of(ORIGINAL), 0, CUTS, 0, EncoderMode.VAAPI, 2, 25.0,
            true, "/dev/dri/renderD128", 0, 0, false, FloorEncoder.X264);

        assertThat(plan.floorEncoder()).isEqualTo(FloorEncoder.X264);
    }

    @Test
    void aMissingFloorEncoderIsRefused() {
        List<Rung> rungs = List.of(ORIGINAL);
        assertThatThrownBy(() -> new TranscodePlan(SOURCE, OUT, rungs, 0, CUTS, 0, EncoderMode.VAAPI, 2, 25.0, true,
            "/dev/dri/renderD128", 0, 0, false, null)).isInstanceOf(IllegalArgumentException.class)
            .hasMessage("floorEncoder must not be null");
    }
}
