package gregochr.cinefilm.tint;

import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.image.BufferedImage;
import java.util.Locale;

/**
 * The tint of a backdrop: its dominant hue, made dark and quiet. The image is scaled to at most 64 px wide;
 * near-black, near-white and grey pixels are ignored; the rest are weighed by saturation in 24 hue bins and the
 * winning bin's mean hue is taken. The output has saturation at most 0.35 and lightness 0.14, so white text at 66%
 * stays readable on it.
 */
public final class BackdropTint {

    /** The tint of a backdrop with no colour to speak of, or none that could be read. */
    public static final String NEUTRAL = "#141416";

    private static final int MAX_WIDTH = 64;
    private static final int BINS = 24;
    private static final double BIN_DEGREES = 360.0 / BINS;
    private static final double NEAR_BLACK = 0.12;
    private static final double NEAR_WHITE = 0.90;
    private static final double GREY = 0.20;
    private static final double MIN_COLOURED = 0.05;
    private static final double MAX_SATURATION = 0.35;
    private static final double LIGHTNESS = 0.14;

    private BackdropTint() {
    }

    /**
     * The tint of an image.
     *
     * @param image the backdrop
     * @return {@code #RRGGBB}; {@link #NEUTRAL} when under 5% of the pixels have a colour
     */
    public static String of(BufferedImage image) {
        BufferedImage small = shrink(image);
        double[] weights = new double[BINS];
        double[] hues = new double[BINS];
        int[] counts = new int[BINS];
        int coloured = 0;
        for (int y = 0; y < small.getHeight(); y++) {
            for (int x = 0; x < small.getWidth(); x++) {
                int rgb = small.getRGB(x, y);
                double r = (rgb >> 16 & 0xff) / 255.0;
                double g = (rgb >> 8 & 0xff) / 255.0;
                double b = (rgb & 0xff) / 255.0;
                double max = Math.max(r, Math.max(g, b));
                double min = Math.min(r, Math.min(g, b));
                double lightness = (max + min) / 2;
                if (lightness < NEAR_BLACK || lightness > NEAR_WHITE) {
                    continue;
                }
                double saturation = (max - min) / (1 - Math.abs(2 * lightness - 1));
                if (saturation < GREY) {
                    continue;
                }
                double hue = hue(r, g, b, max, max - min);
                int bin = (int) (hue / BIN_DEGREES);
                weights[bin] += saturation;
                hues[bin] += hue * saturation;
                counts[bin]++;
                coloured++;
            }
        }
        if (coloured < MIN_COLOURED * small.getWidth() * small.getHeight()) {
            return NEUTRAL;
        }
        int best = 0;
        for (int bin = 1; bin < BINS; bin++) {
            if (weights[bin] > weights[best]) {
                best = bin;
            }
        }
        return hex(hues[best] / weights[best], Math.min(MAX_SATURATION, weights[best] / counts[best]));
    }

    private static BufferedImage shrink(BufferedImage image) {
        int width = Math.min(MAX_WIDTH, image.getWidth());
        int height = (int) Math.max(1, Math.round((double) image.getHeight() * width / image.getWidth()));
        BufferedImage small = new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB);
        Graphics2D g = small.createGraphics();
        try {
            g.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BILINEAR);
            g.drawImage(image, 0, 0, width, height, null);
        } finally {
            g.dispose();
        }
        return small;
    }

    /** The hue in degrees, 0 up to 360, of a colour that is not grey. */
    private static double hue(double r, double g, double b, double max, double chroma) {
        double sextant;
        if (max == r) {
            sextant = (g - b) / chroma;
        } else if (max == g) {
            sextant = (b - r) / chroma + 2;
        } else {
            sextant = (r - g) / chroma + 4;
        }
        return (sextant * 60 + 360) % 360;
    }

    /** HSL to {@code #RRGGBB} at the fixed lightness; rounded inwards, so saturation never exceeds what was asked. */
    private static String hex(double hue, double saturation) {
        double chroma = (1 - Math.abs(2 * LIGHTNESS - 1)) * saturation;
        int high = (int) Math.floor((LIGHTNESS + chroma / 2) * 255);
        int low = (int) Math.ceil((LIGHTNESS - chroma / 2) * 255);
        double sextant = hue / 60;
        int middle = (int) Math.round(low + (high - low) * (1 - Math.abs(sextant % 2 - 1)));
        int[] rgb = switch ((int) sextant) {
            case 0 -> new int[] {high, middle, low};
            case 1 -> new int[] {middle, high, low};
            case 2 -> new int[] {low, high, middle};
            case 3 -> new int[] {low, middle, high};
            case 4 -> new int[] {middle, low, high};
            default -> new int[] {high, low, middle};
        };
        return String.format(Locale.ROOT, "#%02X%02X%02X", rgb[0], rgb[1], rgb[2]);
    }
}
