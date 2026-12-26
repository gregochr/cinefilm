import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installFetch, renderApp } from '../test/mockApi.jsx';

afterEach(() => vi.unstubAllGlobals());

const lastFilmsUrl = (fetchMock) =>
  fetchMock.mock.calls
    .map((c) => c[0])
    .filter((u) => u.startsWith('/api/films?'))
    .at(-1);

describe('Library sort by rating', () => {
  it('offers IMDb rating and Rotten Tomatoes after the existing sorts', async () => {
    installFetch();
    renderApp('/library');
    const sort = await screen.findByRole('combobox', { name: 'Sort' });
    expect(
      within(sort)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual([
      'Title',
      'Year',
      'Recently added',
      'Last watched',
      'IMDb rating',
      'Rotten Tomatoes',
    ]);
  });

  it('choosing IMDb rating refetches sorted by imdb and says so', async () => {
    const fetchMock = installFetch();
    renderApp('/library');
    const sort = await screen.findByRole('combobox', { name: 'Sort' });
    await userEvent.selectOptions(sort, 'IMDb rating');
    expect(screen.getByText('Sort: IMDb rating')).toBeInTheDocument();
    await waitFor(() => expect(lastFilmsUrl(fetchMock)).toBe('/api/films?sort=imdb'));
  });

  it('choosing Rotten Tomatoes refetches sorted by rt and says so', async () => {
    const fetchMock = installFetch();
    renderApp('/library?sort=imdb');
    const sort = await screen.findByRole('combobox', { name: 'Sort' });
    expect(sort).toHaveDisplayValue('IMDb rating');
    await userEvent.selectOptions(sort, 'Rotten Tomatoes');
    expect(screen.getByText('Sort: Rotten Tomatoes')).toBeInTheDocument();
    await waitFor(() => expect(lastFilmsUrl(fetchMock)).toBe('/api/films?sort=rt'));
  });
});
