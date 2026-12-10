package gregochr.cinefilm.subtitle;

import java.time.Instant;
import java.util.List;

/** The Admin API shapes for forced subtitle files. Actions take row ids, never paths. */
public final class SubtitleDtos {

    private SubtitleDtos() {
    }

    /**
     * One forced subtitle file in Admin.
     *
     * @param id the row id every action takes
     * @param path the file's path relative to the library folder (shown, never sent back)
     * @param presence {@code PRESENT} or {@code MISSING} (the last scan did not find the file)
     * @param state {@code matched}, {@code unmatched} or {@code conflict} (two files compete for the same place)
     * @param filmId the film it belongs to, or null when unmatched
     * @param filmTitle that film's title, or null
     * @param editionId the edition it belongs to, or null
     * @param editionName that edition's name, or null
     * @param parts how many files the edition is made of, or 0 when unmatched
     * @param part the part it is timed for (1-based), or null when it is timed for the whole edition or unmatched
     * @param whole true when it is timed for the whole edition
     * @param ownerAttached true when the owner attached it by hand
     * @param cueCount how many cues it has
     * @param parseReport how the file was read, in plain words
     * @param offsetMs the owner's timing nudge in milliseconds
     * @param verified true while the owner's check counts (see {@code verified_parts} in the migration)
     * @param endsAfterRuntime true when the last cue ends after the edition's runtime: wrong film or cut?
     * @param version when the row last changed (epoch milliseconds, a scan that replaced the cues included): a
     *     client that holds the cues asks for them again when it changes
     * @param served true when playback serves this file for its edition (the edition's forced subtitle is made from
     *     it): false for an unmatched, empty, missing or conflicting file, one that a whole-edition file beats, one
     *     that is not proven and loses to another subtitle (see {@code servedReason})
     * @param check the comparison with OpenSubtitles' file, or null when it has not been compared yet or what was
     *     compared changed since (for an owner's file it is the edition's comparison of its files; for a download it
     *     is the second opinion, asked for only when its timing could not be fitted)
     * @param offsetSource who set {@code offsetMs}: null when it was never set, {@code OWNER} or {@code AUTO} (the
     *     timing check set it, so the UI can say "Timing set automatically")
     * @param alignment the fit of this file's cue times to the film's own English subtitle track, or null when the
     *     file is not a candidate for its edition, has not been checked yet, or the file or the track changed since
     * @param origin {@code FILE} (a {@code .srt} beside the film) or {@code OPENSUBTITLES} (a download; its
     *     {@code path} is made up and it can be removed, not attached)
     * @param release the release name of a download, or null for a file
     * @param openSubtitlesFileId the OpenSubtitles file id of a download, or null for a file
     * @param servedReason one short sentence on why playback chose or skipped this subtitle for its edition, for
     *     example "Replaced by an OpenSubtitles download that agrees" (built from {@code ForcedChoice})
     * @param replacedByDownload true when playback serves a download in place of this owner file because the file
     *     failed its checks (decided by {@code ForcedChoice}); the owner can then answer "Looks right"
     * @param kind {@code FORCED} or {@code FULL} (a full English subtitle beside the film, offered in the Subtitles
     *     menu: it never plays as forced and has no checks, so {@code check}, {@code alignment} and
     *     {@code replacedByDownload} are empty for it)
     * @param timedFps the frame rate a download is stated to be timed for, or null (unknown, or not a download)
     * @param filmFps the frame rate of the film file the download was made for, or null (unknown, or not a download)
     * @param retime {@code AUTO}, {@code OFF} (the owner chose not to retime it) or {@code OFF_FITS} (it fits this copy
     *     as it is), or null while undecided and for an owner's file
     * @param retimedBy the factor its cue times were scaled by to put it on the film's timeline, or null when it is not
     *     retimed
     * @param rateLine one plain sentence on all of that, for the Admin to show as it is (for example "Timed for 23.976
     *     fps; this film is 25 fps, so it is sped up 4%"); null for an owner's file
     * @param retimeAction the control to offer for a download: {@code DONT} (it is retimed now, whatever the rates are
     *     now: turning it off restores it), {@code RETIME} (it is not, and pressing retimes it at once), or null for
     *     none (an owner's file, a file that fits as it is, a file not retimed with an unknown rate or a factor of 1,
     *     or no retime while the setting is {@code restore})
     * @param drift what the drift check says of a forced download, or null when it is not flagged (or not a forced
     *     download, or the flag no longer applies)
     */
    public record SidecarDto(Long id, String path, String presence, String state, Long filmId, String filmTitle,
                             Long editionId, String editionName, int parts, Integer part, boolean whole,
                             boolean ownerAttached, int cueCount, String parseReport, int offsetMs,
                             boolean verified, boolean endsAfterRuntime, long version, boolean served, CheckDto check,
                             String offsetSource, AlignmentDto alignment, String origin, String release,
                             Long openSubtitlesFileId, String servedReason,
                             boolean replacedByDownload, String kind, Double timedFps,
                             Double filmFps, String retime, Double retimedBy, String rateLine,
                             String retimeAction, DriftDto drift) {
    }

    /**
     * The drift check's line for one forced download (docs/engineering/subtitle-drift-check-plan.md, "The Admin").
     *
     * @param direction {@code SLOW} (the file plays behind the speech) or {@code FAST}
     * @param percent how far, as a whole percent
     * @param corrected true when the cues the file holds now are the flag's fix
     * @param reason when not corrected: {@code REPORT_ONLY}, {@code RETIME_OFF}, {@code FITS_AS_IS},
     *     {@code YOUR_TIMING}, {@code UNDONE} or {@code PENDING}; null when corrected
     */
    public record DriftDto(String direction, int percent, boolean corrected, String reason) {
    }

    /**
     * The body of "retime" or "don't retime" for one downloaded subtitle.
     *
     * @param retime true to retime it onto the film's timeline, false to leave it as it was timed
     */
    public record RetimeRequest(Boolean retime) {
    }

    /**
     * What comparing the subtitle an edition serves with OpenSubtitles' file for the film found
     * ({@code SubtitleComparison}).
     *
     * @param verdict {@code AGREES}, or {@code CHECK}: incomplete, for another cut or not forced-only
     * @param reasons plain sentences: why it is {@code CHECK}, and a timing hint such as "OpenSubtitles' file is 1.2 s
     *     later" (never applied automatically)
     * @param bestOffsetMs the milliseconds to add to this file to line up best with OpenSubtitles' (a hint)
     * @param matchedShare the share (0 to 1) of this file's lines that line up at that offset
     * @param servedCount how many lines the edition serves
     * @param referenceCount how many lines OpenSubtitles' file has
     * @param referenceRelease the release name of OpenSubtitles' file, or null
     * @param checkedAt when the comparison was made
     */
    public record CheckDto(String verdict, List<String> reasons, int bestOffsetMs, double matchedShare,
                           int servedCount, int referenceCount, String referenceRelease, Instant checkedAt) {
    }

    /**
     * What fitting a file's cue times to the full English subtitle track inside the film's own media file found
     * ({@code TimingFit}).
     *
     * @param verdict {@code ALIGNED}, {@code CHECK} (the lines do not line up), {@code TOO_FEW} (too few lines to
     *     tell) or {@code NO_REFERENCE} (the film has no full English track): the last two show as Unchecked
     * @param reasons plain sentences: why it is not {@code ALIGNED}
     * @param fittedOffsetMs the milliseconds to add to this file's cues to line up with the track (what was set when
     *     {@code applied}); 0 when nothing was compared
     * @param matchedShare the share (0 to 1) of this file's lines that line up at that offset
     * @param matchedCount how many lines that is
     * @param servedCount how many lines the file has
     * @param applied true while this file's offset is the one the check set from this result (derived now: the offset
     *     source is {@code AUTO} and the offset equals {@code fittedOffsetMs}, so an owner's nudge or reset clears it)
     * @param checkedAt when the fit was made
     * @param source {@code EMBEDDED} (the film's own English track) or {@code OPENSUBTITLES} (a stored full English
     *     file: shown, never proof, never applied)
     * @param referenceRelease the OpenSubtitles file's release name for {@code OPENSUBTITLES}, else null
     */
    public record AlignmentDto(String verdict, List<String> reasons, int fittedOffsetMs, double matchedShare,
                               int matchedCount, int servedCount, boolean applied, Instant checkedAt, String source,
                               String referenceRelease) {
    }

    /**
     * One cue of a file on the edition's timeline.
     *
     * @param startMs when it appears, in edition time, the file's offset applied
     * @param endMs when it disappears
     * @param text what it says (untrusted text: render it as text)
     */
    public record CueDto(long startMs, long endMs, String text) {
    }

    /**
     * A file's cues.
     *
     * @param offsetMs the offset already applied to the times
     * @param cues the cues in time order
     */
    public record CuesDto(int offsetMs, List<CueDto> cues) {
    }

    /**
     * The body of an attach: where a file belongs.
     *
     * @param editionId the edition
     * @param part the part it is timed for (1-based), or null for the whole edition
     */
    public record AttachRequest(Long editionId, Integer part) {
    }

    /**
     * The body of a nudge.
     *
     * @param offsetMs the new offset in milliseconds, within ten minutes either way (0 resets it)
     */
    public record OffsetRequest(Integer offsetMs) {
    }
}
