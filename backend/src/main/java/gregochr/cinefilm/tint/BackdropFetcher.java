package gregochr.cinefilm.tint;

import java.io.IOException;
import java.io.InputStream;
import java.util.Optional;
import java.util.regex.Pattern;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.http.client.ClientHttpResponse;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

/**
 * Fetches the small copy of a TMDB backdrop. Only a path that is one plain file name is ever requested, always below
 * the configured image host, with no token; redirects are not followed and at most 2 MB is read.
 */
@Component
public class BackdropFetcher {

    static final int MAX_BYTES = 2 * 1024 * 1024;

    private static final Pattern PATH = Pattern.compile("/[A-Za-z0-9]+\\.(jpg|png)");

    private final RestClient client;

    /** Creates the fetcher over {@code tmdbImageRestClient}. */
    public BackdropFetcher(@Qualifier("tmdbImageRestClient") RestClient client) {
        this.client = client;
    }

    /**
     * Asks for the {@code w300} copy of a backdrop.
     *
     * @param path TMDB's backdrop path
     * @return the image's bytes; empty when there will never be any (a path that is not a TMDB file name, a 404 or
     *     410, more than 2 MB)
     * @throws BackdropUnavailableException on a timeout, a network error, a 408, 429 or 5xx
     * @throws IllegalStateException on any other answer (a redirect, say): try this film again another time
     */
    public Optional<byte[]> fetch(String path) {
        if (path == null || !PATH.matcher(path).matches()) {
            return Optional.empty();
        }
        try {
            return client.get().uri("/t/p/w300" + path).exchange((request, response) -> read(response));
        } catch (RestClientException e) {
            throw new BackdropUnavailableException();
        }
    }

    private static Optional<byte[]> read(ClientHttpResponse response) throws IOException {
        int status = response.getStatusCode().value();
        InputStream body = response.getBody();
        if (status != 200) {
            // Closed here so that closing the response does not read the rest.
            body.close();
        }
        if (status == 404 || status == 410) {
            return Optional.empty();
        }
        if (status == 408 || status == 429 || status >= 500) {
            throw new BackdropUnavailableException();
        }
        if (status != 200) {
            throw new IllegalStateException("Unexpected answer from the image host");
        }
        byte[] bytes = body.readNBytes(MAX_BYTES + 1);
        if (bytes.length > MAX_BYTES) {
            // Closed here so that closing the response does not read the rest.
            body.close();
            return Optional.empty();
        }
        return Optional.of(bytes);
    }
}
