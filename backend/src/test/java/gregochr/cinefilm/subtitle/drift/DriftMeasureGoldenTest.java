package gregochr.cinefilm.subtitle.drift;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;

import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * The measure on three real files, against what the kit's {@code drift.measure} gave on the same inputs. The
 * resources hold cue start and end times, the offset and the film's speech-map stretches only: no cue text (the
 * repository is public). Expected values were produced by the kit (python3 -I, the kit directory on the path).
 */
class DriftMeasureGoldenTest {

    private static final double TOLERANCE = 1e-9;

    private static JsonNode load(String name) throws IOException {
        try (InputStream in = DriftMeasureGoldenTest.class.getResourceAsStream("/drift/" + name)) {
            return JsonMapper.builder().build().readTree(in);
        }
    }

    private static Double decimal(JsonNode node) {
        return node.isNull() ? null : node.asDouble();
    }

    private static DriftResult measure(JsonNode file) {
        List<CueSpan> cues = new ArrayList<>();
        for (JsonNode cue : file.get("cues")) {
            cues.add(new CueSpan(cue.get(0).asLong(), cue.get(1).asLong()));
        }
        List<SpeechStretch> stretches = new ArrayList<>();
        for (JsonNode s : file.get("stretches")) {
            stretches.add(new SpeechStretch(s.get(0).asLong(), s.get(1).asLong(), decimal(s.get(2)), decimal(s.get(3)),
                decimal(s.get(4))));
        }
        return DriftMeasure.measure(cues, file.get("offsetMs").asLong(), stretches);
    }

    private static void assertMatchesTheKit(String name, int cueCount) throws IOException {
        JsonNode file = load(name);
        JsonNode expected = file.get("expected");

        DriftResult result = measure(file);

        assertThat(file.get("cues")).hasSize(cueCount);
        assertThat(result.measured()).isTrue();
        assertThat(result.fOne()).isCloseTo(expected.get("fOne").asDouble(), within(TOLERANCE));
        assertThat(result.fSlowToFast()).isCloseTo(expected.get("fSlowToFast").asDouble(), within(TOLERANCE));
        assertThat(result.fFastToSlow()).isCloseTo(expected.get("fFastToSlow").asDouble(), within(TOLERANCE));
        assertThat(result.khat() == DriftDirection.SLOW_TO_FAST ? "slow->fast" : "fast->slow")
            .isEqualTo(expected.get("khat").asString());
        assertThat(result.flagged()).isEqualTo(expected.get("flagged").asBoolean());
    }

    @Test
    void bridgeOfSpiesIsFlaggedSlowToFast() throws IOException {
        assertMatchesTheKit("bridge-of-spies.json", 77);

        DriftResult result = measure(load("bridge-of-spies.json"));
        assertThat(result.fOne()).isCloseTo(0.03136357517835509, within(TOLERANCE));
        assertThat(result.fSlowToFast()).isCloseTo(0.24797679749263227, within(TOLERANCE));
        assertThat(result.flagged()).isTrue();
        assertThat(result.khat()).isEqualTo(DriftDirection.SLOW_TO_FAST);
    }

    @Test
    void conclaveIsFlaggedSlowToFast() throws IOException {
        assertMatchesTheKit("conclave.json", 191);

        DriftResult result = measure(load("conclave.json"));
        assertThat(result.fOne()).isCloseTo(0.08033945033169639, within(TOLERANCE));
        assertThat(result.fSlowToFast()).isCloseTo(0.6185717493824388, within(TOLERANCE));
        assertThat(result.flagged()).isTrue();
        assertThat(result.khat()).isEqualTo(DriftDirection.SLOW_TO_FAST);
    }

    @Test
    void manOnFireIsNotFlagged() throws IOException {
        assertMatchesTheKit("man-on-fire.json", 185);

        DriftResult result = measure(load("man-on-fire.json"));
        assertThat(result.fOne()).isCloseTo(0.35493416185826304, within(TOLERANCE));
        assertThat(result.fSlowToFast()).isCloseTo(0.030775955160178947, within(TOLERANCE));
        assertThat(result.fFastToSlow()).isCloseTo(0.029112666729732287, within(TOLERANCE));
        assertThat(result.flagged()).isFalse();
    }
}
