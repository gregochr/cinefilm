// What the player's one panel says, for tests that care what is chosen rather than how it was chosen.
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const panelButton = () => screen.getByRole('button', { name: 'Audio and subtitles' });

/** The accessible name of a list's checked row. Opens the panel to look and closes it again if it was closed. */
async function checkedRow(list) {
  const open = panelButton().getAttribute('aria-expanded') === 'true';
  if (!open) await userEvent.click(panelButton());
  const row = within(screen.getByRole('menu', { name: list })).getByRole('menuitemradio', {
    checked: true,
  });
  const name = row.getAttribute('aria-label');
  if (!open) await userEvent.click(panelButton());
  return name;
}

export const checkedSubtitle = () => checkedRow('Subtitles');
export const checkedQuality = () => checkedRow('Quality');
