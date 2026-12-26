import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixtures, installFetch, respond } from '../test/mockApi.jsx';
import FilmCollection from './FilmCollection.jsx';

afterEach(() => vi.unstubAllGlobals());

const COLLECTION = { id: 1, name: 'Alien Collection' };
const show = () =>
  render(
    <MemoryRouter>
      <FilmCollection collection={COLLECTION} />
    </MemoryRouter>,
  );
const serve = (answer) =>
  installFetch((method, url) => (url === '/api/collections/1' ? answer() : null));

describe('FilmCollection', () => {
  it('names the collection at once, holds places, then shows only the films in the library', async () => {
    let answer;
    serve(() => new Promise((resolve) => (answer = resolve)));
    show();
    const heading = screen.getByRole('link', { name: 'Alien collection' });
    expect(heading).toHaveAttribute('href', '/collections/1');
    expect(screen.getAllByTestId('skeleton')).toHaveLength(3);
    expect(screen.queryByRole('list')).not.toBeInTheDocument();

    await waitFor(() => expect(answer).toBeDefined());
    answer(respond(fixtures.collection));

    expect(await screen.findByRole('list', { name: 'In your library' })).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Alien, 1979, watched' })).toHaveAttribute(
      'href',
      '/films/7',
    );
    expect(screen.queryByText('Aliens')).not.toBeInTheDocument();
    expect(screen.queryByTestId('skeleton')).not.toBeInTheDocument();
  });

  it.each([
    ['fails', () => respond(null, 500)],
    ['has no film in the library', () => respond({ ...fixtures.collection, parts: [] })],
  ])('leaves the films out when the request %s', async (_what, answer) => {
    const fetchMock = serve(answer);
    show();
    await waitFor(() => expect(screen.queryByTestId('skeleton')).not.toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalled();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Alien collection' })).toBeInTheDocument();
  });

  it('asks again on a new revision only, the posters staying until the answer replaces them', async () => {
    const answers = [];
    const fetchMock = serve(() => new Promise((resolve) => answers.push(resolve)));
    const at = (revision) => (
      <MemoryRouter>
        <FilmCollection collection={COLLECTION} revision={revision} />
      </MemoryRouter>
    );
    const { rerender } = render(at(0));
    await waitFor(() => expect(answers).toHaveLength(1));
    answers[0](respond(fixtures.collection));
    await screen.findByRole('link', { name: 'Alien, 1979, watched' });

    rerender(at(0));
    rerender(at(1));
    await waitFor(() => expect(answers).toHaveLength(2));
    expect(screen.getByRole('link', { name: 'Alien, 1979, watched' })).toBeInTheDocument();
    expect(screen.queryByTestId('skeleton')).not.toBeInTheDocument();

    const [alien, ...others] = fixtures.collection.parts;
    const unwatched = { ...alien, film: { ...alien.film, watched: false } };
    answers[1](respond({ ...fixtures.collection, parts: [unwatched, ...others] }));
    expect(await screen.findByRole('link', { name: 'Alien, 1979' })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not show one collection’s late answer under another', async () => {
    const answers = {};
    installFetch((method, url) =>
      url.startsWith('/api/collections/')
        ? new Promise((resolve) => (answers[url] = resolve))
        : null,
    );
    const at = (id, name) => (
      <MemoryRouter>
        <FilmCollection key={id} collection={{ id, name }} />
      </MemoryRouter>
    );
    const { rerender } = render(at(1, 'Alien Collection'));
    await waitFor(() => expect(answers['/api/collections/1']).toBeDefined());

    rerender(at(2, 'Dune Collection'));
    await waitFor(() => expect(answers['/api/collections/2']).toBeDefined());
    answers['/api/collections/1'](respond(fixtures.collection));
    answers['/api/collections/2'](respond({ ...fixtures.collection, id: 2, parts: [] }));

    await waitFor(() => expect(screen.queryByTestId('skeleton')).not.toBeInTheDocument());
    expect(screen.getByRole('link', { name: 'Dune collection' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^Alien/ })).not.toBeInTheDocument();
  });
});
