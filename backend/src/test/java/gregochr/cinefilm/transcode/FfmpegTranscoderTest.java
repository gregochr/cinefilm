package gregochr.cinefilm.transcode;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import java.io.IOException;
import java.io.InputStream;
import java.util.Properties;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.OptionalInt;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Value;
import org.slf4j.LoggerFactory;

class FfmpegTranscoderTest {

    @TempDir
    Path out;

    private final EncoderProbe probe = mock(EncoderProbe.class);
    private final List<List<String>> started = new ArrayList<>();
    private final EncoderProcess process = new EncoderProcess() {
        @Override
        public boolean isAlive() {
            return true;
        }

        @Override
        public OptionalInt exitCode() {
            return OptionalInt.empty();
        }

        @Override
        public void stop() {
        }
    };
    private final EncoderFactory factory = (command, listener) -> {
        started.add(command);
        return process;
    };

    private FfmpegTranscoder transcoder(String mode) {
        return transcoder(mode, "vaapi");
    }

    private FfmpegTranscoder transcoder(String mode, String floorEncoder) {
        return new FfmpegTranscoder(probe, factory, "/usr/bin/ffmpeg", mode, floorEncoder);
    }

    @Test
    void autoDetectsOnceAndRemembersTheAnswer() {
        when(probe.detect()).thenReturn(EncoderMode.VAAPI);
        FfmpegTranscoder transcoder = transcoder("auto");

        assertThat(transcoder.mode()).isEqualTo(EncoderMode.VAAPI);
        assertThat(transcoder.mode()).isEqualTo(EncoderMode.VAAPI);
        verify(probe, times(1)).detect();
    }

    @Test
    void autoIsCaseInsensitiveAndStartupDetectionRunsTheProbe() {
        when(probe.detect()).thenReturn(EncoderMode.SOFTWARE);
        FfmpegTranscoder transcoder = transcoder("AUTO");

        transcoder.detectAtStartup();

        assertThat(transcoder.mode()).isEqualTo(EncoderMode.SOFTWARE);
        verify(probe, times(1)).detect();
    }

    @Test
    void aConfiguredModeIsUsedWithoutProbing() {
        assertThat(transcoder("software").mode()).isEqualTo(EncoderMode.SOFTWARE);
        assertThat(transcoder("Unavailable").mode()).isEqualTo(EncoderMode.UNAVAILABLE);
        assertThat(transcoder("vaapi").mode()).isEqualTo(EncoderMode.VAAPI);
        verify(probe, never()).detect();
    }

    @Test
    void anUnknownConfiguredModeFailsLoudly() {
        assertThatThrownBy(() -> transcoder("gpu").mode()).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void startBuildsTheCommandForThePlanAndHandsItToTheFactory() throws IOException {
        CutList cuts = CutList.parse("0,4000", 8000);
        Rung original = new Rung("original", 1080, 5_000_000, true);
        Rung low = new Rung("480p", 480, 1_000_000, false);
        TranscodePlan plan = new TranscodePlan(Path.of("/films/a.mp4"), out, List.of(original, low), 0, cuts, 0,
            EncoderMode.VAAPI, 2, 25.0);

        EncoderProcess result = transcoder("vaapi").start(plan, null);

        assertThat(result).isSameAs(process);
        assertThat(started).containsExactly(FfmpegCommandBuilder.build("/usr/bin/ffmpeg", plan));
        assertThat(out.resolve("original")).isDirectory();
        assertThat(out.resolve("480p")).isDirectory();
    }

    @Test
    void theFloorEncoderDefaultsToVaapiInTheShippedPropertiesAndInTheValueDefault() throws IOException {
        Properties properties = new Properties();
        try (InputStream in = getClass().getResourceAsStream("/application.properties")) {
            properties.load(in);
        }
        Value value = FfmpegTranscoder.class.getConstructors()[0].getParameters()[4].getAnnotation(Value.class);

        assertThat(properties.getProperty("cinefilm.transcode.floor-encoder")).isEqualTo("vaapi");
        assertThat(value.value()).isEqualTo("${cinefilm.transcode.floor-encoder:vaapi}");
    }

    @Test
    void theFloorEncoderIsTheConfiguredOneWhenVaapiEncodesAndLibx264IsListed() {
        when(probe.hasLibx264()).thenReturn(true);

        assertThat(transcoder("vaapi", "x264").floorEncoder()).isEqualTo(FloorEncoder.X264);
        assertThat(transcoder("vaapi", "VAAPI").floorEncoder()).isEqualTo(FloorEncoder.VAAPI);
    }

    @Test
    void anAutoModeThatProbesVaapiResolvesTheFloorEncoderAfterTheMode() {
        when(probe.detect()).thenReturn(EncoderMode.VAAPI);
        when(probe.hasLibx264()).thenReturn(true);

        assertThat(transcoder("auto", "x264").floorEncoder()).isEqualTo(FloorEncoder.X264);
        verify(probe, times(1)).detect();
    }

    @Test
    void x264WithoutLibx264FallsBackToVaapiAndLogsOnce() {
        when(probe.hasLibx264()).thenReturn(false);
        FfmpegTranscoder transcoder = transcoder("vaapi", "x264");
        Logger logger = (Logger) LoggerFactory.getLogger(FfmpegTranscoder.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            assertThat(transcoder.floorEncoder()).isEqualTo(FloorEncoder.VAAPI);
            assertThat(transcoder.floorEncoder()).isEqualTo(FloorEncoder.VAAPI);
        } finally {
            logger.detachAppender(appender);
        }

        assertThat(appender.list).extracting(ILoggingEvent::getFormattedMessage).containsExactly(
            "cinefilm.transcode.floor-encoder=x264 but ffmpeg lists no libx264: the floor rung uses vaapi");
        verify(probe, times(1)).hasLibx264();
    }

    @Test
    void startupResolvesTheFloorEncoderSoNoSessionPaysForTheLibx264Check() {
        when(probe.hasLibx264()).thenReturn(false);
        FfmpegTranscoder transcoder = transcoder("vaapi", "x264");
        Logger logger = (Logger) LoggerFactory.getLogger(FfmpegTranscoder.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            transcoder.detectAtStartup();
        } finally {
            logger.detachAppender(appender);
        }

        assertThat(appender.list).extracting(ILoggingEvent::getFormattedMessage).containsExactly(
            "cinefilm.transcode.floor-encoder=x264 but ffmpeg lists no libx264: the floor rung uses vaapi");
        assertThat(transcoder.floorEncoder()).isEqualTo(FloorEncoder.VAAPI);
        verify(probe, times(1)).hasLibx264();
        assertThat(started).isEmpty();
    }

    @Test
    void vaapiAsTheFloorEncoderNeverAsksTheProbeForLibx264() {
        assertThat(transcoder("vaapi", "vaapi").floorEncoder()).isEqualTo(FloorEncoder.VAAPI);

        verify(probe, never()).hasLibx264();
    }

    @Test
    void softwareAndUnavailableAnswerTheSettingBeforeTheLibx264Probe() {
        assertThat(transcoder("software", "x264").floorEncoder()).isEqualTo(FloorEncoder.X264);
        assertThat(transcoder("software", "vaapi").floorEncoder()).isEqualTo(FloorEncoder.VAAPI);
        assertThat(transcoder("unavailable", "x264").floorEncoder()).isEqualTo(FloorEncoder.X264);

        verify(probe, never()).hasLibx264();
        verify(probe, never()).detect();
    }

    @Test
    void anUnknownFloorEncoderSettingFailsLoudly() {
        assertThatThrownBy(() -> transcoder("vaapi", "nvenc")).isInstanceOf(IllegalArgumentException.class);
    }
}
