import { Link, NavLink, useLocation } from 'react-router-dom';
import { OWNER, VIEWER, useRole } from '../state/identity.js';
import { useSignOut } from '../state/useSignOut.js';
import { SettingsIcon } from './icons.jsx';
import LogoMark from './LogoMark.jsx';
import SearchBox from './SearchBox.jsx';

/** A viewer has no Admin, where the owner signs out, so theirs is here. */
function ViewerSignOut() {
  const { signingOut, error, signOut } = useSignOut();
  return (
    <>
      <button
        type="button"
        className="header__signout"
        aria-disabled={signingOut || undefined}
        onClick={signOut}
      >
        Sign out
      </button>
      {error ? (
        <p className="header__problem" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}

export default function Header() {
  const { pathname } = useLocation();
  const showSearch = !pathname.startsWith('/library');
  const role = useRole();

  return (
    <header className="header">
      <Link to="/" className="wordmark header__wordmark" aria-label="CineFilm — Home">
        <LogoMark size={30} />
        <span aria-hidden="true">CineFilm</span>
      </Link>
      <nav className="header__nav" aria-label="Primary">
        <NavLink to="/" end className="header__link">
          Home
        </NavLink>
        <NavLink to="/library" className="header__link">
          Library
        </NavLink>
      </nav>
      <div className="header__spacer" />
      {showSearch ? <SearchBox /> : null}
      {role === OWNER ? (
        <Link to="/admin" className="header__settings" aria-label="Admin">
          <SettingsIcon />
        </Link>
      ) : null}
      {role === VIEWER ? <ViewerSignOut /> : null}
    </header>
  );
}
