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
import Wordmark from './Wordmark.jsx';

/** The phone's search button: the field has no room beside the wordmark, so it opens the full-screen sheet. */
function PhoneSearch() {
  const location = useLocation();
  return (
    <Link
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
  const role = useRole();
  const back = useBack();
  // A viewer has no Admin, where the owner signs out, so theirs is here.
  const { signingOut, error, signOut } = useSignOut();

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
          {showSearch && phone ? <PhoneSearch /> : null}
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
