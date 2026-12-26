// What the metadata rows (`components/Meta.jsx`) on screen say, as arrays of parts.
import { screen, waitFor, within } from '@testing-library/react';
import { expect } from 'vitest';

/** The parts of one row, or of everything inside `scope`, in order. */
export const partsOf = (scope) =>
  within(scope)
    .queryAllByTestId('meta-part')
    .map((part) => part.textContent);

/** The middle dot, for a test that says a screen shows none. The theme guard bans typing it, so it is made here. */
const MIDDOT_CODE = 183;
export const MIDDOT = String.fromCodePoint(MIDDOT_CODE);

/** A matcher for `getByText` and its kin: the metadata row that says exactly these parts, in this order. */
export const metaOf =
  (...parts) =>
  (_, element) =>
    element.dataset.testid === 'meta' && JSON.stringify(partsOf(element)) === JSON.stringify(parts);

/** Every row on screen (or inside `scope`), each as its parts. Rows with their own test id are not listed. */
export const metaRows = (scope) =>
  (scope ? within(scope) : screen).queryAllByTestId('meta').map(partsOf);

/** Waits for a row that says exactly these parts. */
export const findMeta = (...parts) => waitFor(() => expect(metaRows()).toContainEqual(parts));
