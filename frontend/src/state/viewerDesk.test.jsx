import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useViewerDesk, ViewerDeskContext } from './viewerDesk.js';

describe('useViewerDesk', () => {
  it('gives the desk that holds the page’s writes', () => {
    const desk = { writes: {}, expectPassword: vi.fn() };
    const wrapper = ({ children }) => (
      <ViewerDeskContext.Provider value={desk}>{children}</ViewerDeskContext.Provider>
    );
    expect(renderHook(() => useViewerDesk(), { wrapper }).result.current).toBe(desk);
  });

  it('refuses to be used outside the desk, where a password would have nowhere to go', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => renderHook(() => useViewerDesk())).toThrow('inside ViewerDesk');
    vi.restoreAllMocks();
  });
});
