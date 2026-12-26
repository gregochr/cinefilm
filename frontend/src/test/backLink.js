// The link back to a section from a page inside it, which may share its name with the rail's link.
import { screen, within } from '@testing-library/react';
import { expect } from 'vitest';

/** The page's own link called `name`, not the Admin rail's; fails unless there is exactly one. */
export const backLink = (name) => {
  const rail = within(screen.getByRole('navigation', { name: 'Admin sections' }));
  const inRail = rail.getAllByRole('link');
  const [back, ...others] = screen
    .getAllByRole('link', { name })
    .filter((link) => !inRail.includes(link));
  expect(others).toEqual([]);
  expect(back).toBeDefined();
  return back;
};
