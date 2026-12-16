package gregochr.cinefilm.auth;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.tomcat.ConfigurableTomcatWebServerFactory;
import org.springframework.boot.web.server.WebServerFactoryCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.Ordered;

/** Puts {@link SocketPeerValve} first in Tomcat's pipeline, only where the loopback exception is switched on (dev). */
@Configuration
@ConditionalOnProperty(name = "cinefilm.ingress.trust-loopback", havingValue = "true")
public class SocketPeerConfig {

    /** Customizes the factory before Boot's own Tomcat customizer, so the valve precedes the RemoteIpValve it adds. */
    static final class FirstValve implements WebServerFactoryCustomizer<ConfigurableTomcatWebServerFactory>, Ordered {

        @Override
        public void customize(ConfigurableTomcatWebServerFactory factory) {
            factory.addEngineValves(new SocketPeerValve());
        }

        @Override
        public int getOrder() {
            return Ordered.HIGHEST_PRECEDENCE;
        }
    }

    @Bean
    WebServerFactoryCustomizer<ConfigurableTomcatWebServerFactory> socketPeerValve() {
        return new FirstValve();
    }
}
