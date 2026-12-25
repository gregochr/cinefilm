package gregochr.cinefilm.playback;

import gregochr.cinefilm.auth.SignedInUser;
import gregochr.cinefilm.auth.ViewerCheck;
import gregochr.cinefilm.film.FilmDtos.Preferences;
import gregochr.cinefilm.playback.PlaybackDtos.HiddenRequest;
import gregochr.cinefilm.playback.PlaybackDtos.HiddenResponse;
import gregochr.cinefilm.playback.PlaybackDtos.PlaybackSnapshot;
import gregochr.cinefilm.playback.PlaybackDtos.PreferencesRequest;
import gregochr.cinefilm.playback.PlaybackDtos.ProgressRequest;
import gregochr.cinefilm.playback.PlaybackDtos.ProgressResponse;
import gregochr.cinefilm.playback.PlaybackDtos.WatchedRequest;
import gregochr.cinefilm.playback.PlaybackDtos.WatchedResponse;
import org.springframework.dao.PessimisticLockingFailureException;
import org.springframework.security.authentication.AuthenticationCredentialsNotFoundException;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/**
 * Progress, watched, Continue watching visibility, undo and preferences endpoints. Each acts on the signed-in user's
 * own data: the user comes from the session, never from the request.
 */
@RestController
public class PlaybackController {

    private final PlaybackService playback;
    private final PreferencesService preferences;

    private final ViewerCheck viewers;

    /** Creates the controller over the playback and preferences services and the sign-in check. */
    public PlaybackController(PlaybackService playback, PreferencesService preferences, ViewerCheck viewers) {
        this.playback = playback;
        this.preferences = preferences;
        this.viewers = viewers;
    }

    @PutMapping("/api/editions/{id}/progress")
    ProgressResponse progress(@AuthenticationPrincipal SignedInUser user, @PathVariable Long id,
                              @RequestBody ProgressRequest body) {
        try {
            return playback.reportProgress(user.userId(), id, body.positionMs());
        } catch (PessimisticLockingFailureException e) {
            // The database may stop this write to let the removal of its user through (PeopleService.delete).
            if (viewers.stillStands(user)) {
                throw e;
            }
            throw new AuthenticationCredentialsNotFoundException("The sign-in has ended");
        }
    }

    @PostMapping("/api/editions/{id}/watched")
    WatchedResponse watched(@AuthenticationPrincipal SignedInUser user, @PathVariable Long id,
                            @RequestBody WatchedRequest body) {
        return playback.setWatched(user.userId(), id, body.watched());
    }

    @PutMapping("/api/editions/{id}/continue-watching")
    HiddenResponse continueWatching(@AuthenticationPrincipal SignedInUser user, @PathVariable Long id,
                                    @RequestBody HiddenRequest body) {
        return playback.setHiddenFromContinueWatching(user.userId(), id, body.hidden());
    }

    @PutMapping("/api/editions/{id}/playback-state")
    PlaybackSnapshot restore(@AuthenticationPrincipal SignedInUser user, @PathVariable Long id,
                             @RequestBody PlaybackSnapshot body) {
        return playback.restore(user.userId(), id, body);
    }

    @PutMapping("/api/films/{id}/preferences")
    Preferences preferences(@AuthenticationPrincipal SignedInUser user, @PathVariable Long id,
                            @RequestBody PreferencesRequest body) {
        return preferences.update(user.userId(), id, body);
    }
}
