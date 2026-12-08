package gregochr.cinefilm.transcode;

import java.io.IOException;
import java.nio.file.Files;
import java.util.Locale;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Service;

/**
 * The {@link Transcoder} over the local ffmpeg. The mode is detected once, on first use or at start-up, unless
 * {@code cinefilm.transcode.mode} forces it ({@code vaapi}, {@code software} or {@code unavailable}; {@code auto}
 * probes).
 */
@Service
public class FfmpegTranscoder implements Transcoder {

    private static final Logger LOG = LoggerFactory.getLogger(FfmpegTranscoder.class);

    private final EncoderProbe probe;
    private final EncoderFactory factory;
    private final String ffmpeg;
    private final String configured;
    private final FloorEncoder configuredFloor;
    private EncoderMode detected;
    private FloorEncoder floor;

    /** Creates the transcoder; {@code floorEncoder} is {@code cinefilm.transcode.floor-encoder}. */
    public FfmpegTranscoder(EncoderProbe probe, EncoderFactory factory,
                            @Value("${cinefilm.tools.ffmpeg:ffmpeg}") String ffmpeg,
                            @Value("${cinefilm.transcode.mode:auto}") String configured,
                            @Value("${cinefilm.transcode.floor-encoder:vaapi}") String floorEncoder) {
        this.probe = probe;
        this.factory = factory;
        this.ffmpeg = ffmpeg;
        this.configured = configured;
        this.configuredFloor = FloorEncoder.parse(floorEncoder);
    }

    /**
     * Detects (and logs) the mode and resolves the floor encoder as soon as the application is up, so the libx264
     * check (an {@code ffmpeg -encoders} run) never happens inside a session's lock.
     */
    @EventListener(ApplicationReadyEvent.class)
    public void detectAtStartup() {
        mode();
        floorEncoder();
    }

    @Override
    public synchronized EncoderMode mode() {
        if (detected == null) {
            detected = "auto".equalsIgnoreCase(configured) ? probe.detect()
                : EncoderMode.valueOf(configured.toUpperCase(Locale.ROOT));
        }
        return detected;
    }

    /**
     * The configured floor encoder. {@code x264} falls back to {@code vaapi}, with one log line, when VAAPI encodes
     * and the server has no libx264; SOFTWARE and UNAVAILABLE answer the setting without asking the probe.
     */
    @Override
    public synchronized FloorEncoder floorEncoder() {
        if (floor == null) {
            floor = resolveFloor();
        }
        return floor;
    }

    private FloorEncoder resolveFloor() {
        if (mode() != EncoderMode.VAAPI || configuredFloor != FloorEncoder.X264 || probe.hasLibx264()) {
            return configuredFloor;
        }
        LOG.warn("cinefilm.transcode.floor-encoder=x264 but ffmpeg lists no libx264: the floor rung uses vaapi");
        return FloorEncoder.VAAPI;
    }

    @Override
    public EncoderProcess start(TranscodePlan plan, EncoderListener listener) throws IOException {
        for (Rung rung : plan.rungs()) {
            Files.createDirectories(plan.rungDir(rung));
        }
        return factory.start(FfmpegCommandBuilder.build(ffmpeg, plan), listener);
    }
}
