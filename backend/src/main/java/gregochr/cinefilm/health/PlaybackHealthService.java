package gregochr.cinefilm.health;

import gregochr.cinefilm.auth.AppUser;
import gregochr.cinefilm.config.BadRequestException;
import gregochr.cinefilm.config.ConflictException;
import gregochr.cinefilm.config.NotFoundException;
import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.film.EditionRepository;
import gregochr.cinefilm.health.HealthDtos.ChartList;
import gregochr.cinefilm.health.HealthDtos.ChartPart;
import gregochr.cinefilm.health.HealthDtos.ChartRow;
import gregochr.cinefilm.health.HealthDtos.ClientInfo;
import gregochr.cinefilm.health.HealthDtos.HealthReport;
import gregochr.cinefilm.health.HealthDtos.PlaybackList;
import gregochr.cinefilm.health.HealthDtos.PlaybackPage;
import gregochr.cinefilm.health.HealthDtos.PlaybackRow;
import jakarta.persistence.criteria.Predicate;
import gregochr.cinefilm.health.HealthDtos.PlaybackCounts;
import gregochr.cinefilm.health.HealthDtos.PlayingNow;
import gregochr.cinefilm.health.ViewingJoiner.Part;
import gregochr.cinefilm.health.ViewingJoiner.Viewing;
import gregochr.cinefilm.transcode.Ladder;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.data.jpa.domain.Specification;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * Stores and serves the health reports of viewings. A report is client-supplied: it is read as text, bounded, parsed
 * into a typed report, checked by {@link HealthRules} and stored as the server's own serialisation, never as the
 * client's text. A record is the signed-in user's who first reported it: only that user can replace it. What Admin
 * reads back (the lists, the chart, the counts, one record) and what it deletes is the owner's records only;
 * "playing now" is everybody's, as it carries Admin's Stop.
 */
@Service
public class PlaybackHealthService {

    /** Longest request body accepted, in characters. */
    static final int MAX_BODY_LENGTH = 20_000;

    /**
     * How many records are kept for each user; the ones updated longest ago go first, and one user's records never
     * push out another's. The trim runs after each creation and removes whatever is over the cap as that transaction
     * sees the table. Records created at the same moment do
     * not see each other's rows, so they can leave the table over the cap by their number until the next creation
     * trims it again: a bound on growth, not an exact count.
     */
    static final int MAX_ROWS = 2_000;

    /** Shortest watched time, in ms, that counts as a film session: shorter ones are tests, skips and misclicks. */
    public static final long FILM_SESSION_MIN_MS = 180_000;

    /** How far back the Admin summary counts film sessions, by {@code startedAt}. */
    static final Duration SUMMARY_WINDOW = Duration.ofDays(30);

    /** How recently a viewing must have reported to count as playing now. */
    static final Duration PLAYING_WINDOW = Duration.ofMinutes(2);

    /** Most viewings "playing now" lists. */
    static final int PLAYING_NOW_MAX = 10;

    /**
     * Most rows read from the two-minute window before they are reduced to one per edition. A safety bound only: the
     * window holds a few rows in practice, but a player that reloads in a loop must not make the read unbounded, and
     * the cap of {@link #PLAYING_NOW_MAX} applies after the reduction so reloads of one edition cannot hide another.
     */
    static final int PLAYING_NOW_WINDOW_ROWS = 200;

    /** Quality ids by the rung code of a {@code minutes} row (code 1 is the first); code 0 means unknown. */
    private static final List<String> RUNG_IDS = List.of(Ladder.ORIGINAL, Ladder.Q_1080, Ladder.Q_720, Ladder.Q_480,
        Ladder.Q_360, Ladder.Q_240, Ladder.Q_352);

    /** Index of "rung played" in a {@code minutes} row. */
    private static final int RUNG_PLAYED = 2;

    /** Most rows one page of the filtered list holds. */
    static final int MAX_PAGE_SIZE = 100;

    /** Rows in a page when the request names none. */
    static final int DEFAULT_PAGE_SIZE = 20;

    private static final Logger LOG = LoggerFactory.getLogger(PlaybackHealthService.class);
    private static final Pattern PLAYBACK_ID =
        Pattern.compile("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}");

    private final PlaybackHealthRepository repository;
    private final EditionRepository editions;
    private final JsonMapper mapper;
    private final Clock clock;
    private final Set<String> warned = ConcurrentHashMap.newKeySet();

    /** Creates the service over its repositories, the application's JSON mapper and the application clock. */
    public PlaybackHealthService(PlaybackHealthRepository repository, EditionRepository editions, JsonMapper mapper,
                                 Clock clock) {
        this.repository = repository;
        this.editions = editions;
        this.mapper = mapper;
        this.clock = clock;
    }

    /**
     * Records a report: the first of a viewing creates it (and trims the table towards its cap, see
     * {@link #MAX_ROWS}), a later one replaces it only when its {@code seq} is higher, and an equal or lower one is
     * left out without an error.
     *
     * @param userId the signed-in user, never anything the body says
     * @throws NotFoundException when the id's record is another user's, or a new one names no edition
     */
    @Transactional
    public void report(long userId, String playbackId, String body) {
        if (playbackId == null || !PLAYBACK_ID.matcher(playbackId).matches()) {
            throw invalid();
        }
        ParsedReport parsed = parse(body);
        HealthReport report = parsed.report();
        Instant now = clock.instant();
        Optional<PlaybackHealth> existing = repository.findByPlaybackId(playbackId);
        if (existing.isEmpty()) {
            create(userId, playbackId, report, parsed.summary(), now);
        } else if (existing.get().getUserId() != userId) {
            throw notFound();
        } else if (existing.get().getEditionId().equals(report.editionId())) {
            // 0 rows changed means the stored report is as new or newer: not an error.
            repository.replaceIfNewer(playbackId, userId, report.seq().intValue(), parsed.summary(), now,
                HealthFigures.of(report));
        } else {
            throw invalid();
        }
    }

    /** The owner's 20 most recently updated viewings, newest first, without the per-minute track. */
    @Transactional(readOnly = true)
    public PlaybackList recent() {
        List<PlaybackRow> rows = new ArrayList<>();
        Map<String, String> viewingIds = viewingIds();
        for (PlaybackHealth stored : repository.findTop20ByUserIdOrderByUpdatedAtDescIdDesc(AppUser.OWNER_ID)) {
            ObjectNode report = readable(stored);
            if (report != null) {
                report.remove("minutes");
                rows.add(row(stored, report, viewingIds.getOrDefault(stored.getPlaybackId(), stored.getPlaybackId()),
                    null));
            }
        }
        return new PlaybackList(rows);
    }

    /**
     * One page of the owner's viewings, newest {@code startedAt} first (the higher id first on a tie), each without the
     * per-minute track, and the number of all that match. Every filter is optional: {@code since} keeps the viewings
     * that started at or after it, {@code minWatchedMs} those that played at least that long, {@code problems}
     * those whose {@code hasProblem} equals it, {@code source} those of that source ({@code person} or
     * {@code robot}). {@code page} counts from 0 (default 0) and {@code size} is 1 to
     * {@link #MAX_PAGE_SIZE} (default {@link #DEFAULT_PAGE_SIZE}), and {@code page * size} may not pass
     * {@link Integer#MAX_VALUE} (the offset asked of the database); anything else is a 400. A stored report that
     * cannot be read is left out of the page but still counted in the total.
     */
    @Transactional(readOnly = true)
    public PlaybackPage query(Instant since, Long minWatchedMs, Boolean problems, String source,
                              Integer page, Integer size) {
        int pageNumber = page == null ? 0 : page;
        int pageSize = size == null ? DEFAULT_PAGE_SIZE : size;
        if (pageNumber < 0 || pageSize < 1 || pageSize > MAX_PAGE_SIZE
            || (long) pageNumber * pageSize > Integer.MAX_VALUE
            || (minWatchedMs != null && minWatchedMs < 0)
            || (source != null && !HealthFigures.PERSON.equals(source) && !HealthFigures.ROBOT.equals(source))) {
            throw new BadRequestException("Invalid request");
        }
        Sort newestFirst = Sort.by(Sort.Direction.DESC, "startedAt").and(Sort.by(Sort.Direction.DESC, "id"));
        Page<PlaybackHealth> found = repository.findAll(matching(since, minWatchedMs, problems, source),
            PageRequest.of(pageNumber, pageSize, newestFirst));
        List<PlaybackRow> rows = new ArrayList<>();
        Map<String, String> viewingIds = viewingIds();
        for (PlaybackHealth stored : found.getContent()) {
            ObjectNode report = readable(stored);
            if (report != null) {
                report.remove("minutes");
                rows.add(row(stored, report, viewingIds.getOrDefault(stored.getPlaybackId(), stored.getPlaybackId()),
                    null));
            }
        }
        return new PlaybackPage(rows, found.getTotalElements());
    }

    /**
     * Every viewing of the owner's that started at or after {@code since} (all when null) and watched at least
     * {@link #FILM_SESSION_MIN_MS} in all, oldest first so the newest comes last, with only the figures the chart
     * draws. The playbacks of one viewing are joined by {@link ViewingJoiner}; the join reads every row of the window,
     * the short ones included, and the 3-minute line applies to the joined total. The table is capped, so the answer
     * is small and is not paged.
     */
    @Transactional(readOnly = true)
    public ChartList chart(Instant since) {
        List<ChartRow> rows = new ArrayList<>();
        for (Viewing viewing : viewings(since)) {
            if (viewing.watchedMs() >= FILM_SESSION_MIN_MS) {
                rows.add(chartRow(viewing));
            }
        }
        return new ChartList(rows);
    }

    /**
     * The owner's viewings of the last 30 days (by the first part's {@code startedAt}, the boundary included):
     * those that watched at least {@link #FILM_SESSION_MIN_MS} in all, and how many of them had no problem in any
     * part. The rows of the window are loaded and joined, so the counts agree with {@link #chart}.
     */
    @Transactional(readOnly = true)
    public PlaybackCounts playbackCounts() {
        long films = 0;
        long smooth = 0;
        for (Viewing viewing : viewings(clock.instant().minus(SUMMARY_WINDOW))) {
            if (viewing.watchedMs() >= FILM_SESSION_MIN_MS && HealthFigures.PERSON.equals(viewing.first().source())) {
                films++;
                if (!viewing.hasProblem()) {
                    smooth++;
                }
            }
        }
        return new PlaybackCounts(films, smooth);
    }

    /**
     * The first part's playback id of the viewing of every playback, by playback id. Built from every row, as the
     * chart's join is, so a page that cuts a viewing's parts off still names the whole viewing.
     */
    private Map<String, String> viewingIds() {
        Map<String, String> ids = new HashMap<>();
        for (Viewing viewing : viewings(null)) {
            for (Part part : viewing.parts()) {
                ids.put(part.playbackId(), viewing.first().playbackId());
            }
        }
        return ids;
    }

    /** The owner's rows that started at or after {@code since}, oldest first, joined into viewings. */
    private List<Viewing> viewings(Instant since) {
        Sort oldestFirst = Sort.by(Sort.Direction.ASC, "startedAt").and(Sort.by(Sort.Direction.ASC, "id"));
        List<Part> parts = new ArrayList<>();
        for (PlaybackHealth stored : repository.findAll(matching(since, null, null, null), oldestFirst)) {
            HealthReport report = typed(stored);
            ClientInfo client = report == null ? null : report.client();
            parts.add(new Part(stored.getPlaybackId(), stored.getFilmId(), stored.getFilmTitle(),
                stored.getStartedAt(), stored.getUpdatedAt(), stored.getWatchedMs(), stored.getStallCount(),
                stored.getStallMs(), stored.getStartupMs(), stored.isHasProblem(), stored.getEnvironment(),
                report == null ? null : report.operator(), client == null ? null : client.userAgent(),
                client == null ? null : client.touch(), report == null ? null : report.startPositionMs(),
                report == null ? null : report.endPositionMs(), report == null ? null : report.rungMs(),
                stored.getSource()));
        }
        return ViewingJoiner.join(parts);
    }

    private static ChartRow chartRow(Viewing viewing) {
        Part first = viewing.first();
        long stallCount = 0;
        long stallMs = 0;
        Map<String, Long> rungMs = null;
        List<ChartPart> chartParts = new ArrayList<>();
        for (Part part : viewing.parts()) {
            stallCount += part.stallCount();
            stallMs += part.stallMs();
            if (part.rungMs() != null) {
                rungMs = rungMs == null ? new LinkedHashMap<>() : rungMs;
                for (Map.Entry<String, Long> rung : part.rungMs().entrySet()) {
                    rungMs.merge(rung.getKey(), rung.getValue(), Long::sum);
                }
            }
            chartParts.add(new ChartPart(part.playbackId(), part.startedAt(), part.updatedAt(), part.watchedMs(),
                part.environment()));
        }
        return new ChartRow(first.playbackId(), first.filmId(), first.filmTitle(), first.startedAt(),
            viewing.watchedMs(), stallCount, stallMs, first.startupMs(), first.environment(), rungMs,
            first.userAgent(), first.touch(), viewing.last().updatedAt(), first.source(),
            List.copyOf(chartParts));
    }

    /**
     * Everybody's viewings that reported in the last two minutes (the boundary included), newest report first, at most
     * {@link #PLAYING_NOW_MAX}; direct play and HLS alike. Only the newest report of each user's edition lists, so a
     * player that reloaded (a new playback id for the same edition) shows once. A report carries no end marker
     * (the player's exit report is the same snapshot), so a viewing that ended stays listed until
     * two minutes after its last report. The quality is the rung played in the report's last minute, else the quality
     * the viewer chose; a stored report that cannot be read still lists, with no device, no touch hint and no
     * quality.
     */
    @Transactional(readOnly = true)
    public List<PlayingNow> playingNow() {
        Instant since = clock.instant().minus(PLAYING_WINDOW);
        List<PlayingNow> playing = new ArrayList<>();
        Set<UserEdition> listed = new HashSet<>();
        for (PlaybackHealth stored : repository.updatedSince(since, PageRequest.ofSize(PLAYING_NOW_WINDOW_ROWS))) {
            if (playing.size() == PLAYING_NOW_MAX) {
                break;
            }
            if (!listed.add(new UserEdition(stored.getUserId(), stored.getEditionId()))) {
                continue;
            }
            HealthReport report = typed(stored);
            playing.add(new PlayingNow(stored.getPlaybackId(), stored.getEditionId(), stored.getFilmTitle(),
                report == null || report.client() == null ? null : report.client().userAgent(),
                report == null || report.client() == null ? null : report.client().touch(),
                stored.getEnvironment(), report == null ? null : qualityOf(report)));
        }
        return playing;
    }

    private record UserEdition(long userId, long editionId) {
    }

    private static String qualityOf(HealthReport report) {
        // A stored report passed HealthRules: minutes is present, every row has the rung played, codes are 0 to 7.
        List<List<Long>> minutes = report.minutes();
        if (!minutes.isEmpty()) {
            long code = minutes.get(minutes.size() - 1).get(RUNG_PLAYED);
            if (code >= 1 && code <= RUNG_IDS.size()) {
                return RUNG_IDS.get((int) code - 1);
            }
        }
        return report.quality();
    }

    private static Specification<PlaybackHealth> matching(Instant since, Long minWatchedMs, Boolean problems,
                                                              String source) {
        return (root, query, builder) -> {
            List<Predicate> all = new ArrayList<>();
            all.add(builder.equal(root.<Long>get("userId"), AppUser.OWNER_ID));
            if (since != null) {
                all.add(builder.greaterThanOrEqualTo(root.<Instant>get("startedAt"), since));
            }
            if (minWatchedMs != null) {
                all.add(builder.greaterThanOrEqualTo(root.<Long>get("watchedMs"), minWatchedMs));
            }
            if (problems != null) {
                all.add(builder.equal(root.<Boolean>get("hasProblem"), problems));
            }
            if (source != null) {
                all.add(builder.equal(root.<String>get("source"), source));
            }
            return builder.and(all.toArray(Predicate[]::new));
        };
    }

    /**
     * One viewing of the owner's with its whole report; 404 when the id is not one, has no record of the owner's or
     * its report cannot be read.
     */
    @Transactional(readOnly = true)
    public PlaybackRow one(String playbackId) {
        if (playbackId == null || !PLAYBACK_ID.matcher(playbackId).matches()) {
            throw notFound();
        }
        PlaybackHealth stored = repository.findByPlaybackId(playbackId)
            .filter(found -> found.getUserId() == AppUser.OWNER_ID).orElseThrow(PlaybackHealthService::notFound);
        ObjectNode report = readable(stored);
        if (report == null) {
            throw notFound();
        }
        return row(stored, report, null, repository.linkedToJourney(stored.getId()));
    }

    /**
     * Deletes the owner's record of one playback (one part of a viewing, not the whole viewing). Its link to a journey
     * goes with it. A malformed id is a 400 {@code Invalid request}; an id with no record of the owner's, a 404
     * {@code No such playback}; a playback that reported within {@link #PLAYING_WINDOW} (the boundary included, as
     * "playing now" counts it) is a 409 {@code Still playing}, because the player's next report would put the record
     * back.
     */
    @Transactional
    public void delete(String playbackId) {
        if (playbackId == null || !PLAYBACK_ID.matcher(playbackId).matches()) {
            throw new BadRequestException("Invalid request");
        }
        // One conditional statement, so a report that lands between a check and the delete is never deleted.
        Instant cutoff = clock.instant().minus(PLAYING_WINDOW);
        if (repository.deleteQuietByPlaybackId(playbackId, AppUser.OWNER_ID, cutoff) == 0) {
            if (repository.findByPlaybackId(playbackId).filter(found -> found.getUserId() == AppUser.OWNER_ID)
                .isPresent()) {
                throw new ConflictException("Still playing");
            }
            throw notFound();
        }
    }

    private void create(long userId, String playbackId, HealthReport report, String summary, Instant now) {
        Edition edition = editions.findById(report.editionId()).orElseThrow(() -> new NotFoundException(
            "No such edition"));
        PlaybackHealth created = new PlaybackHealth();
        created.setPlaybackId(playbackId);
        created.setUserId(userId);
        created.setEditionId(edition.getId());
        created.setFilmId(edition.getFilm().getId());
        created.setFilmTitle(edition.getFilm().getTitle());
        created.setStartedAt(now.minusMillis(report.elapsedMs()));
        created.setUpdatedAt(now);
        created.setSeq(report.seq().intValue());
        created.setSummary(summary);
        created.setFigures(HealthFigures.of(report));
        repository.save(created);
        long excess = repository.countByUserId(userId) - MAX_ROWS;
        if (excess > 0) {
            repository.deleteAllByIdInBatch(repository.oldestIds(userId, PageRequest.of(0, (int) excess)));
        }
    }

    private record ParsedReport(HealthReport report, String summary) {
    }

    /** Parses and checks a body; the summary is the report serialised again, at most 16,000 characters. */
    private ParsedReport parse(String body) {
        if (body == null || body.length() > MAX_BODY_LENGTH) {
            throw invalid();
        }
        HealthReport report;
        String summary;
        try {
            report = mapper.readValue(body, HealthReport.class);
            HealthRules.validate(report);
            summary = mapper.writeValueAsString(report);
        } catch (JacksonException e) {
            throw invalid();
        }
        if (summary.length() > PlaybackHealth.MAX_SUMMARY_LENGTH) {
            throw invalid();
        }
        return new ParsedReport(report, summary);
    }

    /** The stored report as a typed report, or null when it cannot be read. */
    private HealthReport typed(PlaybackHealth stored) {
        try {
            return mapper.readValue(stored.getSummary(), HealthReport.class);
        } catch (JacksonException e) {
            warnOnce(stored);
            return null;
        }
    }

    /**
     * Warns about an unreadable summary once per playback id for the life of the process (the set is capped at
     * {@link #MAX_ROWS}); the counts read the window's rows on every poll, so a bad row must not warn each time.
     */
    private void warnOnce(PlaybackHealth stored) {
        if (warned.size() < MAX_ROWS && warned.add(stored.getPlaybackId())) {
            LOG.warn("Playback health row {} has an unreadable summary", stored.getId());
        } else {
            LOG.debug("Playback health row {} still has an unreadable summary", stored.getId());
        }
    }

    /** The stored report as a JSON object, or null (and a warning naming only the row) when it cannot be read. */
    private ObjectNode readable(PlaybackHealth stored) {
        try {
            if (mapper.readTree(stored.getSummary()) instanceof ObjectNode object) {
                return object;
            }
        } catch (JacksonException e) {
            // Fall through to the warning below: the row is left out, never a 500.
        }
        LOG.warn("Playback health row {} has an unreadable summary", stored.getId());
        return null;
    }

    private static PlaybackRow row(PlaybackHealth stored, JsonNode report, String viewingId,
                                   Boolean linkedToJourney) {
        return new PlaybackRow(stored.getPlaybackId(), stored.getFilmId(), stored.getFilmTitle(),
            stored.getEditionId(), stored.getStartedAt(), stored.getUpdatedAt(), stored.getSource(), report,
            viewingId, linkedToJourney);
    }

    private static BadRequestException invalid() {
        return new BadRequestException(HealthRules.INVALID);
    }

    private static NotFoundException notFound() {
        return new NotFoundException("No such playback");
    }
}
