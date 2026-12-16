package gregochr.cinefilm.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.same;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.util.Collections;
import java.util.List;
import org.apache.catalina.Valve;
import org.apache.catalina.connector.Request;
import org.apache.catalina.connector.Response;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.boot.tomcat.ConfigurableTomcatWebServerFactory;

/** The valve leaves Tomcat's pipeline untouched except for one attribute, and the config puts it first. */
class SocketPeerValveTest {

    private final Request request = mock(Request.class);
    private final Response response = mock(Response.class);
    private final Valve next = mock(Valve.class);
    private final SocketPeerValve valve = new SocketPeerValve();

    private void invokeFor(String peer, List<String> headers) throws Exception {
        when(request.getRemoteAddr()).thenReturn(peer);
        when(request.getHeaderNames()).thenReturn(Collections.enumeration(headers));
        valve.setNext(next);
        valve.invoke(request, response);
    }

    @Test
    void aPlainLoopbackRequestIsRecordedAsBareAndPassedOn() throws Exception {
        invokeFor("127.0.0.1", List.of("Host", "Accept"));

        verify(request).setAttribute(SocketPeerValve.ATTRIBUTE, true);
        verify(next).invoke(same(request), same(response));
    }

    @Test
    void aLoopbackRequestCarryingAForwardedHeaderIsRecordedAsNotBare() throws Exception {
        invokeFor("127.0.0.1", List.of("Host", "X-Forwarded-For"));

        verify(request).setAttribute(SocketPeerValve.ATTRIBUTE, false);
        verify(next).invoke(same(request), same(response));
    }

    @Test
    void theConfigsCustomizerRunsBeforeEveryOtherSoTheValveIsFirstInThePipeline() {
        Object customizer = new SocketPeerConfig().socketPeerValve();

        assertThat(customizer).isInstanceOf(org.springframework.core.Ordered.class);
        assertThat(((org.springframework.core.Ordered) customizer).getOrder())
            .isEqualTo(org.springframework.core.Ordered.HIGHEST_PRECEDENCE);
    }

    @Test
    void theConfigAddsOneValveToTheEngine() {
        ConfigurableTomcatWebServerFactory factory = mock(ConfigurableTomcatWebServerFactory.class);

        new SocketPeerConfig().socketPeerValve().customize(factory);

        ArgumentCaptor<Valve> added = ArgumentCaptor.forClass(Valve.class);
        verify(factory).addEngineValves(added.capture());
        assertThat(added.getAllValues()).singleElement().isInstanceOf(SocketPeerValve.class);
    }
}
