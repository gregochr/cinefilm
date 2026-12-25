import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useSessionLifecycle } from './useSessionLifecycle.js';

const mount = () => {
  const session = { askAgain: vi.fn() };
  return { session, ...renderHook(() => useSessionLifecycle(session)) };
};

describe('useSessionLifecycle', () => {
  it('asks again when the browser goes online', () => {
    const { session } = mount();
    window.dispatchEvent(new Event('online'));
    expect(session.askAgain).toHaveBeenCalledTimes(1);
  });

  it('stops listening on unmount', () => {
    const { session, unmount } = mount();
    unmount();
    window.dispatchEvent(new Event('online'));
    expect(session.askAgain).not.toHaveBeenCalled();
  });
});
