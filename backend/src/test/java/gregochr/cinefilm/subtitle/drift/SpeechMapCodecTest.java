package gregochr.cinefilm.subtitle.drift;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import gregochr.cinefilm.subtitle.drift.SpeechMapCodec.BadMap;
import gregochr.cinefilm.subtitle.drift.SpeechMapCodec.Parsed;
import java.util.List;
import org.junit.jupiter.api.Test;

/** What is accepted from the map maker's JSON, and how stored stretches are read back. */
class SpeechMapCodecTest {

    @Test
    void aFullMapKeepsItsPartsAsText() {
        Parsed parsed = SpeechMapCodec.parse("{\"model\":\"tiny\",\"stretches\":[{\"start_ms\":0,\"end_ms\":5}],"
            + "\"versions\":{\"a\":\"1\"},\"settings\":{\"b\":2},\"cpu_seconds\":3.5,\"wall_seconds\":4}", "tiny");

        assertThat(parsed).isEqualTo(new Parsed("[{\"start_ms\":0,\"end_ms\":5}]", "{\"a\":\"1\"}", "{\"b\":2}", 3.5,
            4.0));
    }

    @Test
    void aMapWithOnlyTheRequiredPartsHasNullsForTheRest() {
        Parsed parsed = SpeechMapCodec.parse("{\"model\":\"tiny\",\"stretches\":[]}", "tiny");

        assertThat(parsed).isEqualTo(new Parsed("[]", null, null, null, null));
    }

    @Test
    void textThatIsNotJsonIsRefused() {
        assertThatThrownBy(() -> SpeechMapCodec.parse("{oops", "tiny")).isInstanceOf(BadMap.class)
            .hasMessage("the output is not JSON");
    }

    @Test
    void anotherModelIsRefused() {
        assertThatThrownBy(() -> SpeechMapCodec.parse("{\"model\":\"small\",\"stretches\":[]}", "tiny"))
            .isInstanceOf(BadMap.class).hasMessage("the map is not for model tiny");
        assertThatThrownBy(() -> SpeechMapCodec.parse("{\"stretches\":[]}", "tiny")).isInstanceOf(BadMap.class)
            .hasMessage("the map is not for model tiny");
    }

    @Test
    void stretchesThatAreNotAListAreRefused() {
        assertThatThrownBy(() -> SpeechMapCodec.parse("{\"model\":\"tiny\",\"stretches\":{}}", "tiny"))
            .isInstanceOf(BadMap.class).hasMessage("the map has no stretches list");
    }

    @Test
    void aStretchWithoutIntegerTimesIsRefused() {
        assertThatThrownBy(() -> SpeechMapCodec.parse("{\"model\":\"tiny\",\"stretches\":[{\"start_ms\":1}]}", "tiny"))
            .isInstanceOf(BadMap.class).hasMessage("a stretch has no start_ms and end_ms");
        assertThatThrownBy(() -> SpeechMapCodec.parse(
            "{\"model\":\"tiny\",\"stretches\":[{\"start_ms\":1.5,\"end_ms\":2}]}", "tiny"))
            .isInstanceOf(BadMap.class);
    }

    @Test
    void storedStretchesBecomeSpeechStretchesWithNullsForWhatIsMissing() {
        List<SpeechStretch> stretches = SpeechMapCodec.stretches("[{\"start_ms\":10,\"end_ms\":2000,\"vad_p\":0.9,"
            + "\"p_en\":0.2,\"no_speech_p\":0.01},{\"start_ms\":3000,\"end_ms\":3500,\"vad_p\":0.7,\"p_en\":null}]");

        assertThat(stretches).containsExactly(new SpeechStretch(10, 2000, 0.9, 0.2, 0.01),
            new SpeechStretch(3000, 3500, 0.7, null, null));
    }
}
