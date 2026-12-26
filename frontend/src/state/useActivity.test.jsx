import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { respond } from '../test/mockApi.jsx';
import { useActivity } from './useActivity.js';

afterEach(() => vi.unstubAllGlobals());

describe('useActivity', () => {
  it.each([
    ['answer', () => respond({ films: [{ title: 'Old' }], total: 1 })],
    ['failure', () => respond(null, 500)],
  ])('does not hear the %s of a read for a viewer it has moved on from', async (_, late) => {
    const held = [];
    // Ignores its signal, as an answer already on its way does.
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise((resolve) => held.push(resolve))),
    );
    const { result, rerender } = renderHook(({ id }) => useActivity(id, 0), {
      initialProps: { id: 2 },
    });
    rerender({ id: 3 });
    await act(async () => held[1](respond({ films: [], total: 0 })));
    await waitFor(() => expect(result.current.films).toEqual([]));
    await act(async () => held[0](late()));

    expect(result.current.films).toEqual([]);
    expect(result.current.error).toBeNull();
  });
});
