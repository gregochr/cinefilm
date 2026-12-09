package gregochr.cinefilm.transcode;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

class RungTest {

    @Test
    void aTranscodedRungAtOrBelowTheFloorBitrateIsTheFloor() {
        assertThat(new Rung("240p", 240, 250_000, false).isFloor()).isTrue();
        assertThat(new Rung("240p", 240, 249_999, false).isFloor()).isTrue();
        assertThat(new Rung("352p", 352, 250_000, false).isFloor()).isTrue();
    }

    @Test
    void aRungAboveTheFloorBitrateIsNotTheFloor() {
        assertThat(new Rung("240p", 240, 250_001, false).isFloor()).isFalse();
        assertThat(new Rung("240p", 240, 400_000, false).isFloor()).isFalse();
        assertThat(new Rung("360p", 360, 600_000, false).isFloor()).isFalse();
    }

    @Test
    void aCopyRungIsNeverTheFloor() {
        assertThat(new Rung("original", 240, 250_000, true).isFloor()).isFalse();
        assertThat(new Rung("original", 240, 1, true).isFloor()).isFalse();
    }

    @Test
    void theFloorRateControlIsTwentyPercentAboveTheTargetWithAHalfMegabitBuffer() {
        assertThat(Rung.FLOOR_MAX_RATE).isEqualTo(300_000);
        assertThat(Rung.FLOOR_BUFSIZE).isEqualTo(500_000);
        assertThat(Rung.FLOOR_MAX_RATE).isEqualTo(Math.round(Rung.FLOOR_VIDEO_BITRATE * 1.2));
    }
}
