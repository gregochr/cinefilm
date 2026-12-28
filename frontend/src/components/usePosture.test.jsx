import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BOOK_QUERY, LAPTOP_QUERY } from '../state/posture.js';
import { BOOK, LAPTOP, installFold } from '../test/fakeFold.js';
import { usePosture } from './usePosture.js';

let fold;
afterEach(() => {
  fold?.restore();
  fold = undefined;
  vi.unstubAllGlobals();
});

describe('usePosture', () => {
  it('is flat where none of the APIs exist', () => {
    vi.stubGlobal('matchMedia', undefined);
    const { result, unmount } = renderHook(() => usePosture());
    expect(result.current).toBe('flat');
    expect(() => unmount()).not.toThrow();
  });

  it('reads lists and a device posture that take no listeners, without failing', () => {
    vi.stubGlobal('matchMedia', (query) => ({ matches: query === LAPTOP_QUERY }));
    const { result, unmount } = renderHook(() => usePosture());
    expect(result.current).toBe('laptop');
    expect(() => unmount()).not.toThrow();
  });

  it('follows a change told by the window resizing', () => {
    fold = installFold();
    const { result } = renderHook(() => usePosture());
    expect(result.current).toBe('flat');
    act(() => {
      fold.segments = BOOK;
      fold.resize();
    });
    expect(result.current).toBe('book');
  });

  it.each([
    [BOOK_QUERY, 'book'],
    [LAPTOP_QUERY, 'laptop'],
  ])('follows a change told by %s', (query, posture) => {
    fold = installFold();
    const { result } = renderHook(() => usePosture());
    act(() => {
      fold.matches[query] = true;
      fold.queries[query].tell();
    });
    expect(result.current).toBe(posture);
  });

  it('follows the device being opened flat and folded again', () => {
    fold = installFold({ segments: LAPTOP });
    const { result } = renderHook(() => usePosture());
    expect(result.current).toBe('laptop');
    act(() => {
      fold.posture.type = 'continuous';
      fold.posture.tell();
    });
    expect(result.current).toBe('flat');
    act(() => {
      fold.posture.type = 'folded';
      fold.posture.tell();
    });
    expect(result.current).toBe('laptop');
  });

  it('renders nothing again for a resize that does not fold', () => {
    fold = installFold({ segments: BOOK });
    let renders = 0;
    renderHook(() => {
      renders += 1;
      return usePosture();
    });
    const before = renders;
    act(() => {
      fold.segments = [{ ...BOOK[0], height: 600 }, BOOK[1]];
      fold.resize();
    });
    expect(renders).toBe(before);
  });

  it('stops listening to all four when it goes', () => {
    fold = installFold();
    const { unmount } = renderHook(() => usePosture());
    expect(fold.listening()).toBe(4);
    unmount();
    expect(fold.listening()).toBe(0);
  });
});
