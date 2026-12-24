package gregochr.cinefilm;

import java.lang.annotation.Documented;
import java.lang.annotation.ElementType;
import java.lang.annotation.Inherited;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.TestPropertySource;

/**
 * Puts a test class behind the owner's proxy: the application is configured with {@link TestIngress#SECRET} and every
 * MockMvc request carries {@code X-CineFilm-Trusted} with it (a request that sets its own value keeps it, which is how
 * a test sends a public request). Put it on every class that builds MockMvc; a class that talks to a real port adds
 * {@link TestIngress#HEADER} to each request itself.
 */
@Documented
@Inherited
@Retention(RetentionPolicy.RUNTIME)
@Target(ElementType.TYPE)
@TestPropertySource(properties = "cinefilm.ingress.secret=" + TestIngress.SECRET)
@Import(TestIngressConfig.class)
public @interface TrustedIngress {
}
