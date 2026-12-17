package gregochr.cinefilm.credits.learn;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class FilmExportTest {

    @TempDir
    Path temp;

    @Test
    void theBankStartIsReadWhenThereAndNullWhenNot() throws IOException {
        Path export = Files.writeString(temp.resolve("e.jsonl"),
            "{\"media_file_id\":1,\"path\":\"a\",\"duration_ms\":10,\"bank_from_ms\":5,\"x\":1}\n\n"
                + "{\"media_file_id\":2,\"path\":\"b\",\"duration_ms\":20}\n");

        Map<Long, FilmExport.Line> lines = FilmExport.read(export);

        assertThat(lines.keySet()).containsExactly(1L, 2L);
        assertThat(lines.get(1L)).isEqualTo(new FilmExport.Line(1L, "a", 10L, 5L));
        assertThat(lines.get(2L).bankFromMs()).isNull();
    }

    @Test
    void aLineWithoutARequiredFieldIsRefusedWithItsNumber() throws IOException {
        Path export = Files.writeString(temp.resolve("e.jsonl"),
            "{\"media_file_id\":1,\"path\":\"a\",\"duration_ms\":10}\n{\"media_file_id\":2,\"path\":\"b\"}\n");

        assertThatThrownBy(() -> FilmExport.read(export)).isInstanceOf(IllegalArgumentException.class)
            .hasMessage("export line 2 needs media_file_id, path and duration_ms");
    }

    @Test
    void aFileUnderTheRootIsResolvedAndOneOutsideOrAbsentIsNot() throws IOException {
        Path media = Files.createDirectories(temp.resolve("media"));
        Files.createDirectories(media.resolve("dir"));
        Files.writeString(media.resolve("dir/a.mkv"), "x");
        Files.writeString(temp.resolve("outside.mkv"), "x");

        assertThat(FilmExport.resolve(media, new FilmExport.Line(1L, "dir/a.mkv", 1L, null)))
            .isEqualTo(media.resolve("dir/a.mkv").toAbsolutePath());
        assertThatThrownBy(() -> FilmExport.resolve(media, new FilmExport.Line(1L, "../outside.mkv", 1L, null)))
            .isInstanceOf(IllegalArgumentException.class).hasMessage("path leaves the media root");
        assertThatThrownBy(() -> FilmExport.resolve(media, new FilmExport.Line(1L, "dir", 1L, null)))
            .isInstanceOf(NoSuchFileException.class);
    }

    @Test
    void theMediaRootIsHiddenInAnErrorWhicheverWayItIsWritten() {
        Path media = Path.of("rel", "media");
        String absolute = media.toAbsolutePath().normalize().toString();

        assertThat(FilmExport.hideMedia(new IllegalStateException("bad " + absolute + "/a and " + media + "/b"),
            media)).isEqualTo("IllegalStateException: bad <media>/a and <media>/b");
        assertThat(FilmExport.hideMedia(new IllegalStateException(), media))
            .isEqualTo("IllegalStateException: null");
    }
}
