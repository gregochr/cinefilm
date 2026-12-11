import RowConfirm from '../screens/admin/RowConfirm.jsx';
import { playbackLog } from '../state/adminCopy.js';
import { usePlaybackRecord } from '../state/usePlaybackRecord.js';

const copy = playbackLog.del;

/**
 * One part's "Delete…" and its inline confirmation (`RowConfirm`). The confirmation names the film and the part's start
 * time. While it is open the part's whole record is read for `linkedToJourney`: true says the playback will be unlinked from
 * its journey, false says nothing more, and while the answer is out (or failed) the sentence says "if" it is linked, which
 * is true either way. The panel owns which group is open (`open`), the request (`busy`) and a refusal (`problem`).
 */
export default function PlaybackPartDelete({
  playbackId,
  film,
  started,
  open,
  busy,
  deleting,
  problem,
  onOpen,
  onKeep,
  onConfirm,
}) {
  const { record } = usePlaybackRecord(open ? playbackId : null);
  let sentence = copy.sentence(film, started);
  if (record?.linkedToJourney === true) sentence = `${sentence} ${copy.linked}`;
  else if (record === null) sentence = `${sentence} ${copy.maybeLinked}`;
  return (
    <RowConfirm
      opener={{
        id: `plog-delete-${playbackId}`,
        className: 'admin__actions plog__delete',
        label: copy.open,
        name: copy.spoken(film, started),
      }}
      confirmClassName="plog__confirm"
      words={{
        group: copy.group,
        sentence,
        confirm: copy.confirm,
        busy: deleting ? copy.deleting : copy.confirm,
        keep: copy.keep,
      }}
      open={open}
      busy={busy}
      problem={problem}
      onOpen={onOpen}
      onKeep={onKeep}
      onConfirm={onConfirm}
    />
  );
}
