package gregochr.cinefilm.transcode;

import java.util.Locale;

/**
 * What encodes the floor rung (a transcoded rung at or below {@link Rung#FLOOR_VIDEO_BITRATE}), set by
 * {@code cinefilm.transcode.floor-encoder} and resolved by {@link Transcoder#floorEncoder()}. In
 * {@link EncoderMode#SOFTWARE} the floor is always libx264, so the setting means nothing there.
 */
public enum FloorEncoder {
    /** {@code libx264}: an opt-in; a better picture at the floor's bitrate, but too slow to be the default. */
    X264,
    /** {@code h264_vaapi}, like every other transcoded rung. */
    VAAPI;

    /**
     * Reads the setting, case-insensitively.
     *
     * @param setting {@code x264} or {@code vaapi}
     * @return the encoder
     * @throws IllegalArgumentException for anything else
     */
    public static FloorEncoder parse(String setting) {
        return valueOf(setting.trim().toUpperCase(Locale.ROOT));
    }
}
