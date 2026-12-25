package gregochr.cinefilm.auth;

import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.env.Environment;
import org.springframework.core.env.Profiles;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.security.authorization.AuthorizationDecision;
import org.springframework.security.config.Customizer;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.crypto.factory.PasswordEncoderFactories;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.AuthenticationEntryPoint;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.access.AccessDeniedHandler;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;
import org.springframework.security.web.context.SecurityContextHolderFilter;

/**
 * Session authentication: 401 JSON for unauthenticated API calls, no redirects, no login page. Every request is first
 * marked trusted or public ({@link IngressFilter}); on a public request the owner's session counts for nothing.
 * Then a viewer's sign-in is checked again ({@link SessionCheckFilter}).
 *
 * <p>Deny by default: every {@code /api/**} route is the owner's alone unless it is on the viewer allowlist below,
 * which names exact patterns. {@code RouteSecurityDriftTest} keeps its own copy and fails when they differ.
 */
@Configuration
public class SecurityConfig {

    // GET and HEAD (Spring MVC answers HEAD with the GET mapping).
    private static final String[] VIEWER_READS = {
        "/api/films", "/api/films/{id}", "/api/people/{id}", "/api/collections", "/api/collections/{id}",
        "/api/search-index", "/api/home", "/api/art/{name}", "/api/editions/{id}/still", "/api/editions/{id}/stream",
        "/api/editions/{id}/subtitles/{streamIndex}.vtt", "/api/editions/{id}/forced-subtitles.vtt",
        "/api/editions/{id}/full-subtitles.vtt", "/api/media-files/{id}/subtitles/{streamIndex}.vtt",
        "/api/sessions/{id}/master.m3u8", "/api/sessions/{id}/{rung}/index.m3u8", "/api/sessions/{id}/{rung}/{file}"};

    private static final String[] VIEWER_PUTS = {
        "/api/editions/{id}/progress", "/api/editions/{id}/continue-watching", "/api/editions/{id}/playback-state",
        "/api/films/{id}/preferences", "/api/playback-health/{playbackId}"};

    private static final String[] VIEWER_POSTS = {"/api/editions/{id}/watched", "/api/editions/{id}/sessions"};

    private static final String[] VIEWER_DELETES = {"/api/sessions/{id}"};

    private static final String[] ANY_USER = {Role.OWNER.name(), Role.VIEWER.name()};

    /**
     * The ingress rule. The secret is {@code CINEFILM_INGRESS_SECRET}; {@code cinefilm.ingress.trust-loopback} (dev
     * profile only) lets a bare loopback request count as trusted. Under {@code prod} a missing or short secret
     * stops the application from starting.
     */
    @Bean
    IngressPolicy ingressPolicy(Environment env,
                                @Value("${cinefilm.ingress.secret:}") String secret,
                                @Value("${cinefilm.ingress.trust-loopback:false}") boolean trustLoopback) {
        return new IngressPolicy(secret, trustLoopback, env.acceptsProfiles(Profiles.of("prod")));
    }

    /** Stored passwords are bcrypt, each hash naming its own algorithm ({@code {bcrypt}...}). */
    @Bean
    PasswordEncoder passwordEncoder() {
        return PasswordEncoderFactories.createDelegatingPasswordEncoder();
    }

    @Bean
    SecurityFilterChain securityFilterChain(HttpSecurity http, IngressPolicy ingress, ViewerCheck viewers,
                                            ApplicationEventPublisher events) throws Exception {
        http
            .csrf(AbstractHttpConfigurer::disable)
            .formLogin(AbstractHttpConfigurer::disable)
            .httpBasic(AbstractHttpConfigurer::disable)
            .logout(AbstractHttpConfigurer::disable)
            .requestCache(cache -> cache.disable())
            .headers(Customizer.withDefaults())
            .sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.IF_REQUIRED))
            .addFilterAfter(new IngressFilter(ingress), SecurityContextHolderFilter.class)
            .addFilterAfter(new SessionCheckFilter(viewers, events), IngressFilter.class)
            .addFilterBefore(new CsrfHeaderFilter(), UsernamePasswordAuthenticationFilter.class)
            .authorizeHttpRequests(auth -> auth
                // The full commit: only through the owner's proxy. /actuator/health stays open (no details).
                .requestMatchers("/actuator/info").access((authentication, context) ->
                    new AuthorizationDecision(IngressFilter.isTrusted(context.getRequest())))
                .requestMatchers("/api/session").permitAll()
                .requestMatchers(HttpMethod.GET, VIEWER_READS).hasAnyRole(ANY_USER)
                .requestMatchers(HttpMethod.HEAD, VIEWER_READS).hasAnyRole(ANY_USER)
                .requestMatchers(HttpMethod.PUT, VIEWER_PUTS).hasAnyRole(ANY_USER)
                .requestMatchers(HttpMethod.POST, VIEWER_POSTS).hasAnyRole(ANY_USER)
                .requestMatchers(HttpMethod.DELETE, VIEWER_DELETES).hasAnyRole(ANY_USER)
                .requestMatchers("/api/**").hasRole(Role.OWNER.name())
                .anyRequest().permitAll())
            .exceptionHandling(e -> e.authenticationEntryPoint(unauthorizedJson())
                .accessDeniedHandler(forbiddenJson()));
        return http.build();
    }

    private static AuthenticationEntryPoint unauthorizedJson() {
        return (request, response, ex) -> writeError(response, 401, "Authentication required");
    }

    private static AccessDeniedHandler forbiddenJson() {
        return (request, response, ex) -> writeError(response, 403, "Not allowed");
    }

    private static void writeError(HttpServletResponse response, int status, String message) throws IOException {
        response.setStatus(status);
        response.setContentType(MediaType.APPLICATION_JSON_VALUE);
        response.setCharacterEncoding(StandardCharsets.UTF_8.name());
        response.getWriter().write("{\"error\":\"" + message + "\"}");
    }
}
