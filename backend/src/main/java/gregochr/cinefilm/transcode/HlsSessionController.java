package gregochr.cinefilm.transcode;

import gregochr.cinefilm.auth.SignedInUser;
import gregochr.cinefilm.auth.ViewerCheck;
import gregochr.cinefilm.transcode.SessionDtos.CreateRequest;
import gregochr.cinefilm.transcode.SessionDtos.SessionCreated;
import java.util.Map;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.authentication.AuthenticationCredentialsNotFoundException;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/**
 * Adaptive-streaming sessions: create, the playlists and segments, and end. Every route needs the session cookie, and
 * a session is its maker's: anyone else is answered as for a session that does not exist.
 */
@RestController
public class HlsSessionController {

    private static final MediaType PLAYLIST = MediaType.parseMediaType("application/vnd.apple.mpegurl");
    private static final MediaType SEGMENT = MediaType.parseMediaType("video/mp2t");

    private final SessionService service;

    private final ViewerCheck viewers;

    /** Creates the controller over the session service and the sign-in check. */
    public HlsSessionController(SessionService service, ViewerCheck viewers) {
        this.service = service;
        this.viewers = viewers;
    }

    @PostMapping("/api/editions/{id}/sessions")
    @ResponseStatus(HttpStatus.CREATED)
    SessionCreated create(@AuthenticationPrincipal SignedInUser user, @PathVariable Long id,
                          @RequestBody CreateRequest request) {
        SessionCreated created = service.create(user.userId(), id, request, user.signInVersion());
        // Making a session can take seconds, and the maker's access may have ended meanwhile, after their sessions
        // were ended. Asked again now that it exists: one of the two always sees it.
        boolean stands = false;
        try {
            stands = viewers.stillStands(user);
        } finally {
            if (!stands) {
                service.end(user.userId(), created.sessionId());
            }
        }
        if (!stands) {
            throw new AuthenticationCredentialsNotFoundException("The sign-in has ended");
        }
        return created;
    }

    @GetMapping("/api/sessions/{id}/master.m3u8")
    ResponseEntity<String> master(@AuthenticationPrincipal SignedInUser user, @PathVariable String id) {
        return playlist(service.master(user.userId(), id));
    }

    @GetMapping("/api/sessions/{id}/{rung}/index.m3u8")
    ResponseEntity<String> media(@AuthenticationPrincipal SignedInUser user, @PathVariable String id,
                                 @PathVariable String rung) {
        return playlist(service.media(user.userId(), id, rung));
    }

    @GetMapping("/api/sessions/{id}/{rung}/{file}")
    ResponseEntity<Resource> segment(@AuthenticationPrincipal SignedInUser user, @PathVariable String id,
                                     @PathVariable String rung, @PathVariable String file) {
        return ResponseEntity.ok().contentType(SEGMENT).cacheControl(CacheControl.noStore())
            .body(new FileSystemResource(service.segment(user.userId(), id, rung, file)));
    }

    @DeleteMapping("/api/sessions/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void end(@AuthenticationPrincipal SignedInUser user, @PathVariable String id) {
        service.end(user.userId(), id);
    }

    private static ResponseEntity<String> playlist(String text) {
        return ResponseEntity.ok().contentType(PLAYLIST).cacheControl(CacheControl.noStore()).body(text);
    }

    @ExceptionHandler(SegmentNotReadyException.class)
    ResponseEntity<Map<String, String>> notReady(SegmentNotReadyException e) {
        return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).header(HttpHeaders.RETRY_AFTER, "1")
            .body(Map.of("error", e.getMessage()));
    }

    @ExceptionHandler(SessionUnavailableException.class)
    ResponseEntity<Map<String, String>> unavailable(SessionUnavailableException e) {
        return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).body(Map.of("error", e.getMessage()));
    }
}
