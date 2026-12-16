package gregochr.cinefilm.auth;

import jakarta.servlet.ServletException;
import java.io.IOException;
import org.apache.catalina.connector.Request;
import org.apache.catalina.connector.Response;
import org.apache.catalina.valves.ValveBase;

/**
 * Records whether the request is a plain loopback one ({@link IngressPolicy#isBareLoopback}) before Tomcat's
 * forwarded-header handling ({@code server.forward-headers-strategy=native}) can rewrite the address from
 * {@code X-Forwarded-For} (which it believes from any private or loopback peer, and then deletes). Registered only in
 * dev, where {@link IngressPolicy} trusts a loopback peer; it must run before Tomcat's {@code RemoteIpValve}.
 */
public class SocketPeerValve extends ValveBase {

    /** Request attribute holding the answer (a Boolean). */
    public static final String ATTRIBUTE = SocketPeerValve.class.getName() + ".bareLoopback";

    @Override
    public void invoke(Request request, Response response) throws IOException, ServletException {
        request.setAttribute(ATTRIBUTE, IngressPolicy.isBareLoopback(request.getRemoteAddr(),
            request.getHeaderNames()));
        getNext().invoke(request, response);
    }
}
