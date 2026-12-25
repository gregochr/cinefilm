import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../../components/Button.jsx';
import { useDialog } from '../../components/useDialog.js';
import { passwordCopy as copy } from '../../state/viewers.js';

/**
 * A password just made, shown once. It is held by the caller only, and only until `onClose`: nothing here puts it in
 * an address, storage, a log or the title. Only "Done" closes it: Escape says so, and a press outside does nothing.
 */
export default function NewPasswordDialog({ name, password, onClose }) {
  const [copied, setCopied] = useState(null);
  const [escaped, setEscaped] = useState(false);
  const { dialogRef } = useDialog({ onEscape: () => setEscaped(true) });
  const copyRef = useRef(null);
  const titleId = useId();
  const textId = useId();

  useEffect(() => {
    copyRef.current.focus();
  }, []);
  const copyIt = async () => {
    setCopied(null);
    try {
      await navigator.clipboard.writeText(password);
      setCopied(copy.copied);
    } catch {
      // no clipboard (an insecure address), or the browser refused
      setCopied(copy.copyFailed);
    }
  };

  return createPortal(
    <div className="ee">
      <div className="ee__backdrop" aria-hidden="true" />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={textId}
        className="ee__dialog people__dialog"
      >
        <header className="ee__header">
          <h2 id={titleId} className="ee__title people__name">
            {copy.title(name)}
          </h2>
        </header>
        <div className="ee__body">
          <div className="ee__stack">
            <p id={textId}>{copy.once}</p>
            <input
              className="people__password"
              type="text"
              readOnly
              autoComplete="off"
              spellCheck={false}
              aria-label={copy.label}
              value={password}
              onFocus={(event) => event.target.select()}
            />
            <p className="admin__set-hint">{copy.typing}</p>
            <div className="admin__actions">
              <Button ref={copyRef} onClick={copyIt}>
                {copy.copy}
              </Button>
              <span className="admin__notice" role="status">
                {copied}
              </span>
            </div>
          </div>
        </div>
        <footer className="ee__footer">
          <span className="ee__foot-note" role="status">
            {escaped ? copy.stay : null}
          </span>
          <Button variant="primary" onClick={onClose}>
            {copy.done}
          </Button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
