import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import BufferingIndicator from './BufferingIndicator.jsx';
import Meta from './Meta.jsx';
import { QUESTION, questionText } from '../player/environment.js';
import { AUTOHIDE_MS } from '../player/autohide.js';
import { STEP_DOWN_MS, rungName, stepDownText } from '../player/ladder.js';
import { Button } from './Button.jsx';

/** The quality line under the film's title: the only mark of how the film is arriving (handover decision 7). */
export function QualityLine({ parts, limited = false }) {
  return (
    <div className="player__quality" role="status">
      <span className="sr-only">
        {limited ? 'Connection is limited. ' : 'Connection is good. '}
      </span>
      <Meta as="span" parts={parts} />
    </div>
  );
}

/** Shown while the connection is down and the player keeps retrying; polite, never an error. */
export function ReconnectingNotice() {
  return <BufferingIndicator label="Reconnecting…" delay={0} />;
}

/**
 * "The picture dropped to 720p": shown for 8 s after an automatic step down, at the top. It never takes focus. The
 * 8 s do not run while the focus is on it or a pointer is at work on it (moved or pressed there, until it leaves or
 * has been still as long as the controls take to hide), and start again when both have gone, so it cannot vanish
 * under a finger. A pointer only resting where the message appears holds nothing. `onKeep` is null when the rung left is not on offer. If it goes while the focus is inside,
 * `onFocusLost` gives the player the keys back. The words are announced by the player's own live region.
 */
export function StepDownMessage({ from, to, onKeep, onExpire, onFocusLost }) {
  const ref = useRef(null);
  const textId = useId();
  // Counts the pointer's moves and presses here; 0 when none holds the message.
  const [stirred, setStirred] = useState(0);
  const at = useRef(null);
  const [focused, setFocused] = useState(false);
  const held = stirred > 0 || focused;
  useEffect(() => {
    if (!stirred) return undefined;
    const id = setTimeout(() => setStirred(0), AUTOHIDE_MS);
    return () => clearTimeout(id);
  }, [stirred]);
  const stir = () => setStirred((n) => n + 1);
  // An enter, or a move to where the pointer already was, is the message arriving under it: not a move.
  const onPointerMove = ({ clientX, clientY }) => {
    const from = at.current;
    at.current = { x: clientX, y: clientY };
    if (from && (from.x !== clientX || from.y !== clientY)) stir();
  };
  const latest = useRef({ onExpire, onFocusLost });
  useEffect(() => {
    latest.current = { onExpire, onFocusLost };
  });
  useEffect(() => {
    if (held) return undefined;
    const id = setTimeout(() => latest.current.onExpire(), STEP_DOWN_MS);
    return () => clearTimeout(id);
  }, [held, from, to]);
  // A layout effect: its clean-up runs while the focused button is still in the page.
  useLayoutEffect(() => {
    const node = ref.current;
    return () => {
      if (node.contains(document.activeElement)) latest.current.onFocusLost();
    };
  }, []);
  return (
    <div
      className="stepdown"
      ref={ref}
      data-testid="step-down"
      onPointerEnter={({ clientX, clientY }) => {
        at.current = { x: clientX, y: clientY };
      }}
      onPointerMove={onPointerMove}
      onPointerDown={stir}
      onPointerLeave={() => {
        at.current = null;
        setStirred(0);
      }}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      <span id={textId} className="stepdown__text">
        {stepDownText(to)}
      </span>
      {onKeep ? (
        <Button className="stepdown__keep" aria-describedby={textId} onClick={onKeep}>
          Keep {rungName(from)}
        </Button>
      ) : null}
    </div>
  );
}

/** The one-off card per session on a slow connection (decision 11). */
export function SlowConnectionCard({ rung, onOk, onChoose }) {
  const ok = useRef(null);
  useEffect(() => {
    ok.current?.focus();
  }, []);
  return (
    <div className="slow-card" role="dialog" aria-modal="false" aria-labelledby="slow-card-title">
      <h2 id="slow-card-title" className="slow-card__title">
        You&rsquo;re on a slow connection
      </h2>
      <p className="slow-card__text">
        Playing at {rung} to avoid stalls. Auto will step up if things improve.
      </p>
      <div className="slow-card__actions">
        <Button variant="primary" ref={ok} onClick={onOk}>
          OK
        </Button>
        <Button onClick={onChoose}>Choose quality</Button>
      </div>
    </div>
  );
}

/**
 * "Where are you watching?" on a network CineFilm has not seen. It never takes focus (Space must still pause the film
 * and a focused button would take it as an answer), so the player announces it from its own live region.
 * `operator` is a display name or null. All three buttons are plain: none is the answer CineFilm wants.
 */
export function EnvironmentCard({ operator, onTrain, onAway, onNotNow }) {
  return (
    <div
      className="slow-card"
      role="group"
      aria-labelledby="environment-card-title"
      aria-describedby="environment-card-text"
    >
      <h2 id="environment-card-title" className="slow-card__title">
        {QUESTION}
      </h2>
      <p id="environment-card-text" className="slow-card__text">
        {questionText(operator)}
      </p>
      <div className="slow-card__actions">
        <Button onClick={onTrain}>On a train</Button>
        <Button onClick={onAway}>Hotel or away</Button>
        <Button onClick={onNotNow}>Not now</Button>
      </div>
    </div>
  );
}

/**
 * A film split across several files plays only as one adaptive stream, so when that stream cannot be made there is
 * nothing to fall back to. Says so plainly and offers to try again; never an error page.
 */
export function UnavailableCard({ onRetry }) {
  const retry = useRef(null);
  useEffect(() => {
    retry.current?.focus();
  }, []);
  return (
    <div className="slow-card" role="alert">
      <h2 className="slow-card__title">This film can&rsquo;t be played right now</h2>
      <p className="slow-card__text">The server could not prepare it. Try again in a moment.</p>
      <div className="slow-card__actions">
        <Button variant="primary" ref={retry} onClick={onRetry}>
          Try again
        </Button>
      </div>
    </div>
  );
}

/**
 * Admin ended this playback. A quiet status line and one plain button (never primary: it is not the film's primary
 * action); the button takes focus, as the other cards' do, so the keyboard lands on the way forward.
 */
export function StoppedCard({ onPlayAgain }) {
  const again = useRef(null);
  const messageId = useId();
  useEffect(() => {
    again.current?.focus();
  }, []);
  return (
    <div className="slow-card" role="status">
      {/* planner, stop */}
      <p className="slow-card__text" id={messageId}>
        Playback was stopped from Admin.
      </p>
      <div className="slow-card__actions">
        {/* planner, stop. The card is mounted already filled and takes focus to the button, so a live region would
            not be read: the button carries the message as its description instead. */}
        <Button ref={again} aria-describedby={messageId} onClick={onPlayAgain}>
          Play again
        </Button>
      </div>
    </div>
  );
}

export function Toast({ children }) {
  return (
    <div className="toast" role="status">
      {children}
    </div>
  );
}

/** "The end": Mark as watched (focused), Back to library, and a link to keep watching. */
export function EndOverlay({ title, year, director, onWatched, onLibrary, onKeepWatching }) {
  const primary = useRef(null);
  useEffect(() => {
    primary.current?.focus();
  }, []);
  return (
    <div className="end" role="dialog" aria-modal="false" aria-labelledby="end-title">
      <div className="end__eyebrow">The end</div>
      <h2 id="end-title" className="end__title">
        {title}
      </h2>
      <Meta className="end__meta" parts={[year, director]} />
      <div className="end__actions">
        <Button variant="primary" size="xl" ref={primary} onClick={onWatched}>
          Mark as watched
        </Button>
        <Button size="xl" onClick={onLibrary}>
          Back to library
        </Button>
      </div>
      <button type="button" className="end__link" onClick={onKeepWatching}>
        Keep watching the credits
      </button>
    </div>
  );
}
