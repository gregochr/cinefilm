package gregochr.cinefilm.settings;

import gregochr.cinefilm.auth.SignedInUser;
import gregochr.cinefilm.settings.SettingsDtos.Settings;
import gregochr.cinefilm.settings.SettingsDtos.SettingsUpdate;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/** Admin: the server settings. */
@RestController
public class SettingsController {

    private final ServerSettingsService settings;

    /** Creates the controller over the settings service. */
    public SettingsController(ServerSettingsService settings) {
        this.settings = settings;
    }

    @GetMapping("/api/admin/settings")
    Settings get(@AuthenticationPrincipal SignedInUser user) {
        return settings.current(user.userId());
    }

    @PutMapping("/api/admin/settings")
    Settings update(@AuthenticationPrincipal SignedInUser user,
                    @RequestBody(required = false) SettingsUpdate body) {
        // A body of JSON null (or none) reaches the service as a missing value, which it answers with a 400.
        return settings.update(user.userId(), body == null ? null : body.minutes());
    }
}
