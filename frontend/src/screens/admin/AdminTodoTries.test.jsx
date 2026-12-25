import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixtures, installFetch, renderApp, respond } from '../../test/mockApi.jsx';

afterEach(() => vi.unstubAllGlobals());

const none = { pickFilm: 0, severalFiles: 0, fullMissing: 0, forcedQuestion: 0 };

/** To do with every list empty, and the summary's `todo` as given. */
function serve(todo) {
  installFetch((method, url) => {
    if (url.startsWith('/api/admin/summary')) {
      return respond({ ...fixtures.adminSummary, todo, subtitlesUnresolved: 0 });
    }
    if (url === '/api/admin/attention') return respond({ items: [] });
    if (url.includes('full-need') || url.includes('forced-subtitles/films')) {
      return respond({ films: [], counts: { unresolved: 0 } });
    }
    return null;
  });
  renderApp('/admin');
}
const rail = () => screen.getByRole('navigation', { name: 'Admin sections' });

describe('To do and refused sign-in tries', () => {
  it('lists them, counts them as one thing and does not say there is nothing to do', async () => {
    serve({ ...none, signInTries: 12 });
    expect(
      await screen.findByRole('heading', { name: 'Refused sign-in tries' }),
    ).toBeInTheDocument();
    expect(screen.getByText('1 thing needs you')).toBeInTheDocument();
    expect(within(rail()).getByRole('link', { name: 'To do, 1 thing' })).toBeInTheDocument();
    expect(screen.queryByText('Nothing to do.')).not.toBeInTheDocument();
  });

  it.each([{ ...none, signInTries: 0 }, none])('is as before for %o', async (todo) => {
    serve(todo);
    expect(await screen.findByText('Nothing to do.')).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Refused sign-in tries' }),
    ).not.toBeInTheDocument();
    expect(within(rail()).getByRole('link', { name: 'To do' })).toBeInTheDocument();
  });
});
