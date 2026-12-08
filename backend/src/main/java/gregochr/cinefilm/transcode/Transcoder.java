package gregochr.cinefilm.transcode;

import java.io.IOException;

/** The live encoder behind the sessions. An interface so it can move to a separate worker later. */
public interface Transcoder {

    /** What this server can encode with (detected once); {@code UNAVAILABLE} means only the original plays. */
    EncoderMode mode();

    /**
     * What encodes the floor rung, resolved once: the configured {@code cinefilm.transcode.floor-encoder}, or
     * {@link FloorEncoder#VAAPI} when {@code x264} is set but this server has no libx264. In
     * {@link EncoderMode#SOFTWARE} the floor is libx264 whatever this says.
     */
    FloorEncoder floorEncoder();

    /**
     * Creates each rung's directory under the plan's output directory, then starts one ffmpeg making every rung
     * of the plan.
     *
     * @param plan what to make
     * @param listener told about progress and the exit
     * @return the running encoder
     * @throws IOException when ffmpeg cannot be started
     */
    EncoderProcess start(TranscodePlan plan, EncoderListener listener) throws IOException;
}
