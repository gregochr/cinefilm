package gregochr.cinefilm.tint;

import static org.assertj.core.api.Assertions.assertThat;

import java.awt.Color;
import java.awt.Graphics2D;
import java.awt.image.BufferedImage;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

/** The colour rule, on images drawn by the test. */
class BackdropTintTest {

    /** A one-row image of the colours given, one pixel each. */
    private static BufferedImage row(int... rgb) {
        BufferedImage image = new BufferedImage(rgb.length, 1, BufferedImage.TYPE_INT_RGB);
        for (int x = 0; x < rgb.length; x++) {
            image.setRGB(x, 0, rgb[x]);
        }
        return image;
    }

    @ParameterizedTest
    @CsvSource({
        "ff0000, #301818", "ffff00, #303018", "00ff00, #183018", "00ffff, #183030", "0000ff, #181830",
        "ff00ff, #301830", "ff8000, #302418"
    })
    void aPlainColourIsMadeDarkAndQuietAndKeepsItsHue(String colour, String tint) {
        assertThat(BackdropTint.of(row(Integer.parseInt(colour, 16)))).isEqualTo(tint);
    }

    @Test
    void theDominantHueWinsNotTheAverage() {
        assertThat(BackdropTint.of(row(0x0000ff, 0x0000ff, 0x0000ff, 0xff0000, 0xff0000))).isEqualTo("#181830");
    }

    @Test
    void theWinningBinsMeanHueIsTaken() {
        // Hues 0 and 14 (ff3b00) share the first bin: their mean is 7 degrees.
        assertThat(BackdropTint.of(row(0xff0000, 0xff3b00))).isEqualTo("#301B18");
    }

    @Test
    void saturationWeighsTheHuesSoOneVividPixelBeatsSeveralDullOnes() {
        // Dull blues have saturation 0.23: three weigh 0.69 and lose to one pure red (1), five weigh 1.15 and win.
        assertThat(BackdropTint.of(row(0x505080, 0x505080, 0x505080, 0xff0000))).isEqualTo("#301818");
        assertThat(BackdropTint.of(row(0x505080, 0x505080, 0x505080, 0x505080, 0x505080, 0xff0000)))
            .isEqualTo("#1C1C2B");
    }

    @Test
    void aDullColourStaysDull() {
        // Saturation 0.25, below the 0.35 ceiling.
        assertThat(BackdropTint.of(row(0x60a060))).isEqualTo("#1B2C1B");
    }

    /** Either side of each limit: a colour, then as many black pixels. */
    @ParameterizedTest
    @CsvSource({
        "3e0000, 0, #301818", "3d0000, 0, #141416",
        "ffcccc, 0, #301818", "ffcdcd, 0, #141416",
        "614040, 0, #2B1D1D", "5f4040, 0, #141416",
        "ff0000, 19, #301818", "ff0000, 20, #141416"
    })
    void nearBlackNearWhiteGreyAndUnderFivePerCentOfColourAreNeutral(String colour, int black, String tint) {
        int[] rgb = new int[black + 1];
        rgb[0] = Integer.parseInt(colour, 16);

        assertThat(BackdropTint.of(row(rgb))).isEqualTo(tint);
    }

    @Test
    void theImageIsScaledToSixtyFourWideBeforeItsColoursAreCounted() {
        // Red and cyan columns in turn: halved, each pair mixes to grey.
        BufferedImage striped = new BufferedImage(128, 2, BufferedImage.TYPE_INT_RGB);
        for (int x = 0; x < 128; x++) {
            striped.setRGB(x, 0, x % 2 == 0 ? 0xff0000 : 0x00ffff);
            striped.setRGB(x, 1, x % 2 == 0 ? 0xff0000 : 0x00ffff);
        }

        assertThat(BackdropTint.of(striped)).isEqualTo(BackdropTint.NEUTRAL);
    }

    @Test
    void aWideImageIsScaledDownAndATransparentOneCountsAsBlack() {
        BufferedImage wide = new BufferedImage(1280, 720, BufferedImage.TYPE_INT_RGB);
        Graphics2D g = wide.createGraphics();
        g.setColor(Color.BLUE);
        g.fillRect(0, 0, 1280, 720);
        g.dispose();

        assertThat(BackdropTint.of(wide)).isEqualTo("#181830");
        assertThat(BackdropTint.of(new BufferedImage(10, 10, BufferedImage.TYPE_INT_ARGB)))
            .isEqualTo(BackdropTint.NEUTRAL);
    }

    @Test
    void aVeryFlatImageStillHasARowToRead() {
        BufferedImage flat = new BufferedImage(640, 1, BufferedImage.TYPE_INT_RGB);
        for (int x = 0; x < 640; x++) {
            flat.setRGB(x, 0, 0xff0000);
        }

        assertThat(BackdropTint.of(flat)).isEqualTo("#301818");
    }

    private static double linear(double channel) {
        double c = channel / 255;
        return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    }

    private static double luminance(double r, double g, double b) {
        return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
    }

    @Test
    void whiteAt66PerCentIsReadableOnTheTintOfEveryHue() {
        for (int degrees = 0; degrees < 360; degrees++) {
            for (float saturation : new float[] {0.3f, 0.6f, 1f}) {
                String tint = BackdropTint.of(row(Color.HSBtoRGB(degrees / 360f, saturation, 0.8f)));
                Color ground = Color.decode(tint);
                double text = luminance(0.66 * 255 + 0.34 * ground.getRed(), 0.66 * 255 + 0.34 * ground.getGreen(),
                    0.66 * 255 + 0.34 * ground.getBlue());
                double back = luminance(ground.getRed(), ground.getGreen(), ground.getBlue());

                assertThat((text + 0.05) / (back + 0.05)).as("hue %d, %s", degrees, tint)
                    .isGreaterThanOrEqualTo(4.5);
            }
        }
    }
}
