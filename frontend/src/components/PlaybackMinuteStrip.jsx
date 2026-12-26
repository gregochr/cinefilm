import {
  bucketColour,
  bucketTone,
  minuteStrip,
  STALL_COLOUR,
  STRIP,
} from '../state/playbackChart.js';
import { playbackChart as copy } from '../state/adminCopy.js';
import Meta from './Meta.jsx';

/**
 * The per-minute view of one record's `minutes`: stall dots on top at the minute they happened, the median speed as
 * a line, and under it a band of the rung played in each minute. A record without a readable row says so instead.
 */
export default function PlaybackMinuteStrip({ minutes, film, times = null }) {
  const strip = minuteStrip(minutes);
  if (!strip) return <p className="admin__text">{copy.noMinutes}</p>;
  return (
    <div className="pchart__strip">
      <svg
        viewBox={`0 0 ${STRIP.width} ${STRIP.height}`}
        width="100%"
        role="img"
        aria-label={copy.stripLabel(film, times)}
      >
        {strip.bands.map((band) => (
          <rect
            key={band.x}
            data-testid="strip-band"
            x={band.x}
            y={STRIP.bandY}
            width={band.width}
            height={STRIP.bandHeight}
            fill={bucketColour(band.bucket)}
            // Where a stroke is drawn (forced colours), only the top and bottom edges: a narrow band keeps its fill.
            strokeDasharray={`${band.width} ${STRIP.bandHeight}`}
            style={{ '--pchart-mix': bucketTone(band.bucket) }}
          />
        ))}
        {strip.line ? (
          <path
            data-testid="strip-line"
            d={strip.line}
            fill="none"
            stroke="rgba(255, 255, 255, 0.86)"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        ) : null}
        {strip.stalls.map((dot) => (
          <circle
            data-testid="strip-stall"
            key={dot.minute}
            cx={dot.x}
            cy={STRIP.dotY}
            r={dot.size / 2}
            fill={STALL_COLOUR}
          />
        ))}
      </svg>
      <div className="pchart__strip-axis admin__figures" aria-hidden="true">
        <span>{copy.stripStart}</span>
        <Meta as="span" parts={copy.stripAxis} />
        <span>{strip.durationLabel}</span>
      </div>
    </div>
  );
}
