import { Fragment } from 'react';

const isEmpty = (part) => part === null || part === undefined || part === false || part === '';

/**
 * Metadata as separate items in a row (year, director, running time), never joined by a mark. A part that is missing
 * or empty is left out with no gap. The space between items keeps the row reading as words to a screen reader, a
 * copy and a test. `as` picks the element where a div is not allowed (inside a span, a legend or a paragraph);
 * anything else is passed to it.
 */
export default function Meta({ parts, as: Tag = 'div', className, ...rest }) {
  return (
    <Tag data-testid="meta" {...rest} className={className ? `mrow ${className}` : 'mrow'}>
      {parts
        .filter((part) => !isEmpty(part))
        .map((part, at) => (
          <Fragment key={at}>
            {at > 0 ? ' ' : null}
            <span data-testid="meta-part">{part}</span>
          </Fragment>
        ))}
    </Tag>
  );
}
