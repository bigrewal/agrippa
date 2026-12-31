import { useEffect } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import eutelsatLogo from '../../assets/eutelsat.svg';
import './login.css';

export function Login() {
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const signedOut = pathname === '/signed-out';
  const error = !signedOut && params.get('error') === 'sign-in';
  const next = params.get('next');
  const signIn = '/auth/sign-in' + (!signedOut && next ? '?' + new URLSearchParams({ next }) : '');

  useEffect(() => {
    const previousTitle = document.title;
    document.title = signedOut ? 'Signed out · Agrippa' : 'Sign in · Agrippa';
    return () => { document.title = previousTitle; };
  }, [signedOut]);

  return <div className="login-page">
    <header className="login-brand">
      <img src={eutelsatLogo} alt="Eutelsat" width="25" height="25" />
    </header>
    <main className="login-main" aria-labelledby="login-title">
      <div className="login-action">
        <h1 id="login-title">{signedOut ? 'You’re signed out' : 'Log in to Agrippa'}</h1>
        {error && <p className="login-error" role="alert">Sign-in couldn’t be completed. Please try again.</p>}
        <a className="login-continue" href={signIn}>
          <span className="login-provider-mark" aria-hidden="true" />
          Eutelsat single sign-on
        </a>
      </div>
    </main>
  </div>;
}
