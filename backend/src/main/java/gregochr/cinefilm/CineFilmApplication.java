package gregochr.cinefilm;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.security.autoconfigure.UserDetailsServiceAutoConfiguration;

/**
 * CineFilm backend entry point. Spring Boot's default user (and the generated password it logs at start-up) is switched
 * off: sign-in is {@code gregochr.cinefilm.auth}'s alone.
 */
@SpringBootApplication(exclude = UserDetailsServiceAutoConfiguration.class)
public class CineFilmApplication {

    /** Starts the application. */
    public static void main(String[] args) {
        SpringApplication.run(CineFilmApplication.class, args);
    }
}
