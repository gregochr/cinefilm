package gregochr.cinefilm;

import gregochr.cinefilm.auth.ViewerCheck;
import org.mockito.Mockito;
import org.springframework.beans.factory.support.BeanDefinitionRegistry;
import org.springframework.beans.factory.support.BeanDefinitionRegistryPostProcessor;
import org.springframework.beans.factory.support.RootBeanDefinition;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.webmvc.test.autoconfigure.MockMvcBuilderCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders;

/**
 * Adds the trusted-ingress header to every MockMvc request unless the request sets its own value. A slice, which scans
 * no component, also gets a stand-in for the {@link ViewerCheck} the security chain needs: every sign-in stands. A
 * full context keeps the real one.
 */
@TestConfiguration(proxyBeanMethods = false)
public class TestIngressConfig {

    @Bean
    MockMvcBuilderCustomizer trustedIngressHeader() {
        return builder -> builder.defaultRequest(
            MockMvcRequestBuilders.get("/").header(TestIngress.HEADER, TestIngress.SECRET));
    }

    @Bean
    static BeanDefinitionRegistryPostProcessor viewerCheckForSlices() {
        return (BeanDefinitionRegistry registry) -> {
            if (!registry.containsBeanDefinition("viewerCheck")) {
                registry.registerBeanDefinition("viewerCheck", new RootBeanDefinition(ViewerCheck.class,
                    () -> Mockito.mock(ViewerCheck.class, invocation -> true)));
            }
        };
    }
}
