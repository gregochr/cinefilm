import { act, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { useNavHistory } from '../state/navContext.js';
import NavHistoryProvider from './NavHistoryProvider.jsx';

let nav;
let history;

function Probe() {
  nav = useNavigate();
  const value = useNavHistory();
  history = value;
  return (
    <p data-testid="history">
      {value.history.entries
        .map(
          (e, i) =>
            `${e.pathname}${e.label ? `(${e.label})` : ''}${i === value.history.index ? '*' : ''}`,
        )
        .join(' ')}
    </p>
  );
}

const app = (person) => (
  <StrictMode>
    <MemoryRouter initialEntries={['/']}>
      <NavHistoryProvider person={person}>
        <Probe />
      </NavHistoryProvider>
    </MemoryRouter>
  </StrictMode>
);
const shown = () => screen.getByTestId('history').textContent;

describe('NavHistoryProvider', () => {
  it('records each move once under strict mode', () => {
    render(app(0));
    expect(shown()).toBe('/*');
    act(() => nav('/films/1'));
    act(() => nav('/people/2'));
    expect(shown()).toBe('/ /films/1 /people/2*');
    act(() => nav('/people/2?search=1', { replace: true }));
    expect(shown()).toBe('/ /films/1 /people/2*');
    act(() => nav(-1));
    expect(shown()).toBe('/ /films/1* /people/2');
  });

  it('keeps the name a page gives its entry', () => {
    render(app(0));
    act(() => history.name(history.history.entries[0].key, 'Start'));
    expect(shown()).toBe('/(Start)*');
    act(() => history.name('unknown', 'Nothing'));
    expect(shown()).toBe('/(Start)*');
  });

  it('keeps only the entry on screen when another person signs in', () => {
    const view = render(app(0));
    act(() => nav('/films/1'));
    view.rerender(app(1));
    expect(shown()).toBe('/films/1*');
  });
});
