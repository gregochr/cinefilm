import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useViewerDesk } from './viewerDesk.js';

describe('useViewerDesk', () => {
  it('refuses to be used outside the desk, where a password would have nowhere to go', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => renderHook(() => useViewerDesk())).toThrow('inside ViewerDesk');
    vi.restoreAllMocks();
  });
});
