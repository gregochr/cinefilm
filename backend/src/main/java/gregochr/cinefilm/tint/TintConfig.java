package gregochr.cinefilm.tint;

import gregochr.cinefilm.plex.ArtworkResizer;
import java.net.http.HttpClient;
import java.time.Duration;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.web.client.RestClient;

/** Wiring for the film tint: the image host's client, the image decoder and one background thread. */
@Configuration
public class TintConfig {

    /**
     * The RestClient for TMDB's image host. It has no token and follows no redirect.
     *
     * @param baseUrl the image host's origin ({@code cinefilm.tint.image-base-url})
     */
    @Bean
    public RestClient tmdbImageRestClient(@Value("${cinefilm.tint.image-base-url}") String baseUrl) {
        return client(baseUrl, Duration.ofSeconds(10), Duration.ofSeconds(30));
    }

    static RestClient client(String baseUrl, Duration connectTimeout, Duration readTimeout) {
        JdkClientHttpRequestFactory factory = new JdkClientHttpRequestFactory(HttpClient.newBuilder()
            .connectTimeout(connectTimeout).followRedirects(HttpClient.Redirect.NEVER).build());
        factory.setReadTimeout(readTimeout);
        return RestClient.builder().baseUrl(baseUrl).requestFactory(factory).build();
    }

    /** The decoder, with its limits on what is decoded. */
    @Bean
    public ArtworkResizer tintImageDecoder() {
        return new ArtworkResizer();
    }

    /** A single daemon thread: only one tint run ever goes at a time. */
    @Bean
    public Executor tintExecutor() {
        return Executors.newSingleThreadExecutor(runnable -> {
            Thread thread = new Thread(runnable, "film-tint");
            thread.setDaemon(true);
            return thread;
        });
    }
}
