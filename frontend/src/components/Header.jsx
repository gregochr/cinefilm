import { useLayoutEffect, useRef } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { OWNER, VIEWER, useRole } from '../state/identity.js';
import { HEADER_SHEET_STATE, sheetTo } from '../state/searchSheet.js';
import { useSignOut } from '../state/useSignOut.js';
import BackButton from './BackButton.jsx';
import { SearchIcon, SettingsIcon } from './icons.jsx';
import SearchBox from './SearchBox.jsx';
import { raiseKeyboard } from './searchKeyboard.js';
import { useBack } from './useBack.js';
import { usePhoneLayout } from './usePhoneLayout.js';
import { usePosture } from './usePosture.js';
import Wordmark from './Wordmark.jsx';

/**
 * The search button, on a phone and on a screen folded like a book: the field has no room beside the wordmark, or its
 * dropdown would lie across the fold, so it opens the search sheet.
 */
function SearchButton({ buttonRef }) {
  const location = useLocation();
  return (
    <Link
      ref={buttonRef}
      to={sheetTo(location)}
      state={HEADER_SHEET_STATE}
      className="header__button"
      aria-label="Search"
      data-search-opener="header"
      onClick={raiseKeyboard}
    >
      <SearchIcon size={20} />
    </Link>
  );
}

export default function Header() {
  const { pathname } = useLocation();
  const showSearch = !pathname.startsWith('/library');
  const phone = usePhoneLayout();
  const book = usePosture() === 'book';
  const searchButton = useRef(null);
  const role = useRole();
  const back = useBack();
  // A viewer has no Admin, where the owner signs out, so theirs is here.
  const { signingOut, error, signOut } = useSignOut();

  // Folding hides the header's field (bookSheets.css): the button that stands in for it takes the focus it had. A
  // layout effect, so that it runs before the browser takes the focus off a hidden field.
  useLayoutEffect(() => {
    // Anything in the box, its dropdown's "See all" too.
    if (book && document.activeElement?.closest('.header__search')) {
      searchButton.current?.focus();
    }
  }, [book]);

  return (
    <header className="header">
      <div className="header__bar">
        {back ? <BackButton label={back.label} onPress={back.goBack} /> : null}
        {/* On a phone there is room for one of them: the back button takes the wordmark's place. */}
        {back && phone ? null : (
          <Link to="/" className="wordmark header__wordmark" aria-label="CineFilm — Home">
            <Wordmark />
          </Link>
        )}
        <nav className="header__nav" aria-label="Primary">
          <NavLink to="/" end className="header__link">
            Home
          </NavLink>
          <NavLink to="/library" className="header__link">
            Library
          </NavLink>
        </nav>
        {showSearch ? <SearchBox /> : null}
        <div className="header__actions">
          {showSearch && (phone || book) ? <SearchButton buttonRef={searchButton} /> : null}
          {role === OWNER ? (
            <NavLink to="/admin" className="header__button" aria-label="Admin">
              <SettingsIcon size={20} />
            </NavLink>
          ) : null}
          {role === VIEWER ? (
            <button
              type="button"
              className="header__button header__button--text"
              aria-disabled={signingOut || undefined}
              onClick={signOut}
            >
              Sign out
            </button>
          ) : null}
        </div>
      </div>
      {role === VIEWER && error ? (
        <p className="header__problem" role="alert">
          {error}
        </p>
      ) : null}
    </header>
  );
}
