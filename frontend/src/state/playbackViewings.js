// The Admin "Playback log" shows one row per viewing: the playbacks (parts) the server says belong together
// (`viewingId`, the playbackId of the viewing's first part). No JSX, no DOM: other clients reuse it.

const time = (row) => Date.parse(row.startedAt) || 0;

/**
 * Groups the listed playbacks by `viewingId` (a row without one is its own viewing), in the order the list has them:
 * a viewing sits where its first listed row sits, which is its newest part in a list that is newest first. Each
 * viewing is `{ id, parts, newest }`: `parts` oldest first (a tie keeps the later-listed one first), `newest` the last of
 * them, whose time, state and film the row shows. Pure: the rows are not changed.
 */
export function groupViewings(rows) {
  const byId = new Map();
  for (const row of rows) {
    const id = row.viewingId ?? row.playbackId;
    const members = byId.get(id);
    if (members) members.push(row);
    else byId.set(id, [row]);
  }
  return [...byId].map(([id, members]) => {
    const parts = members.toReversed().sort((a, b) => time(a) - time(b));
    return { id, parts, newest: parts.at(-1) };
  });
}

/**
 * What a failed delete means for the page: `signin` (a 401: the app asks for the password, nothing to say), `gone`
 * (a 404: it is already deleted, so it is removed from the list), `stillPlaying` (a 409) or `failed`.
 */
export function deleteFailure(error) {
  if (error?.status === 401) return { kind: 'signin' };
  if (error?.status === 404) return { kind: 'gone' };
  if (error?.status === 409) return { kind: 'stillPlaying' };
  return { kind: 'failed' };
}
