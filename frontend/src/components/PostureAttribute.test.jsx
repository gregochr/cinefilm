import { act, render } from '@testing-library/react';
import { StrictMode, useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BOOK, LAPTOP, installFold } from '../test/fakeFold.js';
import PostureAttribute from './PostureAttribute.jsx';
import { usePosture } from './usePosture.js';

let fold;
beforeEach(() => {
  fold = installFold();
});
afterEach(() => fold.restore());

const segments = () => document.documentElement.getAttribute('data-segments');

function change(next) {
  act(() => {
    fold.segments = next;
    fold.resize();
  });
}

describe('PostureAttribute', () => {
  it('writes the fold on the page and takes it away when flat', () => {
    render(<PostureAttribute />, { wrapper: StrictMode });
    expect(segments()).toBeNull();
    change(BOOK);
    expect(segments()).toBe('book');
    change(LAPTOP);
    expect(segments()).toBe('laptop');
    change(null);
    expect(segments()).toBeNull();
  });

  it('takes the attribute with it when it goes', () => {
    fold.segments = BOOK;
    const { unmount } = render(<PostureAttribute />);
    expect(segments()).toBe('book');
    unmount();
    expect(segments()).toBeNull();
  });

  it('has written it before a later component’s layout effect looks, at first and after a fold', () => {
    const seen = [];
    function Reader() {
      const posture = usePosture();
      useLayoutEffect(() => {
        seen.push([posture, segments()]);
      }, [posture]);
      return null;
    }
    fold.segments = BOOK;
    render(
      <>
        <PostureAttribute />
        <Reader />
      </>,
    );
    change(LAPTOP);
    change(null);
    expect(seen).toEqual([
      ['book', 'book'],
      ['laptop', 'laptop'],
      ['flat', null],
    ]);
  });
});
