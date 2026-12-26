package gregochr.cinefilm.tint;

import static gregochr.cinefilm.TestData.MIN;
import static gregochr.cinefilm.TestData.NOW;
import static gregochr.cinefilm.TestData.edition;
import static gregochr.cinefilm.TestData.film;
import static org.hamcrest.Matchers.nullValue;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;

import gregochr.cinefilm.ApiTestBase;
import gregochr.cinefilm.film.Film;
import gregochr.cinefilm.plex.ArtworkStore;
import jakarta.persistence.EntityManager;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/** The whole chain on H2: a stored backdrop, a run, and the colour in the film's JSON. */
class TintApiTest extends ApiTestBase {

    @Autowired
    private TintService tint;

    @Autowired
    private ArtworkStore artwork;

    @Autowired
    private EntityManager entities;

    @Test
    void aRunColoursTheStoredBackdropAndTheFilmSaysSo() throws Exception {
        BufferedImage blue = new BufferedImage(16, 9, BufferedImage.TYPE_INT_RGB);
        for (int x = 0; x < 16; x++) {
            for (int y = 0; y < 9; y++) {
                blue.setRGB(x, y, 0x0000ff);
            }
        }
        Film heat = film(null, "Heat", 1995, NOW);
        heat.setBackdropPath(artwork.store(png(blue), "image/png"));
        edition(heat, null, "Theatrical Cut", 170 * MIN, null);
        save(heat);
        mvc.perform(get("/api/films/{id}", heat.getId())).andExpect(jsonPath("$.tint").value(nullValue()));

        tint.run();

        // The update went past the persistence context, which the test's one transaction still holds.
        entities.clear();
        mvc.perform(get("/api/films/{id}", heat.getId())).andExpect(jsonPath("$.tint").value("#181830"));
    }

    private static byte[] png(BufferedImage image) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        ImageIO.write(image, "png", bytes);
        return bytes.toByteArray();
    }
}
