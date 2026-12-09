package gregochr.cinefilm.transcode;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;

class FloorEncoderTest {

    @Test
    void theSettingIsReadCaseInsensitivelyAndTrimmed() {
        assertThat(FloorEncoder.parse("x264")).isEqualTo(FloorEncoder.X264);
        assertThat(FloorEncoder.parse("X264")).isEqualTo(FloorEncoder.X264);
        assertThat(FloorEncoder.parse(" vaapi ")).isEqualTo(FloorEncoder.VAAPI);
    }

    @Test
    void anythingElseIsRefused() {
        assertThatThrownBy(() -> FloorEncoder.parse("nvenc")).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> FloorEncoder.parse("")).isInstanceOf(IllegalArgumentException.class);
    }
}
