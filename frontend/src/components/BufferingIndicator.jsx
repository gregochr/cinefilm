import { useEffect, useState } from 'react';

/**
 * The buffering mark: the frame's outline with a white arc going round it, and the words under it. It renders nothing
 * until it has been mounted for `delay` ms, so a short stall never flashes it; the caller unmounts it the moment
 * playback resumes, which also stops the arc.
 */
export default function BufferingIndicator({ label = 'Loading', delay = 400 }) {
  const [shown, setShown] = useState(delay <= 0);

  useEffect(() => {
    if (shown) return undefined;
    const timer = setTimeout(() => setShown(true), delay);
    return () => clearTimeout(timer);
  }, [shown, delay]);

  if (!shown) return null;
  return (
    <div className="buffering" role="status" aria-live="polite">
      <div className="buffering__mark" aria-hidden="true">
        <svg className="buffering__outline" width="72" height="56" viewBox="0 0 72 56">
          <rect
            x="4"
            y="4"
            width="64"
            height="48"
            rx="10"
            fill="none"
            stroke="currentColor"
            strokeWidth="6"
          />
        </svg>
        <span className="buffering__arc" />
      </div>
      <span className="buffering__text">{label}</span>
    </div>
  );
}
