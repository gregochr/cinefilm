package gregochr.cinefilm.health;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonInclude;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import tools.jackson.databind.JsonNode;

/**
 * Request and response bodies of the playback health endpoints. The report's fields are boxed so a missing one
 * arrives as null and is refused by {@link HealthRules} rather than failing in the JSON parser; unknown fields are
 * ignored, so a field added by a later release of the player does not break an older server.
 */
public final class HealthDtos {

    private HealthDtos() {
    }

    /**
     * The body of {@code PUT /api/playback-health/{playbackId}}: the totals of one playback so far.
     * {@code startPositionMs} and {@code endPositionMs} are the film position of the first and the latest beat; both
     * are optional (a report from a player that predates them has none, and a null is left out of the stored text, so
     * such a report is stored exactly as before) and, when present, from 0 to 2,000,000,000.
     * {@code rebanksStarted}, {@code rebanksDone}, {@code rebanksUndone} and {@code marksForgotten} are the totals of
     * the playback's re-banks started, finished and undone and of the hls.js fragment-error marks the player forgot
     * (stuck-rung and step-up-bank plans). They follow the same rule: optional, a missing one meaning 0, and from 0 to
     * 2,000,000,000 when present.
     * {@code lookaheadMinutes}, {@code lookaheadStretches}, {@code bankRungChanges} and {@code bankBypassRequests}
     * say what the train look-ahead and the film bank did (train-lookahead-plan.md, 5b). All four are optional. The
     * figures follow the rule above; {@code lookaheadStretches} holds at most 50 entries. No position is ever in a
     * report (SECURITY.md rule 7): an entry holds only {@link LookaheadStretch}'s three fields, and any other field
     * of it is dropped, as it is on the report itself.
     * {@code safetyDrops} and {@code forcedSafety} count the gear's safety-net entries and the ones the plan had
     * predicted (gearing-plan.md, decision 8). Both are optional, with the figure rule above.
     * {@code heldUpgradePasses} and {@code heldUpgradedMs} count the held-film upgrade passes started and the film
     * milliseconds whose held copy a better one replaced. Both are optional, with the figure rule above.
     * {@code shortBufferMs}, {@code releaseAheadMinS} and {@code depthReducedByHls} record the short player buffer
     * (short-buffer-plan.md): the playback milliseconds with hls.js's depth lowered, the least film in whole seconds
     * hls.js had ahead at any bank release while the option was on, and the hls.js buffer-full reductions met when
     * raising the depth. All three are optional, with the figure rule above.
     */
    @JsonIgnoreProperties(ignoreUnknown = true)
    public record HealthReport(Long seq, Long editionId, Long elapsedMs, String environment, String operator,
                               Long latencyMs, String engine, String quality, Boolean autoplayRefused,
                               Long startupMs, Long watchedMs, Long stallCount, Long stallMs, Long longestStallMs,
                               Long seekCount, Long seekWaitMs, Long reloadCount, Long reloadMs,
                               Long reconnectCount, Long reconnectMs, Long recoveries, Boolean fellBack,
                               Long stepsDown, Long stepsUp, Long netErrors, Long timeouts, Long kbpsLow,
                               Long kbpsMedian, Long kbpsHigh, Long kbpsSamples, Map<String, Long> rungMs,
                               List<List<Long>> minutes, ClientInfo client,
                               @JsonInclude(JsonInclude.Include.NON_NULL) Long startPositionMs,
                               @JsonInclude(JsonInclude.Include.NON_NULL) Long endPositionMs,
                               @JsonInclude(JsonInclude.Include.NON_NULL) Long rebanksStarted,
                               @JsonInclude(JsonInclude.Include.NON_NULL) Long rebanksDone,
                               @JsonInclude(JsonInclude.Include.NON_NULL) Long rebanksUndone,
                               @JsonInclude(JsonInclude.Include.NON_NULL) Long marksForgotten,
                               @JsonInclude(JsonInclude.Include.NON_NULL) Long lookaheadMinutes,
                               @JsonInclude(JsonInclude.Include.NON_NULL) List<LookaheadStretch> lookaheadStretches,
                               @JsonInclude(JsonInclude.Include.NON_NULL) Long bankRungChanges,
                               @JsonInclude(JsonInclude.Include.NON_NULL) Long bankBypassRequests,
                               @JsonInclude(JsonInclude.Include.NON_NULL) Long safetyDrops,
                               @JsonInclude(JsonInclude.Include.NON_NULL) Long forcedSafety,
                               @JsonInclude(JsonInclude.Include.NON_NULL) Long heldUpgradePasses,
                               @JsonInclude(JsonInclude.Include.NON_NULL) Long heldUpgradedMs,
                               @JsonInclude(JsonInclude.Include.NON_NULL) Long shortBufferMs,
                               @JsonInclude(JsonInclude.Include.NON_NULL) Long releaseAheadMinS,
                               @JsonInclude(JsonInclude.Include.NON_NULL) Long depthReducedByHls) {
    }

    /**
     * One stretch the look-ahead reached during a playback: the need F and the film the bank held ahead of the
     * playhead, in whole seconds, and the rung the bank was on (null when none was known), at that moment. Nothing
     * here says where.
     */
    @JsonIgnoreProperties(ignoreUnknown = true)
    public record LookaheadStretch(Long needS, Long aheadS, String rung) {
    }

    /**
     * The browser's own description of itself, part of a {@link HealthReport}. {@code touch} is whether the device
     * reported more than one touch point ({@code navigator.maxTouchPoints > 1}). It is null in a report from a player
     * that predates it, and a null is left out of the stored text, so such a report is stored exactly as before. It
     * tells an iPad that sends a desktop Mac user agent from a Mac.
     */
    @JsonIgnoreProperties(ignoreUnknown = true)
    public record ClientInfo(String userAgent, String screen, Long cores,
                             @JsonInclude(JsonInclude.Include.NON_NULL) Boolean touch) {
    }

    /** Response of {@code GET /api/admin/playback-health}. */
    public record PlaybackList(List<PlaybackRow> playbacks) {
    }

    /**
     * One viewing as Admin sees it; {@code report} is the stored report as JSON. {@code source} is {@code person} or
     * {@code robot} (the headless viewer), see {@link HealthFigures}. {@code viewingId} (the lists only) is the
     * playbackId of the first part of the viewing this playback belongs to, by {@code ViewingJoiner};
     * {@code linkedToJourney} (the one-playback answer only) says whether a journey is linked to it. Each is left out
     * of the answer when null.
     */
    public record PlaybackRow(String playbackId, Long filmId, String filmTitle, Long editionId, Instant startedAt,
                              Instant updatedAt, String source, JsonNode report,
                              @JsonInclude(JsonInclude.Include.NON_NULL) String viewingId,
                              @JsonInclude(JsonInclude.Include.NON_NULL) Boolean linkedToJourney) {
    }

    /** Response of {@code GET /api/admin/playback-health} with a filter or a page: one page and the count of all. */
    public record PlaybackPage(List<PlaybackRow> playbacks, long total) {
    }

    /**
     * One viewing as the chart needs it: the stored figures of one or more playbacks of one film on one device (see
     * {@code ViewingJoiner}), the time on each rung and the browser's own description of itself. {@code playbackId} is
     * the first part's; {@code watchedMs}, {@code stallCount} and {@code stallMs} are sums; {@code rungMs} is summed
     * per rung (null when no part's stored report can be read); {@code startupMs}, {@code environment},
     * {@code userAgent}, {@code touch} and {@code source} are the first part's. {@code startedAt} is the first
     * part's start and
     * {@code endedAt} the last part's last report. {@code parts} lists the playbacks, oldest first, never empty.
     * {@code touch} is the client's touch hint ({@link ClientInfo}); it is left out of the answer when the report has
     * none, so an old row reads as it did.
     */
    public record ChartRow(String playbackId, Long filmId, String filmTitle, Instant startedAt, long watchedMs,
                           long stallCount, long stallMs, Long startupMs, String environment,
                           Map<String, Long> rungMs, String userAgent,
                           @JsonInclude(JsonInclude.Include.NON_NULL) Boolean touch, Instant endedAt,
                           String source, List<ChartPart> parts) {
    }

    /** One playback of a {@link ChartRow}: its id, when it started and last reported, what it played, where. */
    public record ChartPart(String playbackId, Instant startedAt, Instant endedAt, long watchedMs,
                            String environment) {
    }

    /** Response of {@code GET /api/admin/playback-health/chart}: the viewings, the newest last. */
    public record ChartList(List<ChartRow> sessions) {
    }

    /**
     * Film sessions of the last 30 days, for the Admin summary.
     *
     * @param films viewings (playbacks joined by {@code ViewingJoiner}) that started in the window and watched at
     *     least {@link PlaybackHealthService#FILM_SESSION_MIN_MS} in all
     * @param smooth those of them in which no part had a problem
     */
    public record PlaybackCounts(long films, long smooth) {
    }

    /**
     * One viewing that reported in the last two minutes, for the Admin summary's "Playing now".
     *
     * @param playbackId the viewing's id
     * @param editionId the edition being played
     * @param filmTitle the film's title, as copied at the first report
     * @param device the browser's user agent as reported, or null when the stored report cannot be read or carries
     *     none; the client words it
     * @param touch whether the device reported more than one touch point, or null when the report predates the field
     *     or the stored report cannot be read; with {@code device} it tells an iPad from a Mac
     * @param environment {@code home}, {@code train}, {@code away} or null when the report named none
     * @param quality the rung played in the report's last minute ({@code original}, {@code 1080p} ... {@code 240p},
     *     {@code 352p}), else the quality the viewer chose ({@code auto} included); null when the stored report
     *     cannot be read
     */
    public record PlayingNow(String playbackId, long editionId, String filmTitle, String device, Boolean touch,
                             String environment, String quality) {
    }
}
