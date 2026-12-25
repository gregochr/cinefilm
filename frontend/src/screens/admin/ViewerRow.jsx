import { peopleCopy as copy, viewerLine } from '../../state/viewers.js';
import RowConfirm from './RowConfirm.jsx';

/** The id of a row's button, for the page to put focus back on it. */
export const viewerButtonId = (kind, id) => `admin-viewer-${kind}-${id}`;

/**
 * One viewer. The page owns whether the new password's confirmation is open (`open`), the write in flight (`busy`, any
 * viewer's) and a failure of this viewer's.
 */
export default function ViewerRow({
  person,
  now,
  open,
  busy,
  failure,
  onOpen,
  onClose,
  onPassword,
}) {
  return (
    <li className="people__row">
      <h3 className="people__name">{person.name}</h3>
      <p className="admin__todo-line">{viewerLine(person, now)}</p>
      <div className="people__actions">
        <RowConfirm
          opener={{
            id: viewerButtonId('password', person.id),
            className: 'people__opener',
            label: copy.passwordOpen,
            name: `${copy.passwordOpen} ${person.name}`,
          }}
          confirmClassName="people__confirm"
          words={copy.passwordWords(person.name)}
          open={open === 'password'}
          busy={busy}
          problem={failure?.action === 'password' ? failure.message : null}
          onOpen={() => onOpen('password')}
          onKeep={onClose}
          onConfirm={onPassword}
        />
      </div>
    </li>
  );
}
