import { useEffect, useRef, useState } from 'react';
import { Button } from './Button.jsx';
import Wordmark from './Wordmark.jsx';

const TEXT = {
  nobody: 'Sign in to start watching.',
  'signed-out': 'You’ve signed out of CineFilm. Sign in to come back.',
  expired:
    'You’ve been signed out while you were away. Sign in again and you’ll be back where you were.',
};

/**
 * The sign-in card, shown over whatever the user was doing: the §5 "signed out while you were away" words, those
 * after signing out, or a plain "Sign in" when nobody was known on this page load (`reason` 'nobody').
 */
export default function SignInCard({ reason = 'expired', error, submitting, onSignIn }) {
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const field = useRef(null);
  useEffect(() => {
    field.current?.focus();
  }, []);

  const submit = (event) => {
    event.preventDefault();
    onSignIn(name, password).then((ok) => {
      if (ok) setPassword('');
    });
  };

  return (
    <div className="signin" role="dialog" aria-modal="true" aria-labelledby="signin-title">
      <form className="signin__card" onSubmit={submit}>
        <div className="wordmark">
          <Wordmark />
        </div>
        {reason === 'nobody' ? (
          <h2 id="signin-title" className="signin__title">
            Sign in
          </h2>
        ) : (
          <h2 id="signin-title" className="signin__title">
            Signed out
          </h2>
        )}
        <p className="signin__text">{TEXT[reason]}</p>
        <label className="field">
          <span className="field__label">Name</span>
          <input
            ref={field}
            type="text"
            className="signin__input"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="field">
          <span className="field__label">Password</span>
          <input
            type="password"
            className="signin__input"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {error ? (
          <p className="signin__error" role="alert">
            {error}
          </p>
        ) : null}
        <Button variant="primary" type="submit" disabled={submitting || !password}>
          Sign in
        </Button>
      </form>
    </div>
  );
}
