import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixtures, installFetch, respond } from '../test/mockApi.jsx';
import PlaybackPartDelete from './PlaybackPartDelete.jsx';

afterEach(() => vi.unstubAllGlobals());

const ID = '3f6c1d2e-8a4b-4c7e-9b15-2d0e6f7a1c34';
const RECORD = `/api/admin/playback-health/${ID}`;

function renderDelete(props = {}) {
  const handlers = { onOpen: vi.fn(), onKeep: vi.fn(), onConfirm: vi.fn() };
  render(
    <PlaybackPartDelete
      playbackId={ID}
      film="Heat"
      started="10 Nov 19:43"
      open={false}
      busy={false}
      problem={null}
      {...handlers}
      {...props}
    />,
  );
  return handlers;
}

const recordRoute = (linkedToJourney) => (m, url) =>
  url === RECORD ? respond({ ...fixtures.adminPlaybackRecord, linkedToJourney }) : null;

describe('PlaybackPartDelete', () => {
  it('offers Delete… named for the film and the time, and reads nothing while closed', async () => {
    const fetchMock = installFetch();
    const { onOpen } = renderDelete();
    await userEvent.click(
      screen.getByRole('button', { name: 'Delete the playback of Heat, 10 Nov 19:43' }),
    );
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('says it cannot be undone and that the playback will be unlinked when the record says it is linked', async () => {
    installFetch(recordRoute(true));
    renderDelete({ open: true });
    const group = screen.getByRole('group', { name: 'Delete this playback?' });
    expect(group).toHaveTextContent(
      'Delete the playback of Heat from 10 Nov 19:43? This cannot be undone.',
    );
    expect(
      await screen.findByText(/linked to a journey: the playback will be unlinked/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/If it is linked/)).not.toBeInTheDocument();
  });

  it('adds nothing about a journey when the record says it is not linked', async () => {
    const fetchMock = installFetch(recordRoute(false));
    renderDelete({ open: true });
    await waitFor(() => expect(screen.queryByText(/If it is linked/)).not.toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('group', { name: 'Delete this playback?' })).not.toHaveTextContent(
      'journey',
    );
  });

  it('says "if" it is linked while the record is on its way, and when it cannot be read', async () => {
    installFetch((m, url) => (url === RECORD ? respond(null, 500) : null));
    renderDelete({ open: true });
    expect(
      screen.getByText(/If it is linked to a journey, it will be unlinked/),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByText(/If it is linked to a journey/)).toBeInTheDocument(),
    );
  });

  it('confirms and keeps through the handlers, and shows a refusal', async () => {
    installFetch(recordRoute(false));
    const { onConfirm, onKeep } = renderDelete({ open: true, problem: 'Still playing: stop it.' });
    expect(screen.getByRole('alert')).toHaveTextContent('Still playing: stop it.');
    await userEvent.click(screen.getByRole('button', { name: 'Delete playback' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'Keep' }));
    expect(onKeep).toHaveBeenCalledTimes(1);
  });

  it('shows Deleting… and ignores presses while busy', async () => {
    installFetch(recordRoute(false));
    const { onConfirm } = renderDelete({ open: true, busy: true, deleting: true });
    const button = screen.getByRole('button', { name: 'Deleting…' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(button);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('keeps the Delete playback label, disabled, when busy with something other than this delete', async () => {
    installFetch(recordRoute(false));
    const { onConfirm } = renderDelete({ open: true, busy: true });
    const button = screen.getByRole('button', { name: 'Delete playback' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(button);
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
