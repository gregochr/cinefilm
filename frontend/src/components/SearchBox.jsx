import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useSearchIndex } from '../state/searchIndex.js';
import { isSheetOpen } from '../state/searchSheet.js';
import {
  announcement,
  hasQuery,
  interpretKey,
  useSearchCombobox,
} from '../state/useSearchCombobox.js';
import { SearchIcon } from './icons.jsx';
import SearchResults from './SearchResults.jsx';

const PANEL_WIDTH = 540;
const DEFAULT_EDGES = { left: 16, right: 16 };

const RIGHT = { align: 'right', width: null, offset: null };

/**
 * Where the panel sits relative to the box. It is right-aligned to it (the default) unless that would take it past the
 * page's left edge. Then it is left-aligned to the box, narrowed to the page, and moved left as far as it must to end
 * inside the right edge. `edges` are how far the page keeps from each side of the window, insets included.
 */
export function panelPlacement(boxRect, viewportWidth, edges = DEFAULT_EDGES) {
  const end = viewportWidth - edges.right;
  if (boxRect.right - PANEL_WIDTH >= edges.left && boxRect.right <= end) return RIGHT;
  const width = Math.min(PANEL_WIDTH, Math.max(0, end - edges.left));
  const x = Math.max(edges.left, Math.min(boxRect.left, end - width));
  return { align: 'left', width, offset: x - boxRect.left };
}

/** The header bar's side padding is the page's edges; the default stands in where there is no stylesheet. */
function pageEdges(box) {
  const bar = box.closest('.header__bar');
  const style = bar && window.getComputedStyle(bar);
  return {
    left: parseFloat(style?.paddingLeft) || DEFAULT_EDGES.left,
    right: parseFloat(style?.paddingRight) || DEFAULT_EDGES.right,
  };
}

/**
 * The header search: a combobox over the shared client-side index, with the results in a dropdown under it. Every
 * keystroke searches at once (no debounce, no request). Enter opens the active row (the first, until you move);
 * with nothing to open, or when the index failed to load, it searches the Library as the old box did.
 */
export default function SearchBox() {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const { index, status } = useSearchIndex();
  const uid = useId();
  const { state, result, rows, dispatch, setQuery } = useSearchCombobox(index, `${uid}-opt`);
  const inputRef = useRef(null);
  const panelRef = useRef(null);
  const boxRef = useRef(null);
  const [placement, setPlacement] = useState(RIGHT);
  const listboxId = `${uid}-listbox`;
  const open = state.open;
  const activeRow = open && status === 'ready' ? (rows[state.active] ?? null) : null;

  // Place the panel against the box before the first paint, and again when the window is resized while it is open.
  const showing = open && hasQuery(state.query);
  useLayoutEffect(() => {
    if (!showing) return undefined;
    const place = () => {
      const box = boxRef.current;
      const next = panelPlacement(box.getBoundingClientRect(), window.innerWidth, pageEdges(box));
      setPlacement((now) =>
        now.align === next.align && now.width === next.width && now.offset === next.offset
          ? now
          : next,
      );
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [showing]);

  // Keep the active row visible as the arrows move it.
  useEffect(() => {
    if (!activeRow) return;
    panelRef.current
      ?.querySelector(`[id="${activeRow.id}"]`)
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [activeRow]);

  // A navigation from anywhere else (the nav links stay clickable over the scrim) closes the dropdown.
  useEffect(() => {
    dispatch({ type: 'close' });
  }, [pathname, dispatch]);

  // The phone sheet has its own list: the header dropdown steps aside when it opens.
  const sheetOpen = isSheetOpen(search);
  useEffect(() => {
    if (sheetOpen) dispatch({ type: 'close' });
  }, [sheetOpen, dispatch]);

  const finish = useCallback(() => {
    dispatch({ type: 'clear' });
    inputRef.current?.blur();
  }, [dispatch]);

  const openRow = useCallback(
    (row) => {
      navigate(row.path);
      finish();
    },
    [navigate, finish],
  );
  const hover = useCallback((i) => dispatch({ type: 'hover', index: i }), [dispatch]);

  const searchLibrary = () => {
    const q = state.query.trim();
    navigate(q ? `/library?q=${encodeURIComponent(q)}` : '/library');
    finish();
  };

  const onKeyDown = (event) => {
    if (event.nativeEvent?.isComposing) return;
    const action = interpretKey(event.key, state);
    if (!action) return;
    event.preventDefault();
    if (action.kind === 'move') {
      dispatch({ type: 'move', delta: action.delta, rowCount: rows.length });
    } else if (action.kind === 'enter') {
      if (activeRow) openRow(activeRow);
      else searchLibrary();
    } else if (action.blur) {
      inputRef.current?.blur();
    } else {
      dispatch({ type: 'clear' });
    }
  };

  const message = announcement({ open, status, result });

  // Tabbing away closes the dropdown. A blur with nowhere to go (a tablet's keyboard put away, another window) leaves
  // it, and a press on plain page lands on the scrim, which closes it itself.
  const onBlur = (event) => {
    const next = event.relatedTarget;
    if (next && !event.currentTarget.contains(next)) dispatch({ type: 'close' });
  };

  // A press on the field's own icon or hint must not take the focus from the input: the field would fold under it.
  const keepFocus = (event) => {
    const input = inputRef.current;
    if (event.target !== input && document.activeElement === input) event.preventDefault();
  };

  return (
    // data-open keeps a folded field open under its results, with or without the focus.
    <div className="header__search" role="search" data-open={showing || undefined} onBlur={onBlur}>
      {/* A label, so a press anywhere on it (all of it is the icon when folded) reaches the field. */}
      {/* The press handler only keeps the focus where it is. */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <label className="searchbox" ref={boxRef} onMouseDown={keepFocus}>
        <SearchIcon size={16} data-testid="search-glass" />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          className="searchbox__input"
          placeholder="Title, actor or director"
          aria-label="Search the library"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listboxId}
          aria-activedescendant={activeRow ? activeRow.id : undefined}
          autoComplete="off"
          spellCheck={false}
          value={state.query}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => dispatch({ type: 'open' })}
          onKeyDown={onKeyDown}
          data-global-search
        />
        <kbd className="searchbox__hint" aria-hidden="true" data-testid="search-hint">
          {open ? 'Esc' : '/'}
        </kbd>
      </label>
      <p
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
        aria-label="Search status"
        data-testid="search-live"
      >
        {message}
      </p>
      {showing ? (
        <>
          <div
            className="search-scrim"
            role="presentation"
            data-testid="search-scrim"
            onMouseDown={() => dispatch({ type: 'close' })}
          />
          {/* Keep the focus in the input when the panel is pressed. */}
          <div
            className={`search-panel${placement.align === 'left' ? ' search-panel--left' : ''}`}
            style={
              placement.width === null
                ? undefined
                : { left: placement.offset, width: placement.width }
            }
            role="presentation"
            ref={panelRef}
            onMouseDown={(e) => e.preventDefault()}
          >
            <SearchResults
              status={status}
              result={result}
              rows={rows}
              activeIndex={state.active}
              listboxId={listboxId}
              onHover={hover}
              onOpen={openRow}
              onSeeAll={finish}
            />
          </div>
        </>
      ) : null}
    </div>
  );
}
