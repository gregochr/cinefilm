package gregochr.cinefilm.credits.learn;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.PropertyNamingStrategies;
import tools.jackson.databind.json.JsonMapper;

/** The export file the explain and bank tools read: JSON lines, one per media file. */
final class FilmExport {

    /** The mapper the tools write their JSON with: snake case, and lenient about fields it does not know. */
    static final JsonMapper MAPPER = JsonMapper.builder()
        .propertyNamingStrategy(PropertyNamingStrategies.SNAKE_CASE)
        .disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES).build();

    /**
     * One line of the export; other fields are ignored.
     *
     * @param mediaFileId the media file's id
     * @param path the stored path, relative to the media root
     * @param durationMs the production duration
     * @param bankFromMs where the frame bank's dense run starts (the bank tool only), or null for the window's start
     */
    record Line(Long mediaFileId, String path, Long durationMs, Long bankFromMs) {
    }

    private FilmExport() {
    }

    /**
     * Reads the export.
     *
     * @param export the JSON lines file
     * @return the lines by media file id, in file order
     * @throws IOException when the file cannot be read
     * @throws IllegalArgumentException when a line lacks {@code media_file_id}, {@code path} or {@code duration_ms}
     */
    static Map<Long, Line> read(Path export) throws IOException {
        Map<Long, Line> lines = new LinkedHashMap<>();
        List<String> text = Files.readAllLines(export);
        for (int i = 0; i < text.size(); i++) {
            if (text.get(i).isBlank()) {
                continue;
            }
            Line line = MAPPER.readValue(text.get(i), Line.class);
            if (line.mediaFileId() == null || line.path() == null || line.durationMs() == null) {
                throw new IllegalArgumentException("export line " + (i + 1)
                    + " needs media_file_id, path and duration_ms");
            }
            lines.put(line.mediaFileId(), line);
        }
        return lines;
    }

    /**
     * The media file an export line names, which must be a regular file under the media root.
     *
     * @param media the media root
     * @param line the line
     * @return the absolute path
     * @throws IllegalArgumentException when the path leaves the media root
     * @throws NoSuchFileException when there is no such file (the message names no path)
     */
    static Path resolve(Path media, Line line) throws NoSuchFileException {
        Path root = media.toAbsolutePath().normalize();
        Path file = root.resolve(line.path()).normalize();
        if (!file.startsWith(root)) {
            throw new IllegalArgumentException("path leaves the media root");
        }
        if (!Files.isRegularFile(file)) {
            throw new NoSuchFileException(null, null, "no such file under the media root");
        }
        return file;
    }

    /** An error message with the media root, wherever it appears, replaced by {@code <media>}. */
    static String hideMedia(Exception e, Path media) {
        String message = String.valueOf(e.getMessage())
            .replace(media.toAbsolutePath().normalize().toString(), "<media>").replace(media.toString(), "<media>");
        return e.getClass().getSimpleName() + ": " + message;
    }
}
