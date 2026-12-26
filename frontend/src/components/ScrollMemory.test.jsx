import { act, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useRestoredArrival } from '../state/scrollContext.js';
import ScrollMemory from './ScrollMemory.jsx';
import { useScrollMemory } from './useScrollMemory.js';

vi.mock('./useScrollMemory.js', () => ({ useScrollMemory: vi.fn() }));

let nav;
const seen = [];
const beforeLeave = vi.fn(() => seen.push(screen.getByTestId('page').textContent));

function Page() {
  nav = useNavigate();
  const restored = useRestoredArrival();
  useEffect(() => {
    seen.push(`restored ${restored()}`);
  }, [restored]);
  return null;
}

describe('ScrollMemory', () => {
  beforeEach(() => {
    seen.length = 0;
    beforeLeave.mockClear();
  });

  it('asks for the position to be saved while the old page is still drawn', () => {
    const restored = () => true;
    let entry = 'a';
    useScrollMemory.mockImplementation(() => ({ entry, beforeLeave, restored }));
    const view = (text) => (
      <MemoryRouter>
        <ScrollMemory person={3}>
          <p data-testid="page">{text}</p>
          <Page />
        </ScrollMemory>
      </MemoryRouter>
    );
    const rendered = render(view('old page'));
    rendered.rerender(view('same entry'));
    expect(beforeLeave).not.toHaveBeenCalled();
    entry = 'b';
    act(() => rendered.rerender(view('new page')));
    expect(beforeLeave).toHaveBeenCalledTimes(1);
    expect(seen).toEqual(['restored true', 'same entry']);
    expect(useScrollMemory).toHaveBeenLastCalledWith(3);
    expect(nav).toBeTypeOf('function');
  });
});
