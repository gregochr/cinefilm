package gregochr.cinefilm.auth;

import java.nio.charset.StandardCharsets;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.env.Environment;
import org.springframework.core.env.Profiles;
import org.springframework.http.MediaType;
import org.springframework.security.authorization.AuthorizationDecision;
import org.springframework.security.config.Customizer;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.web.AuthenticationEntryPoint;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;
import org.springframework.security.web.context.SecurityContextHolderFilter;

/**
 * Single-user session authentication: 401 JSON for unauthenticated API calls, no redirects, no login page. Every
 * request is first marked trusted or public ({@link IngressFilter}); a public request has no session.
 */
@Configuration
public class SecurityConfig {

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

    @Bean
    SecurityFilterChain securityFilterChain(HttpSecurity http, IngressPolicy ingress) throws Exception {
        http
            .csrf(AbstractHttpConfigurer::disable)
            .formLogin(AbstractHttpConfigurer::disable)
            .httpBasic(AbstractHttpConfigurer::disable)
            .logout(AbstractHttpConfigurer::disable)
            .requestCache(cache -> cache.disable())
            .headers(Customizer.withDefaults())
            .sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.IF_REQUIRED))
            .addFilterAfter(new IngressFilter(ingress), SecurityContextHolderFilter.class)
            .addFilterBefore(new CsrfHeaderFilter(), UsernamePasswordAuthenticationFilter.class)
            .authorizeHttpRequests(auth -> auth
                // The full commit: only through the owner's proxy. /actuator/health stays open (no details).
                .requestMatchers("/actuator/info").access((authentication, context) ->
                    new AuthorizationDecision(IngressFilter.isTrusted(context.getRequest())))
                .requestMatchers("/api/session").permitAll()
                .requestMatchers("/api/**").authenticated()
                .anyRequest().permitAll())
            .exceptionHandling(e -> e.authenticationEntryPoint(unauthorizedJson()));
        return http.build();
    }

    private static AuthenticationEntryPoint unauthorizedJson() {
        return (request, response, ex) -> {
            response.setStatus(401);
            response.setContentType(MediaType.APPLICATION_JSON_VALUE);
            response.setCharacterEncoding(StandardCharsets.UTF_8.name());
            response.getWriter().write("{\"error\":\"Authentication required\"}");
        };
    }
}
