import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installFetch, respond } from '../test/mockApi.jsx';
import { RANGE_ERROR, useSettings } from './useSettings.js';

afterEach(() => vi.unstubAllGlobals());

const PATH = '/api/admin/settings';

/**
 * Serves the settings (`server.settings`, changeable by the test) and holds every PUT until the test settles it
 * (`gates[n].resolve(response)`), so a test decides the order saves land in.
 */
function serve() {
  const server = {
    settings: { continueWatchingMinMinutes: 5, inProgressCount: 12 },
    gates: [],
    gets: 0,
  };
  installFetch((method, url, init) => {
    if (url !== PATH) return null;
    if (method === 'PUT') {
      return new Promise((resolve) => {
        server.gates.push({ body: JSON.parse(init.body), resolve });
      });
    }
    server.gets += 1;
    return respond(server.settings);
  });
  return server;
}

const saved = (minutes, count) =>
  respond({ continueWatchingMinMinutes: minutes, inProgressCount: count });
const minutesShown = (hook) => hook.result.current.settings.continueWatchingMinMinutes;

async function open() {
  const server = serve();
  const hook = renderHook(() => useSettings());
  await waitFor(() => expect(hook.result.current.settings).not.toBeNull());
  return { server, hook };
}

/** Types `text` into the field (as the page does on change) and commits it. */
async function typeAndCommit(hook, text) {
  act(() => hook.result.current.edit(text));
  await act(async () => {
    await hook.result.current.commit(hook.result.current.draft);
  });
}

/** Starts a save without waiting for it: its response is held until the test settles its gate. */
async function startSave(hook, text) {
  act(() => hook.result.current.edit(text));
  await act(async () => {
    void hook.result.current.commit(text);
  });
}

describe('useSettings hook', () => {
  it('shows what the server says on a later read, over the answer of an earlier save', async () => {
    const { server, hook } = await open();
    await startSave(hook, '10');
    await act(async () => server.gates[0].resolve(saved(10, 7)));
    await waitFor(() => expect(hook.result.current.status).toBe('Saved'));
    expect(hook.result.current.settings).toEqual({
      continueWatchingMinMinutes: 10,
      inProgressCount: 7,
    });

    // Another tab saved 8 meanwhile; reading again shows it.
    server.settings = { continueWatchingMinMinutes: 8, inProgressCount: 3 };
    act(() => hook.result.current.reload());
    await waitFor(() => expect(hook.result.current.settings.inProgressCount).toBe(3));
    expect(minutesShown(hook)).toBe(8);
  });

  it('a read that lands while a save is on its way does not change what counts as saved', async () => {
    const { server, hook } = await open();
    await startSave(hook, '20');
    const before = hook.result.current.settings;
    act(() => hook.result.current.reload());
    await waitFor(() => expect(hook.result.current.settings).not.toBe(before));
    await act(async () => {});

    // 20 is already on its way, so saving it again sends nothing.
    await typeAndCommit(hook, '20');
    expect(server.gates).toHaveLength(1);
  });

  it('ignores the answer of a save that is no longer the newest', async () => {
    const { server, hook } = await open();
    await startSave(hook, '10');
    await startSave(hook, '15');
    await act(async () => server.gates[0].resolve(saved(10, 4)));
    await waitFor(() => expect(server.gates).toHaveLength(2));

    expect(hook.result.current.settings).toEqual({
      continueWatchingMinMinutes: 5,
      inProgressCount: 12,
    });
    expect(hook.result.current.status).toBeNull();
    await act(async () => server.gates[1].resolve(saved(15, 3)));
    await waitFor(() => expect(hook.result.current.status).toBe('Saved'));
    expect(hook.result.current.settings).toEqual({
      continueWatchingMinMinutes: 15,
      inProgressCount: 3,
    });
  });

  it('says nothing of a save that failed after a newer one was sent', async () => {
    const { server, hook } = await open();
    await startSave(hook, '10');
    await startSave(hook, '15');
    const gets = server.gets;
    await act(async () => server.gates[0].resolve(respond({}, 500)));
    await waitFor(() => expect(server.gates).toHaveLength(2));
    await act(async () => {});

    expect(hook.result.current.error).toBeNull();
    expect(server.gets).toBe(gets); // the settings are not read again for it
    await act(async () => server.gates[1].resolve(saved(15, 3)));
    await waitFor(() => expect(hook.result.current.status).toBe('Saved'));
    expect(hook.result.current.error).toBeNull();
  });

  it('a saved value replaces what was typed, even when the server answers with another number', async () => {
    const { server, hook } = await open();
    await startSave(hook, '10');
    await act(async () => server.gates[0].resolve(saved(12, 4)));
    await waitFor(() => expect(hook.result.current.status).toBe('Saved'));
    expect(hook.result.current.draft).toBeNull();
    expect(minutesShown(hook)).toBe(12);
  });

  it('a failed save drops what was typed and reads the settings again, in case an older save landed', async () => {
    const { server, hook } = await open();
    await startSave(hook, '10');
    server.settings = { continueWatchingMinMinutes: 9, inProgressCount: 6 };
    await act(async () => server.gates[0].resolve(respond({ error: 'No.' }, 400)));

    await waitFor(() => expect(minutesShown(hook)).toBe(9));
    expect(hook.result.current.draft).toBeNull();
    expect(hook.result.current.error).toBe('No.');
    expect(hook.result.current.status).toBeNull();
  });

  it('typing clears the Saved status and the range error', async () => {
    const { server, hook } = await open();
    await startSave(hook, '10');
    await act(async () => server.gates[0].resolve(saved(10, 7)));
    await waitFor(() => expect(hook.result.current.status).toBe('Saved'));
    act(() => hook.result.current.edit('1'));
    expect(hook.result.current.status).toBeNull();

    await typeAndCommit(hook, 'abc');
    expect(hook.result.current.error).toBe(RANGE_ERROR);
    act(() => hook.result.current.edit('1'));
    expect(hook.result.current.error).toBeNull();
  });

  it('a value out of range replaces the Saved status with the range error and sends nothing', async () => {
    const { server, hook } = await open();
    await startSave(hook, '10');
    await act(async () => server.gates[0].resolve(saved(10, 7)));
    await waitFor(() => expect(hook.result.current.status).toBe('Saved'));

    await act(async () => {
      await hook.result.current.commit('31');
    });
    expect(hook.result.current.error).toBe(RANGE_ERROR);
    expect(hook.result.current.status).toBeNull();
    expect(server.gates).toHaveLength(1);
  });

  it('committing the saved value again clears the range error and goes back to the saved value', async () => {
    const { server, hook } = await open();
    act(() => hook.result.current.edit('05'));
    await act(async () => {
      await hook.result.current.commit('abc');
    });
    expect(hook.result.current.error).toBe(RANGE_ERROR);

    await act(async () => {
      await hook.result.current.commit('05');
    });
    expect(hook.result.current.error).toBeNull();
    expect(hook.result.current.draft).toBeNull();
    expect(server.gates).toHaveLength(0);
  });

  it('a new save clears the Saved status of the one before while it is on its way', async () => {
    const { server, hook } = await open();
    await startSave(hook, '10');
    await act(async () => server.gates[0].resolve(saved(10, 7)));
    await waitFor(() => expect(hook.result.current.status).toBe('Saved'));

    await act(async () => {
      void hook.result.current.commit('15');
    });
    expect(hook.result.current.status).toBeNull();
    await act(async () => server.gates[1].resolve(saved(15, 3)));
  });
});
