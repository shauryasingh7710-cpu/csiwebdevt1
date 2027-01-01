import { useState, type FormEvent } from 'react';
import { api, errorMessage } from '../api';
import type { User } from '../types';
import { Eyebrow, Notice, useApp } from '../ui';

export default function AuthPage({ mode }: { mode: 'login' | 'register' }) {
  const { setUser, navigate } = useApp();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const next = () => {
    const params = new URLSearchParams(window.location.search);
    const target = params.get('next');
    if (target && target.startsWith('/') && !target.startsWith('//')) return target;
    return '/';
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res =
        mode === 'register'
          ? await api<{ user: User }>('/auth/register', { method: 'POST', body: { name, email, password } })
          : await api<{ user: User }>('/auth/login', { method: 'POST', body: { email, password } });
      setUser(res.user);
      navigate(res.user.role === 'organizer' ? '/organizer' : next());
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page narrow auth-page">
      <div className="auth-head">
        <Eyebrow>{mode === 'login' ? 'Welcome back' : 'New attendee'}</Eyebrow>
        <h1 className="display-lg">{mode === 'login' ? 'Sign in' : 'Create account'}</h1>
        <p className="lede">
          {mode === 'login'
            ? 'Sign in to reserve seats, pay and open your QR ticket.'
            : 'One account holds your bookings and your QR pass. Use a real email — it is printed on the ticket.'}
        </p>
      </div>

      <form className="card form" onSubmit={submit} noValidate>
        {mode === 'register' && (
          <div className="field">
            <label htmlFor="name">Full name</label>
            <input
              id="name"
              name="name"
              autoComplete="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Ananya Rao"
              required
              minLength={2}
              maxLength={60}
            />
          </div>
        )}
        <div className="field">
          <label htmlFor="email">Email</label>
          <input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@college.edu"
            required
          />
        </div>
        <div className="field">
          <label htmlFor="password">Password</label>
          <input
            id="password"
            name="password"
            type="password"
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={mode === 'register' ? 'At least 8 characters, letter + number' : 'Your password'}
            required
            minLength={mode === 'register' ? 8 : 1}
          />
          {mode === 'register' && <p className="hint">Minimum 8 characters, with at least one letter and one number.</p>}
        </div>

        {error && <Notice kind="error">{error}</Notice>}

        <button className="btn btn-red btn-block" type="submit" disabled={busy}>
          {busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account & continue'}
        </button>

        <p className="form-switch">
          {mode === 'login' ? (
            <>
              First time here?{' '}
              <a
                href="/register"
                onClick={(e) => {
                  e.preventDefault();
                  navigate('/register');
                }}
              >
                Create an account
              </a>
            </>
          ) : (
            <>
              Already registered?{' '}
              <a
                href="/login"
                onClick={(e) => {
                  e.preventDefault();
                  navigate('/login');
                }}
              >
                Sign in
              </a>
            </>
          )}
        </p>
        <p className="hint center">Organizers sign in here with the desk account given in the README.</p>
      </form>
    </div>
  );
}
