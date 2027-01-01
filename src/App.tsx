import { useCallback, useEffect, useState } from 'react';
import { AppContext, type AppContextValue } from './ui';
import { api } from './api';
import type { User } from './types';
import HomePage from './pages/Home';
import AuthPage from './pages/Auth';
import BookPage from './pages/Book';
import TicketsPage from './pages/Tickets';
import TicketPage from './pages/Ticket';
import OrganizerPage from './pages/Organizer';

export default function App() {
  const [path, setPath] = useState(() => window.location.pathname);
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);

  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    api<{ user: User | null }>('/auth/me')
      .then((res) => setUser(res.user))
      .catch(() => setUser(null))
      .finally(() => setAuthReady(true));
  }, []);

  const navigate = useCallback((to: string) => {
    if (to === window.location.pathname + window.location.search) return;
    window.history.pushState({}, '', to);
    setPath(window.location.pathname);
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, []);

  const logout = async () => {
    await api('/auth/logout', { method: 'POST' }).catch(() => {});
    setUser(null);
    navigate('/');
  };

  let page: React.ReactNode;
  if (path === '/') page = <HomePage />;
  else if (path === '/login') page = <AuthPage mode="login" />;
  else if (path === '/register') page = <AuthPage mode="register" />;
  else if (path === '/book') page = <BookPage />;
  else if (path === '/tickets') page = <TicketsPage />;
  else if (path.startsWith('/tickets/')) page = <TicketPage id={decodeURIComponent(path.slice('/tickets/'.length))} />;
  else if (path === '/organizer') page = <OrganizerPage />;
  else
    page = (
      <div className="page narrow">
        <h1 className="display-lg">Lost?</h1>
        <p className="lede">That page does not exist. Head back to the event.</p>
        <button className="btn btn-red" onClick={() => navigate('/')}>
          Back to the event
        </button>
      </div>
    );

  const ctx: AppContextValue = { user, authReady, setUser, navigate, path };

  return (
    <AppContext.Provider value={ctx}>
      <div className="site">
        <header className="site-header">
          <div className="header-inner">
            <a
              className="wordmark"
              href="/"
              onClick={(e) => {
                e.preventDefault();
                navigate('/');
              }}
            >
              <span className="ticket-mark" aria-hidden="true" />
              BookMySeat
            </a>
            <nav className="nav" aria-label="Main">
              <a
                href="/#about"
                className="nav-optional"
                onClick={(e) => {
                  e.preventDefault();
                  navigate('/');
                  window.setTimeout(() => document.getElementById('about')?.scrollIntoView({ behavior: 'smooth' }), 60);
                }}
              >
                The event
              </a>
              <a
                href="/tickets"
                onClick={(e) => {
                  e.preventDefault();
                  navigate(user ? '/tickets' : '/login?next=/tickets');
                }}
              >
                My tickets
              </a>
              {user?.role === 'organizer' && (
                <a
                  href="/organizer"
                  onClick={(e) => {
                    e.preventDefault();
                    navigate('/organizer');
                  }}
                >
                  Organizer desk
                </a>
              )}
            </nav>
            <div className="header-auth">
              {user ? (
                <>
                  <span className="user-chip" title={user.email}>
                    <span className="user-dot" aria-hidden="true" />
                    {user.name.split(' ')[0]}
                    {user.role === 'organizer' ? ' · desk' : ''}
                  </span>
                  <button className="btn btn-ghost btn-sm" onClick={logout}>
                    Sign out
                  </button>
                </>
              ) : (
                <>
                  <a
                    className="link-plain"
                    href="/login"
                    onClick={(e) => {
                      e.preventDefault();
                      navigate('/login');
                    }}
                  >
                    Sign in
                  </a>
                  <a
                    className="btn btn-red btn-sm"
                    href="/register"
                    onClick={(e) => {
                      e.preventDefault();
                      navigate('/register');
                    }}
                  >
                    Create account
                  </a>
                </>
              )}
            </div>
          </div>
        </header>

        <main>{page}</main>

        <footer className="site-footer">
          <div className="footer-inner">
            <div>
              <p className="footer-brand">BookMySeat</p>
              <p className="footer-note">
                Ticketing for Encore ’27 · CSI Chapter annual fest. 100 seats. ₹199 each. One QR, one entry.
              </p>
            </div>
            <div className="credit" aria-label="Developer credit">
              <span>Designed &amp; developed by</span>
              <strong>Shaurya</strong>
            </div>
          </div>
        </footer>
      </div>
    </AppContext.Provider>
  );
}
