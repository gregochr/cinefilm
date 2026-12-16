package gregochr.cinefilm;

import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.webmvc.test.autoconfigure.MockMvcBuilderCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders;

/** Adds the trusted-ingress header to every MockMvc request unless the request sets its own value. */
@TestConfiguration(proxyBeanMethods = false)
public class TestIngressConfig {

    @Bean
    MockMvcBuilderCustomizer trustedIngressHeader() {
        return builder -> builder.defaultRequest(
            MockMvcRequestBuilders.get("/").header(TestIngress.HEADER, TestIngress.SECRET));
    }
}
