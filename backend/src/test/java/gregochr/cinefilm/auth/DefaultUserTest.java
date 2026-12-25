package gregochr.cinefilm.auth;

import static org.assertj.core.api.Assertions.assertThat;

import gregochr.cinefilm.TrustedIngress;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.context.ApplicationContext;
import org.springframework.security.core.userdetails.UserDetailsService;
import org.springframework.test.context.ActiveProfiles;

/** Spring Boot's default user is switched off. The property is only there to make this class start its own context. */
@ExtendWith(OutputCaptureExtension.class)
@SpringBootTest(properties = "cinefilm.test.own-start-up=default-user")
@ActiveProfiles("test")
@TrustedIngress
class DefaultUserTest {

    @Autowired
    private ApplicationContext context;

    @Test
    void noGeneratedPasswordIsMadeOrLoggedAtStartUp(CapturedOutput output) {
        assertThat(context.getBeanNamesForType(UserDetailsService.class)).isEmpty();
        // The start-up was captured, so the line would be here.
        assertThat(output.getAll()).contains("Started DefaultUserTest")
            .doesNotContain("Using generated security password");
    }
}
