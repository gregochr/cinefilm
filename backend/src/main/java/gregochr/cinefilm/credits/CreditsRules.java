package gregochr.cinefilm.credits;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.json.JsonMapper;

/**
 * The detection thresholds a tuning sweep may change: the frame classifier, the motion tests and the finder's run
 * limits. {@link #DEFAULTS} is what the product runs; the replay tool builds a copy with {@link #with} to score a
 * changed value on banked frames. Each is biased to "late or nothing": a missed credits start costs the fallback, an
 * early one interrupts the film. Values the frame reader or the bank depend on stay in {@link CreditsTuning}.
 *
 * @param peakPercentile the peak is the luma at this share of all pixels, so a few specks do not set it
 * @param peakFloor the peak never drops below this, so an all-dark window cannot make noise look bright
 * @param darkFraction a pixel is dark below this share of the peak
 * @param darkMinLuma a pixel is never dark above this luma regardless of the peak (limited-range black is 16)
 * @param brightFraction a pixel is bright above this share of the peak
 * @param sharpEdgeFraction the pixel beside a text run must be at or below this share of the peak for a sharp edge
 * @param thinRunWidthFraction a text run is at most this share of the active width wide...
 * @param thinRunMinPx ...but never allowed to be narrower than this many pixels
 * @param minRunsPerTextRow a row only counts as a line of text with at least this many thin, sharp runs
 * @param centralMarginFraction the central band is the width minus this share at each side (the central 70%)
 * @param textLikeShare at least this share of the bright pixels must be central text for a text-like frame
 * @param textLimitPercentile a dark frame measures its text against its own luma at this percentile
 * @param subtitleBandStart the subtitle band starts this share of the way down the active height
 * @param subtitleMinShare a frame is not text-like when at least this share of its text pixels lie in the band
 * @param blackDarkShare a frame is {@code BLACK} from this dark share
 * @param textDarkShare a frame is {@code TEXT_ON_DARK} from this dark share
 * @param textBrightMin ...with a bright share of at least this...
 * @param textBrightMax ...and at most this
 * @param motionMinFrames fewer frames than this cannot show motion
 * @param motionMinNonPictureShare at least this share of the frames must not be picture
 * @param motionMinTextShare at least this share of the frames must be text on dark
 * @param crawlMaxShiftShare the largest crawl step per frame, as a share of the active height
 * @param crawlMatchMaxError a shifted row profile matches when its relative error is at most this
 * @param crawlBetterThanStill ...and its error is at most this share of the unshifted error
 * @param crawlMinMovingShare at least this share of the pairs showing any text must move for a crawl
 * @param crawlSteadyShare at least this share of the moving pairs must step by the median amount, give or take one
 * @param cardChangeDiffFraction a pixel changed when it differs by more than this share of the peak
 * @param cardChangeMinShare a pair changed abruptly when at least this share of the pixels changed
 * @param cardStillMaxShare a pair is still when at most this share of the pixels changed
 * @param cardChangeTextShare the changed pixels must be at least this share of the larger frame's bright pixels
 * @param cardMinChanges cards need at least this many abrupt changes
 * @param cardMinStillShare at least this share of the pairs must be still for cards
 * @param maxPictureGapMs the longest stretch of picture allowed inside the credits run or after it
 * @param minRunMs the run must last at least this long...
 * @param minTextMs ...with at least this much text on dark
 * @param crawlSteadyTolerancePx a pair is steady when its shift is within this many pixels of the median shift
 * @param crawlAliasGuard 0 is off; above 0, among the shifts whose error is within this share of the best, the
 *     smallest is chosen, so a line matching the next line down is not taken for a faster crawl
 * @param motionFrameTextLimit 0 thresholds each frame's row profile at the window's peak; 1 at that frame's own text
 *     limit, so a dim crawl in a window with one bright frame still shows
 * @param cardFadePairs card changes are measured between a text frame and the one this many text frames earlier (1
 *     is consecutive frames), so a fade over several frames registers as one change
 */
public record CreditsRules(
    double peakPercentile, int peakFloor, double darkFraction, int darkMinLuma, double brightFraction,
    double sharpEdgeFraction, double thinRunWidthFraction, int thinRunMinPx, int minRunsPerTextRow,
    double centralMarginFraction, double textLikeShare, double textLimitPercentile, double subtitleBandStart,
    double subtitleMinShare, double blackDarkShare, double textDarkShare, double textBrightMin,
    double textBrightMax, int motionMinFrames, double motionMinNonPictureShare, double motionMinTextShare,
    double crawlMaxShiftShare, double crawlMatchMaxError, double crawlBetterThanStill,
    double crawlMinMovingShare, double crawlSteadyShare, double cardChangeDiffFraction,
    double cardChangeMinShare, double cardStillMaxShare, double cardChangeTextShare, int cardMinChanges,
    double cardMinStillShare, long maxPictureGapMs, long minRunMs, long minTextMs, int crawlSteadyTolerancePx,
    double crawlAliasGuard, int motionFrameTextLimit, int cardFadePairs) {

    private static final Pattern WHOLE = Pattern.compile("\\d{1,18}");
    private static final Pattern DECIMAL = Pattern.compile("\\d{1,18}(\\.\\d{1,18})?");
    private static final JsonMapper MAPPER = JsonMapper.builder().build();

    /** Version 2's values: what the product runs. */
    public static final CreditsRules DEFAULTS = new CreditsRules(
        0.995, 60, 0.15, 20, 0.65,
        0.5, 0.06, 4, 3,
        0.15, 0.3, 0.999, 0.7,
        0.8, 0.98, 0.70, 0.002,
        0.20, 8, 0.8, 0.3,
        1.0 / 6, 0.25, 0.5,
        0.7, 0.8, 0.4,
        0.001, 0.0005, 0.5, 2,
        0.5, 120_000, 60_000, 30_000, 1,
        0, 0, 1);

    /**
     * A copy with one value changed.
     *
     * @param name the value's constant-style name, e.g. {@code CRAWL_MATCH_MAX_ERROR}
     * @param value the new value: a whole number for the counts and milliseconds, a number for the shares
     * @return the changed copy
     * @throws IllegalArgumentException when the name is unknown or the value is not a number of the field's type
     */
    public CreditsRules with(String name, String value) {
        Map<String, Object> values = asMap(this);
        String key = values.keySet().stream().filter(k -> constantName(k).equals(name)).findFirst()
            .orElseThrow(() -> new IllegalArgumentException("Unknown tuning value " + name));
        Object parsed = parse(name, values.get(key), value);
        if (name.equals("MOTION_FRAME_TEXT_LIMIT") && !Integer.valueOf(0).equals(parsed)
            && !Integer.valueOf(1).equals(parsed)) {
            throw new IllegalArgumentException("Tuning value " + name + " needs 0 or 1, not '" + value + "'");
        }
        if (name.equals("CARD_FADE_PAIRS") && Integer.valueOf(0).equals(parsed)) {
            throw new IllegalArgumentException("Tuning value " + name + " needs 1 or more, not '" + value + "'");
        }
        values.put(key, parsed);
        return MAPPER.convertValue(values, CreditsRules.class);
    }

    /**
     * Every value as {@code NAME=value}, one per line, in a fixed order.
     *
     * @return the lines, each ending in a newline
     */
    public String describe() {
        StringBuilder text = new StringBuilder();
        asMap(this).forEach((key, value) -> text.append(constantName(key)).append('=').append(value).append('\n'));
        return text.toString();
    }

    /**
     * The values that differ from {@link #DEFAULTS}, as {@code NAME=value}.
     *
     * @return the changed lines in the fixed order; empty when this is the defaults
     */
    public List<String> changes() {
        Map<String, Object> defaults = asMap(DEFAULTS);
        List<String> changed = new ArrayList<>();
        asMap(this).forEach((key, value) -> {
            if (!value.equals(defaults.get(key))) {
                changed.add(constantName(key) + "=" + value);
            }
        });
        return changed;
    }

    /** The values by field name, in the record's order, each as the number type of its field. */
    private static Map<String, Object> asMap(CreditsRules rules) {
        return MAPPER.convertValue(rules, new TypeReference<LinkedHashMap<String, Object>>() { });
    }

    private static String constantName(String field) {
        return field.replaceAll("([A-Z])", "_$1").toUpperCase(Locale.ROOT);
    }

    /** The new value as the type of the old one: int, long or double. Only plain non-negative decimals are accepted. */
    private static Object parse(String name, Object old, String value) {
        boolean whole = !(old instanceof Double);
        if (!(whole ? WHOLE : DECIMAL).matcher(value).matches()) {
            throw refused(name, old, value);
        }
        try {
            if (old instanceof Integer) {
                return Integer.parseInt(value);
            }
            if (old instanceof Long) {
                return Long.parseLong(value);
            }
            return Double.parseDouble(value);
        } catch (NumberFormatException e) {
            throw refused(name, old, value);
        }
    }

    private static IllegalArgumentException refused(String name, Object old, String value) {
        String kind = old instanceof Double ? "a number" : "a whole number";
        return new IllegalArgumentException("Tuning value " + name + " needs " + kind + ", not '" + value + "'");
    }
}
