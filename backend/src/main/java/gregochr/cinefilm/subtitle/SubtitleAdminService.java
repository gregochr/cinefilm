package gregochr.cinefilm.subtitle;

import gregochr.cinefilm.config.BadRequestException;
import gregochr.cinefilm.config.ConflictException;
import gregochr.cinefilm.config.NotFoundException;
import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.film.EditionRepository;
import gregochr.cinefilm.film.EditionTimeline;
import gregochr.cinefilm.film.MediaFile;
import gregochr.cinefilm.film.MediaFileRepository;
import gregochr.cinefilm.film.Presence;
import gregochr.cinefilm.library.LibraryLock;
import gregochr.cinefilm.subtitle.ForcedResolver.DownloadState;
import gregochr.cinefilm.subtitle.ForcedResolver.Resolution;
import gregochr.cinefilm.subtitle.SidecarPrecedence.Pick;
import gregochr.cinefilm.subtitle.SidecarPrecedence.Slot;
import gregochr.cinefilm.subtitle.SubtitleDtos.AlignmentDto;
import gregochr.cinefilm.subtitle.SubtitleDtos.AttachRequest;
import gregochr.cinefilm.subtitle.SubtitleDtos.CheckDto;
import gregochr.cinefilm.subtitle.SubtitleDtos.CueDto;
import gregochr.cinefilm.subtitle.SubtitleDtos.CuesDto;
import gregochr.cinefilm.subtitle.SubtitleDtos.DriftDto;
import gregochr.cinefilm.subtitle.SubtitleDtos.OffsetRequest;
import gregochr.cinefilm.subtitle.SubtitleDtos.RetimeRequest;
import gregochr.cinefilm.subtitle.SubtitleDtos.SidecarDto;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Supplier;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Admin's view of the forced subtitle files and downloads and the owner's actions on them: attach a file to an edition
 * (and part), give it back to automatic matching, nudge its timing, say it looks right (which is also "use my file":
 * a verified file is proven and plays first), and remove a download (never offered again for that edition). Every
 * action takes the row id of a subtitle and, for an attach, the id of an edition: nothing takes a path. A re-attach or
 * a detach takes the owner's check away (a nudge keeps it); so does any change to the edition's parts (see
 * {@link SubtitleSidecar#isVerifiedFor}).
 */
@Service
public class SubtitleAdminService {

    private static final Logger LOG = LoggerFactory.getLogger(SubtitleAdminService.class);

    /** The largest nudge either way, in milliseconds (ten minutes). */
    public static final int MAX_OFFSET_MS = 600_000;

    private final SubtitleSidecarRepository sidecars;
    private final MediaFileRepository files;
    private final EditionRepository editions;
    private final SidecarSync sync;
    private final ForcedResolver resolver;
    private final ForcedDownloadBlockRepository blocks;
    private final Clock clock;
    private final LibraryLock lock;
    private final TransactionTemplate tx;
    private final ApplicationEventPublisher events;
    private final FilmRates filmRates;
    private final SubtitleRetimeService retimer;
    private final RetimeMode retimeMode;

    /** Creates the service. */
    public SubtitleAdminService(SubtitleSidecarRepository sidecars, MediaFileRepository files,
                                EditionRepository editions, SidecarSync sync, ForcedResolver resolver,
                                ForcedDownloadBlockRepository blocks, Clock clock, LibraryLock lock,
                                PlatformTransactionManager transactions, ApplicationEventPublisher events,
                                FilmRates filmRates, SubtitleRetimeService retimer,
                                @Value("${cinefilm.subtitles.retime:on}") String retimeSetting) {
        this.sidecars = sidecars;
        this.files = files;
        this.editions = editions;
        this.sync = sync;
        this.resolver = resolver;
        this.blocks = blocks;
        this.clock = clock;
        this.lock = lock;
        this.tx = new TransactionTemplate(transactions);
        this.events = events;
        this.filmRates = filmRates;
        this.retimer = retimer;
        this.retimeMode = RetimeMode.parse(retimeSetting);
    }

    /**
     * Every subtitle file with where it belongs and how it reads: the forced ones (with their checks and what
     * playback does with them) and the full English ones (with only whether the film page offers them). In path
     * order. The two kinds are built apart, so a full file is never part of what the forced logic works out.
     */
    @Transactional(readOnly = true)
    public List<SidecarDto> list() {
        List<SubtitleSidecar> forcedRows = sidecars.findAllByKindOrderByPathAscIdAsc(SubtitleKind.FORCED);
        List<SubtitleSidecar> fullRows = sidecars.findAllByKindOrderByPathAscIdAsc(SubtitleKind.FULL);
        // The film rates of every download of both kinds, read once for the whole list.
        Map<Long, Double> rates = downloadRates(forcedRows, fullRows);
        List<SidecarDto> forced = build(forcedRows, rates);
        if (fullRows.isEmpty()) {
            return forced;
        }
        List<SidecarDto> all = new ArrayList<>(forced);
        all.addAll(buildFull(fullRows, rates));
        all.sort(Comparator.comparing(SidecarDto::path).thenComparing(SidecarDto::id));
        return all;
    }

    /**
     * A file's cues on the edition's timeline, its offset applied (a cue never starts before 0).
     *
     * @param id the file's row id
     * @return the offset and the cues
     * @throws NotFoundException when there is no such file
     */
    @Transactional(readOnly = true)
    public CuesDto cues(Long id) {
        SubtitleSidecar sidecar = find(id);
        long start = 0;
        MediaFile file = file(sidecar);
        if (file != null) {
            start = slotStartMs(file.getEdition(), file, sidecar.isWholeEdition());
        }
        long shift = start + sidecar.getOffsetMs();
        List<CueDto> cues = SrtParser.cues(sidecar.getCuesText()).stream()
            .map(c -> new CueDto(Math.max(0, c.startMs() + shift), Math.max(0, c.endMs() + shift), c.text()))
            .toList();
        return new CuesDto(sidecar.getOffsetMs(), cues);
    }

    /**
     * Attaches a file to an edition: for the whole edition (part null; stored against part 1) or for one part. The
     * scan never matches it again by name.
     *
     * @param id the file's row id
     * @param request the edition and the part
     * @return the file as listed afterwards
     * @throws NotFoundException when the file or the edition is unknown
     * @throws BadRequestException when there is no edition id, the edition has no film file or has no such part
     */
    public SidecarDto attach(Long id, AttachRequest request) {
        return locked(() -> attachLocked(id, request));
    }

    private SidecarDto attachLocked(Long id, AttachRequest request) {
        SubtitleSidecar sidecar = findFile(id);
        if (request == null || request.editionId() == null) {
            throw new BadRequestException("Pick an edition");
        }
        Edition edition = editions.findById(request.editionId())
            .orElseThrow(() -> new NotFoundException("No such edition"));
        List<MediaFile> parts = edition.originalParts();
        if (parts.isEmpty()) {
            throw new BadRequestException("That edition has no film file");
        }
        MediaFile target = request.part() == null ? parts.get(0)
            : parts.stream().filter(p -> p.getPartNumber() == request.part()).findFirst()
                .orElseThrow(() -> new BadRequestException("That edition has no part " + request.part()));
        // A single file is timed from its own start, so it stays right if another file is joined before it later.
        sidecar.retarget(target.getId(), request.part() == null && parts.size() > 1);
        sidecar.setOwnerAttached(true);
        changed(sidecar);
        return one(id);
    }

    /**
     * Takes the owner's attachment away: the file goes back to being matched by name, from the next scan and from
     * now.
     *
     * @param id the file's row id
     * @return the file as listed afterwards
     * @throws NotFoundException when there is no such file
     */
    public SidecarDto detach(Long id) {
        return locked(() -> detachLocked(id));
    }

    private SidecarDto detachLocked(Long id) {
        SubtitleSidecar sidecar = findFile(id);
        sidecar.setOwnerAttached(false);
        // The rematch below puts it back where its name says, or nowhere; an automatic offset survives a rematch to the
        // same place.
        changed(sidecar);
        sync.rematch(sidecar);
        return one(id);
    }

    /**
     * Sets the file's timing offset.
     *
     * @param id the file's row id
     * @param request the offset in milliseconds, within {@link #MAX_OFFSET_MS} either way
     * @return the file as listed afterwards
     * @throws NotFoundException when there is no such file
     * @throws BadRequestException when the offset is missing or too large
     */
    public SidecarDto offset(Long id, OffsetRequest request) {
        return locked(() -> offsetLocked(id, request));
    }

    private SidecarDto offsetLocked(Long id, OffsetRequest request) {
        SubtitleSidecar sidecar = find(id);
        if (request == null || request.offsetMs() == null) {
            throw new BadRequestException("An offset is required");
        }
        if (request.offsetMs() < -MAX_OFFSET_MS || request.offsetMs() > MAX_OFFSET_MS) {
            throw new BadRequestException("The offset must be within 10 minutes either way");
        }
        sidecar.setOffsetMs(request.offsetMs());
        // The owner's word, even a reset to 0: the timing check never changes this file's offset again.
        sidecar.setOffsetSource(SubtitleSidecar.OffsetSource.OWNER);
        // A nudge keeps the owner's "Looks right" (owner decision 2026-11-16): it is the same file with the same
        // lines, so what proves it and serves it is unchanged. Only the version moves, so the player reloads it.
        sidecar.setUpdatedAt(clock.instant());
        return one(id);
    }

    /**
     * The owner's choice for one download: retime it onto the film's timeline, or leave it as it was timed. Applied at
     * once under the library lock, so the retime job (which reads the row again under the same lock) either waits or
     * finds the choice made, and never overwrites it. "On" holds whatever {@code cinefilm.subtitles.retime} says,
     * except {@code restore}, the rollback, which it would undo: that is refused. After the commit a rewrite or a
     * restore is published as {@link SubtitleCuesRewritten}, as the job does.
     *
     * @param id the download's row id
     * @param request {@code retime} true or false
     * @return the file as listed afterwards
     * @throws NotFoundException when there is no such subtitle
     * @throws BadRequestException when the choice is missing or the file is not a download
     * @throws ConflictException when the library lock is busy, or "on" while the setting is {@code restore}
     */
    public SidecarDto retime(Long id, RetimeRequest request) {
        return published(id, lockedRun(() -> retimeLocked(id, request)));
    }

    /**
     * The owner's Undo of a drift flag on one forced download: its {@code drift} becomes OFF (the flag is ignored from
     * then on and never set again) and the file goes back to its stated k at once, by the same rewrite or restore the
     * retime route uses, under the same lock. Doing it twice changes nothing. There is no way back from it.
     *
     * @param id the download's row id
     * @return the file as listed afterwards
     * @throws NotFoundException when there is no such subtitle
     * @throws BadRequestException when the file is not a flagged forced download from OpenSubtitles
     * @throws ConflictException when the library lock is busy
     */
    public SidecarDto driftUndo(Long id) {
        return published(id, lockedRun(() -> driftUndoLocked(id)));
    }

    private Retimed driftUndoLocked(Long id) {
        SubtitleSidecar sidecar = find(id);
        if (!sidecar.isDownload() || sidecar.getKind() != SubtitleKind.FORCED || DriftRule.target(sidecar) == null) {
            throw new BadRequestException("Only a forced subtitle from OpenSubtitles that the drift check flagged "
                + "can be undone");
        }
        SubtitleRetimeService.Outcome outcome = retimer.applyDriftUndo(sidecar,
            retimeMode == RetimeMode.RESTORE ? RetimeMode.RESTORE : RetimeMode.ON);
        return new Retimed(one(id), outcome);
    }

    /**
     * The change has committed: tells the listeners that keep what they measured of the old cues, as the job does. A
     * listener that fails must not turn the committed change into an error the client would retry.
     */
    private SidecarDto published(Long id, Retimed done) {
        if (done.outcome() == SubtitleRetimeService.Outcome.REWRITTEN
            || done.outcome() == SubtitleRetimeService.Outcome.RESTORED) {
            try {
                events.publishEvent(new SubtitleCuesRewritten(Set.of(id)));
            } catch (RuntimeException e) {
                LOG.warn("A listener of the subtitle retime failed: {}", e.getClass().getSimpleName());
            }
        }
        return done.dto();
    }

    /** What a retime choice did, for the caller to publish after the commit. */
    private record Retimed(SidecarDto dto, SubtitleRetimeService.Outcome outcome) {
    }

    private Retimed retimeLocked(Long id, RetimeRequest request) {
        SubtitleSidecar sidecar = find(id);
        if (request == null || request.retime() == null) {
            throw new BadRequestException("Say whether to retime it");
        }
        if (!sidecar.isDownload()) {
            throw new BadRequestException("Only a subtitle downloaded from OpenSubtitles can be retimed");
        }
        if (request.retime() && retimeMode == RetimeMode.RESTORE) {
            // The rollback is putting every retimed file back: an "on" now would be undone by the next run.
            throw new ConflictException("Retiming is being undone on this server; try again once that is finished");
        }
        if (request.retime() && sidecar.getRetime() == RetimeChoice.OFF_FITS) {
            // Its fit to the film's own English track proves it is on this copy's timeline: retiming would break it,
            // and nothing would set OFF_FITS back.
            throw new ConflictException("This file already fits this copy as it is, so it is not retimed");
        }
        SubtitleRetimeService.Outcome outcome = retimer.applyChoice(sidecar, request.retime());
        return new Retimed(one(id), outcome);
    }

    /**
     * Records that the owner has checked the lines (the timing is the owner's own from then on), against the
     * edition's parts as they are now.
     *
     * @param id the file's row id
     * @return the file as listed afterwards
     * @throws NotFoundException when there is no such file
     * @throws BadRequestException when the file is not attached to a film yet
     */
    public SidecarDto verify(Long id) {
        return locked(() -> verifyLocked(id));
    }

    private SidecarDto verifyLocked(Long id) {
        SubtitleSidecar sidecar = findForced(id);
        MediaFile file = file(sidecar);
        if (file == null) {
            throw new BadRequestException("Attach the subtitle to a film first");
        }
        Instant now = clock.instant();
        sidecar.setOwnerVerifiedAt(now);
        sidecar.setVerifiedParts(SubtitleSidecar.partsKey(partIds(file.getEdition())));
        sidecar.setUpdatedAt(now);
        return one(id);
    }

    /**
     * Takes the owner's check away.
     *
     * @param id the file's row id
     * @return the file as listed afterwards
     * @throws NotFoundException when there is no such file
     */
    public SidecarDto unverify(Long id) {
        return locked(() -> unverifyLocked(id));
    }

    private SidecarDto unverifyLocked(Long id) {
        SubtitleSidecar sidecar = findForced(id);
        sidecar.clearVerification();
        sidecar.setUpdatedAt(clock.instant());
        return one(id);
    }

    /**
     * Removes a subtitle downloaded from OpenSubtitles. The file is blocked for its edition (and IMDb id) for good, so
     * no later run offers it again; the next best candidate is looked for (an event starts the download run). A
     * subtitle beside the film is never removed here: it is the owner's file ("Looks right" says to use it).
     *
     * @param id the download's row id
     * @throws NotFoundException when there is no such subtitle
     * @throws BadRequestException when it is not a download
     * @throws ConflictException when a scan is running
     */
    public void remove(Long id) {
        Long editionId = lockedRun(() -> removeLocked(id));
        // The removal has committed: a listener that fails (say, its executor refuses the run) must not turn it into an
        // error the client would retry.
        try {
            events.publishEvent(new SubtitleDownloadRemoved(editionId));
        } catch (RuntimeException e) {
            LOG.warn("A listener of the subtitle download removal failed: {}", e.getClass().getSimpleName());
        }
    }

    private Long removeLocked(Long id) {
        SubtitleSidecar sidecar = find(id);
        if (!sidecar.isDownload()) {
            throw new BadRequestException("Only a subtitle downloaded from OpenSubtitles can be removed");
        }
        // The edition it was made for, which is not where its file is now if an edit moved the file.
        Long editionId = Downloads.madeForEditionId(sidecar);
        // An edit may have deleted that edition: there is nothing left to block for then (and the key would not hold).
        if (editions.existsById(editionId) && !blocks.existsByEditionIdAndImdbIdAndOsFileIdAndKind(editionId,
            sidecar.getImdbId(), sidecar.getOpenSubtitlesFileId(), sidecar.getKind())) {
            ForcedDownloadBlock block = new ForcedDownloadBlock();
            block.setKind(sidecar.getKind());
            block.setEditionId(editionId);
            block.setImdbId(sidecar.getImdbId());
            block.setOsFileId(sidecar.getOpenSubtitlesFileId());
            block.setRemovedAt(clock.instant());
            blocks.save(block);
        }
        // Its timing fit and comparison go with it (foreign keys cascade).
        sidecars.delete(sidecar);
        return editionId;
    }

    /**
     * A scan rewrites the sidecar rows, so a change is refused (409) while one runs, as Fix match is. The lock is
     * taken outside the transaction and given back only after it has committed.
     */
    private SidecarDto locked(Supplier<SidecarDto> work) {
        return lockedRun(work);
    }

    private <T> T lockedRun(Supplier<T> work) {
        if (!lock.tryAcquire(LibraryLock.SUBTITLE)) {
            throw new ConflictException(lock.busyText());
        }
        try {
            return tx.execute(status -> work.get());
        } finally {
            lock.release();
        }
    }

    private void changed(SubtitleSidecar sidecar) {
        sidecar.clearVerification();
        sidecar.setUpdatedAt(clock.instant());
    }

    private SubtitleSidecar find(Long id) {
        return sidecars.findById(id).orElseThrow(() -> new NotFoundException("No such subtitle"));
    }

    /**
     * A forced subtitle: "Looks right" is the owner's word on forced lines and their timing, and it only means
     * something to the forced logic, so a full file has none.
     */
    private SubtitleSidecar findForced(Long id) {
        SubtitleSidecar sidecar = find(id);
        if (sidecar.getKind() != SubtitleKind.FORCED) {
            throw new BadRequestException("Only a forced subtitle can be checked");
        }
        return sidecar;
    }

    /** A subtitle beside the film: a download has no file to attach or give back to matching. */
    private SubtitleSidecar findFile(Long id) {
        SubtitleSidecar sidecar = find(id);
        if (sidecar.isDownload()) {
            throw new BadRequestException("A downloaded subtitle belongs to its edition and cannot be attached");
        }
        return sidecar;
    }

    private MediaFile file(SubtitleSidecar sidecar) {
        return sidecar.getMediaFileId() == null ? null : files.findById(sidecar.getMediaFileId()).orElse(null);
    }

    private SidecarDto one(Long id) {
        sidecars.flush();
        return list().stream().filter(d -> d.id().equals(id)).findFirst().orElseThrow();
    }

    private List<SidecarDto> build(List<SubtitleSidecar> all, Map<Long, Double> rates) {
        Set<Long> fileIds = all.stream().map(SubtitleSidecar::getMediaFileId).filter(i -> i != null)
            .collect(Collectors.toSet());
        Map<Long, MediaFile> fileById = new HashMap<>();
        files.findAllById(fileIds).forEach(f -> fileById.put(f.getId(), f));
        Map<Long, Edition> editionById = new HashMap<>();
        for (SubtitleSidecar sidecar : all) {
            MediaFile file = fileById.get(sidecar.getMediaFileId());
            if (file != null) {
                editionById.put(file.getEdition().getId(), file.getEdition());
            }
        }
        Map<Long, Resolution> resolutions = resolver.resolve(editionById.values());
        Set<Long> served = new HashSet<>();
        Set<Long> conflicting = new HashSet<>();
        Map<Long, CheckDto> checks = new HashMap<>();
        Map<Long, AlignmentDto> alignments = new HashMap<>();
        Map<Long, String> reasons = new HashMap<>();
        Set<Long> replaced = new HashSet<>();
        for (Resolution resolution : resolutions.values()) {
            if (resolution.decision().fileReplaced()) {
                resolution.filePick().slots().forEach(slot -> replaced.add(slot.sidecar().getId()));
            }
            // A file on an edition whose later part's start is unknown cannot be placed on its timeline: not served.
            if (!resolution.chosen().slots().isEmpty()
                && ServedSubtitles.version(resolution.edition(), resolution.chosen()) != null) {
                resolution.chosen().slots().forEach(slot -> served.add(slot.sidecar().getId()));
            }
            conflicting.addAll(resolution.filePick().conflicting());
            // The owner's files share the edition's one comparison; each download has its own.
            for (Slot slot : resolution.filePick().slots()) {
                if (resolution.fileCheck() != null) {
                    checks.put(slot.sidecar().getId(), resolution.fileCheck());
                }
            }
            for (DownloadState download : resolution.downloads()) {
                if (download.check() != null) {
                    checks.put(download.sidecar().getId(), download.check());
                }
            }
            alignments.putAll(resolution.alignments());
            reasons.putAll(resolution.reasons());
        }
        List<SidecarDto> dtos = new ArrayList<>();
        for (SubtitleSidecar sidecar : all) {
            MediaFile file = fileById.get(sidecar.getMediaFileId());
            Long id = sidecar.getId();
            dtos.add(dto(sidecar, file, conflicting.contains(id), served.contains(id), checks.get(id),
                alignments.get(id), reasons.get(id), replaced.contains(id), rateOf(sidecar, rates),
                DriftLine.of(sidecar, driftFilm(sidecar, rates), retimer.driftMode())));
        }
        return dtos;
    }

    /** The film rate of every edition a download was made for, read once for the whole list. */
    private Map<Long, Double> downloadRates(List<SubtitleSidecar> forced, List<SubtitleSidecar> full) {
        Set<Long> editionIds = java.util.stream.Stream.concat(forced.stream(), full.stream())
            .filter(SubtitleSidecar::isDownload).map(Downloads::madeForEditionId).collect(Collectors.toSet());
        return editionIds.isEmpty() ? Map.of() : filmRates.forEditions(editionIds);
    }

    private static Double driftFilm(SubtitleSidecar sidecar, Map<Long, Double> rates) {
        return sidecar.isDownload() ? rates.get(Downloads.madeForEditionId(sidecar)) : null;
    }

    private RateLine rateOf(SubtitleSidecar sidecar, Map<Long, Double> rates) {
        // An "on" is refused while the setting is restore, so no "Retime" is offered then.
        return RateLine.of(sidecar, sidecar.isDownload() ? rates.get(Downloads.madeForEditionId(sidecar)) : null,
            retimeMode != RetimeMode.RESTORE);
    }

    /**
     * The full English files as listed (the owner's and downloaded ones): where each belongs, and whether the film
     * page offers it ({@link FullChoice}'s pick over the full files only: the owner's file wins over a download). They
     * have no comparison, no timing fit and no download to replace them, and nothing here reads the forced resolver.
     */
    private List<SidecarDto> buildFull(List<SubtitleSidecar> all, Map<Long, Double> rates) {
        Set<Long> fileIds = all.stream().map(SubtitleSidecar::getMediaFileId).filter(i -> i != null)
            .collect(Collectors.toSet());
        Map<Long, MediaFile> fileById = new HashMap<>();
        files.findAllById(fileIds).forEach(f -> fileById.put(f.getId(), f));
        Map<Long, Edition> editionById = new HashMap<>();
        Map<Long, List<SubtitleSidecar>> rowsByEdition = new HashMap<>();
        for (SubtitleSidecar sidecar : all) {
            MediaFile file = fileById.get(sidecar.getMediaFileId());
            if (file != null) {
                editionById.put(file.getEdition().getId(), file.getEdition());
                rowsByEdition.computeIfAbsent(file.getEdition().getId(), k -> new ArrayList<>()).add(sidecar);
            }
        }
        Set<Long> served = new HashSet<>();
        Set<Long> conflicting = new HashSet<>();
        Set<Long> noTimeline = new HashSet<>();
        Set<Long> ownerEditions = new HashSet<>();
        Set<Long> ownerConflicts = new HashSet<>();
        for (Edition edition : editionById.values()) {
            FullChoice choice = FullChoice.of(edition, rowsByEdition.get(edition.getId()));
            Pick pick = choice.pick();
            if (!choice.download() && !pick.slots().isEmpty()) {
                ownerEditions.add(edition.getId());
            } else if (!choice.download() && !pick.conflicting().isEmpty()) {
                ownerConflicts.add(edition.getId());
            }
            conflicting.addAll(pick.conflicting());
            // A file on an edition whose later part's start is unknown cannot be placed on its timeline: not offered.
            Set<Long> picked = (ServedSubtitles.version(edition, pick) != null ? served : noTimeline);
            pick.slots().forEach(slot -> picked.add(slot.sidecar().getId()));
        }
        List<SidecarDto> dtos = new ArrayList<>();
        for (SubtitleSidecar sidecar : all) {
            MediaFile file = fileById.get(sidecar.getMediaFileId());
            Long id = sidecar.getId();
            String beaten = file == null || !sidecar.isDownload() ? null : downloadNotUsed(file.getEdition(),
                ownerEditions, ownerConflicts);
            String reason = fullReason(sidecar, conflicting.contains(id), served.contains(id),
                noTimeline.contains(id), beaten);
            dtos.add(dto(sidecar, file, conflicting.contains(id), served.contains(id), null, null, reason, false,
                rateOf(sidecar, rates), null));
        }
        return dtos;
    }

    /** Why a full download is not used when something other than another download is the cause, else null. */
    private static String downloadNotUsed(Edition edition, Set<Long> ownerEditions,
                                          Set<Long> ownerConflicts) {
        if (Downloads.isNotNeeded(edition, SubtitleKind.FULL)) {
            return "Not used: this film is marked as needing no full subtitles";
        }
        if (ownerConflicts.contains(edition.getId())) {
            return "Not used: your own full files compete for the same place, so none plays";
        }
        return ownerEditions.contains(edition.getId()) ? "Not used: your own full file plays instead" : null;
    }

    private static String fullReason(SubtitleSidecar s, boolean conflict, boolean isServed, boolean noTimeline,
                                     String downloadNotUsed) {
        if (isServed) {
            // A full download has no check yet (5d-2), and plays anyway (decision 66).
            return s.isDownload() ? "Playing as English (full); not checked yet" : "Ready to play as English (full)";
        }
        if (s.getMediaFileId() == null) {
            return "Not used: it is not attached to a film";
        }
        if (s.getPresence() != Presence.PRESENT) {
            return "Not used: the file is missing";
        }
        if (s.getCueCount() == 0) {
            return "Not used: it has no lines";
        }
        if (noTimeline) {
            return "Not used: the lengths of the film's parts are not known yet";
        }
        if (downloadNotUsed != null) {
            return downloadNotUsed;
        }
        return conflict ? "Not used: two full subtitle files compete for the same place"
            : "Not used: another full subtitle file takes its place";
    }

    private static SidecarDto dto(SubtitleSidecar s, MediaFile file, boolean conflict, boolean isServed,
                                   CheckDto check, AlignmentDto alignment, String reason, boolean replaced,
                                   RateLine rate, DriftDto drift) {
        String source = s.getOffsetSource() == null ? null : s.getOffsetSource().name();
        if (file == null) {
            return new SidecarDto(s.getId(), s.getPath(), s.getPresence().name(), "unmatched", null, null, null, null,
                0, null, false, s.isOwnerAttached(), s.getCueCount(), s.getParseReport(), s.getOffsetMs(), false,
                false, s.getUpdatedAt().toEpochMilli(), false, null, source, null, s.getOrigin().name(),
                s.getRelease(), s.getOpenSubtitlesFileId(), "Not used: it is not attached to a film", false,
                s.getKind().name(), rate.timedFps(), rate.filmFps(), rate.retime(), rate.retimedBy(), rate.line(),
                rate.retimeAction(), drift);
        }
        Edition edition = file.getEdition();
        List<Long> partIds = partIds(edition);
        long start = slotStartMs(edition, file, s.isWholeEdition());
        boolean endsAfter = edition.getRuntimeMs() > 0 && s.getLastEndMs() > 0
            && start + s.getLastEndMs() + s.getOffsetMs() > edition.getRuntimeMs();
        return new SidecarDto(s.getId(), s.getPath(), s.getPresence().name(), conflict ? "conflict" : "matched",
            edition.getFilm().getId(), edition.getFilm().getTitle(), edition.getId(), edition.getName(),
            partIds.size(), s.isWholeEdition() ? null : file.getPartNumber(), s.isWholeEdition(),
            s.isOwnerAttached(), s.getCueCount(), s.getParseReport(), s.getOffsetMs(), s.isVerifiedFor(partIds),
            endsAfter, s.getUpdatedAt().toEpochMilli(), isServed, check, source, alignment, s.getOrigin().name(),
            s.getRelease(), s.getOpenSubtitlesFileId(), reason, replaced, s.getKind().name(), rate.timedFps(),
            rate.filmFps(), rate.retime(), rate.retimedBy(), rate.line(), rate.retimeAction(), drift);
    }

    private static List<Long> partIds(Edition edition) {
        return edition.originalParts().stream().map(MediaFile::getId).toList();
    }

    /** Where a file's cues start on the edition's timeline: 0 for a whole-edition file and for part 1. */
    private static long slotStartMs(Edition edition, MediaFile file, boolean whole) {
        int index = partIds(edition).indexOf(file.getId());
        if (whole || index <= 0) {
            return 0;
        }
        try {
            return EditionTimeline.of(edition).partStartMs(index);
        } catch (IllegalArgumentException e) {
            return 0;
        }
    }
}
