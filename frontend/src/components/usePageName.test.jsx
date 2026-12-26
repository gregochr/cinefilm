import { renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { NavHistoryContext } from '../state/navContext.js';
import { usePageName } from './usePageName.js';

const under = (value) =>
  function Wrapper({ children }) {
    return (
      <MemoryRouter>
        <NavHistoryContext.Provider value={value}>{children}</NavHistoryContext.Provider>
      </MemoryRouter>
    );
  };

describe('usePageName', () => {
  it('names the entry on screen once the name has loaded', () => {
    const name = vi.fn();
    const view = renderHook(({ label }) => usePageName(label), {
      initialProps: { label: null },
      wrapper: under({ name }),
    });
    expect(name).not.toHaveBeenCalled();
    view.rerender({ label: 'Al Pacino' });
    expect(name.mock.calls).toEqual([['default', 'Al Pacino']]);
  });

  it('does nothing outside the history', () => {
    expect(() =>
      renderHook(() => usePageName('Al Pacino'), { wrapper: under(null) }),
    ).not.toThrow();
  });
});
