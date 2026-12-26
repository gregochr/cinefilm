import { act, renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NavHistoryContext } from '../state/navContext.js';
import { OWNER, RoleContext, VIEWER } from '../state/identity.js';
import { useBack } from './useBack.js';

const router = vi.hoisted(() => ({ navigate: null }));
vi.mock('react-router-dom', async (actual) => ({
  ...(await actual()),
  useNavigate: () => router.navigate,
}));

afterEach(() => {
  router.navigate = null;
});

const historyOf = (...paths) => ({
  entries: paths.map((pathname, i) => ({ key: `k${i}`, pathname, search: '' })),
  index: paths.length - 1,
});

function back(history, role = OWNER) {
  router.navigate = vi.fn();
  return renderHook(() => useBack(), {
    wrapper: ({ children }) => (
      <MemoryRouter>
        <RoleContext.Provider value={role}>
          <NavHistoryContext.Provider value={history ? { history } : null}>
            {children}
          </NavHistoryContext.Provider>
        </RoleContext.Provider>
      </MemoryRouter>
    ),
  });
}

describe('useBack', () => {
  it('goes back as far as the screen it names, once however often it is pressed', () => {
    const { result } = back(historyOf('/', '/films/1/play', '/films/2'));
    expect(result.current.label).toBe('Home');
    act(() => result.current.goBack());
    act(() => result.current.goBack());
    expect(router.navigate.mock.calls).toEqual([[-2]]);
  });

  it('opens the fallback in place of the entry', () => {
    const { result } = back(historyOf('/films/2'));
    act(() => result.current.goBack());
    expect(router.navigate.mock.calls).toEqual([['/library', { replace: true }]]);
  });

  it('has nothing on a main screen, or with no history', () => {
    expect(back(historyOf('/')).result.current).toBeNull();
    expect(back(null).result.current).toBeNull();
  });

  it('keeps Admin’s for the owner', () => {
    const history = historyOf('/admin/library/credits');
    expect(back(history).result.current.label).toBe('Library');
    expect(back(history, VIEWER).result.current).toBeNull();
    expect(back(history, null).result.current).toBeNull();
  });
});

// The real router, so that moving on lets the button be pressed again.
describe('useBack across screens', () => {
  it('can be pressed again once the screen has changed', async () => {
    // The hook's own navigate is counted; the entry is moved with the router's real one.
    const actual = await vi.importActual('react-router-dom');
    router.navigate = vi.fn();
    const view = renderHook(() => ({ back: useBack(), go: actual.useNavigate() }), {
      wrapper: ({ children }) => (
        <MemoryRouter>
          <NavHistoryContext.Provider value={{ history: historyOf('/films/2') }}>
            {children}
          </NavHistoryContext.Provider>
        </MemoryRouter>
      ),
    });
    act(() => view.result.current.back.goBack());
    act(() => view.result.current.back.goBack());
    expect(router.navigate).toHaveBeenCalledTimes(1);
    act(() => view.result.current.go('/films/3'));
    act(() => view.result.current.back.goBack());
    expect(router.navigate).toHaveBeenCalledTimes(2);
  });
});
