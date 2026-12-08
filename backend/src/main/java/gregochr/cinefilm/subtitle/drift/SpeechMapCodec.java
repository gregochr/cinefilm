package gregochr.cinefilm.subtitle.drift;

import java.util.ArrayList;
import java.util.List;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** Reads the map maker's JSON and the stretches stored from it. */
final class SpeechMapCodec {

    private static final JsonMapper JSON = JsonMapper.builder().build();

    /**
     * What is kept of a map.
     *
     * @param stretches the {@code stretches} array as JSON text
     * @param versions the {@code versions} object as JSON text, or null
     * @param settings the {@code settings} object as JSON text, or null
     * @param cpuSeconds the CPU seconds the maker spent, or null
     * @param wallSeconds the wall seconds the maker spent, or null
     */
    record Parsed(String stretches, String versions, String settings, Double cpuSeconds, Double wallSeconds) {
    }

    /** The map is not what the maker promises. The message is safe to log (it never holds file contents). */
    static final class BadMap extends RuntimeException {
        private static final long serialVersionUID = 1L;

        BadMap(String message) {
            super(message);
        }
    }

    private SpeechMapCodec() {
    }

    /**
     * Checks and takes apart the maker's output.
     *
     * @param stdout the JSON the maker wrote
     * @param model the model the map must say it was made with
     * @return what is kept
     * @throws BadMap when it is not JSON, names another model, or has no valid {@code stretches} list
     */
    static Parsed parse(String stdout, String model) {
        JsonNode root;
        try {
            root = JSON.readTree(stdout);
        } catch (JacksonException e) {
            throw new BadMap("the output is not JSON");
        }
        if (!model.equals(root.path("model").asString(null))) {
            throw new BadMap("the map is not for model " + model);
        }
        JsonNode stretches = root.path("stretches");
        if (!stretches.isArray()) {
            throw new BadMap("the map has no stretches list");
        }
        for (JsonNode stretch : stretches) {
            if (!stretch.path("start_ms").isIntegralNumber() || !stretch.path("end_ms").isIntegralNumber()) {
                throw new BadMap("a stretch has no start_ms and end_ms");
            }
        }
        return new Parsed(stretches.toString(), object(root.path("versions")), object(root.path("settings")),
            number(root.path("cpu_seconds")), number(root.path("wall_seconds")));
    }

    /**
     * The stretches of a stored map.
     *
     * @param json the stored {@code stretches} text
     * @return the stretches in the stored order
     */
    static List<SpeechStretch> stretches(String json) {
        List<SpeechStretch> out = new ArrayList<>();
        for (JsonNode s : JSON.readTree(json)) {
            out.add(new SpeechStretch(s.path("start_ms").asLong(), s.path("end_ms").asLong(),
                number(s.path("vad_p")), number(s.path("p_en")), number(s.path("no_speech_p"))));
        }
        return out;
    }

    private static String object(JsonNode node) {
        return node.isObject() ? node.toString() : null;
    }

    private static Double number(JsonNode node) {
        return node.isNumber() ? node.asDouble() : null;
    }
}
