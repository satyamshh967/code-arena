import { type FormEvent, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { api } from './api.ts';
import { Problem, SignOut, useMe, useTitle } from './ui.tsx';

export default function SignIn() {
  const { user, github, reload } = useMe();
  useTitle(user ? 'Your name' : 'Sign in');
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const wanted = params.get('next') ?? '/';
  const next = /^\/(?![/\\])/.test(wanted) ? wanted : '/'; // never to another website
  const [email, setEmail] = useState('');
  const [login, setLogin] = useState('');
  const [error, setError] = useState(params.get('error') ? 'GitHub sign-in did not work. Your GitHub account needs a verified email address. You can also use a code by email.' : '');
  const [busy, setBusy] = useState(false);

  const run = (work: (form: FormData) => Promise<void>) => async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError('');
    try { await work(form); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  const message = error ? <Problem>{error}</Problem> : null;

  if (user) {
    return (
      <main className="page narrow">
        <h1>{user.name ? 'Change your name' : 'What should we call you?'}</h1>
        <p>Other people see this name. Your email address stays private to organisers.</p>
        <form onSubmit={run(async (form) => { await api('/me', 'PATCH', { name: form.get('name') }); reload(); navigate(next, { replace: true }); })}>
          <label htmlFor="name">Name</label>
          <input id="name" name="name" defaultValue={user.name ?? ''} autoComplete="name" maxLength={50} required autoFocus />
          {message}
          <button className="primary" disabled={busy}>Save</button>
        </form>
        <p className="phone"><SignOut /></p>
      </main>
    );
  }
  if (login) {
    return (
      <main className="page narrow">
        <h1>Check your email</h1>
        <p>We sent an 8-digit code to <strong>{email}</strong>. It can take a minute, and may land in spam.</p>
        <form onSubmit={run(async (form) => {
          await api('/auth/email/verify', 'POST', { id: login, code: form.get('code') });
          const me = await api<{ user: { name: string | null } }>('/me');
          reload();
          if (me.user.name) navigate(next, { replace: true });
        })}>
          <label htmlFor="code">Code</label>
          <input id="code" name="code" className="digits" inputMode="numeric" autoComplete="one-time-code" pattern="\s*\d{8}\s*" title="8 digits" required autoFocus />
          {message}
          <button className="primary" disabled={busy}>Sign in</button>
        </form>
        <p><button className="quiet" onClick={() => { setLogin(''); setError(''); }}>Use another address or get a new code</button></p>
      </main>
    );
  }
  return (
    <main className="page narrow">
      <h1>Sign in</h1>
      <p>New here? This also creates your account. There is no password to remember.</p>
      <form onSubmit={run(async () => setLogin((await api<{ id: string }>('/auth/email', 'POST', { email })).id))}>
        <label htmlFor="email">Email address</label>
        <input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
        {message}
        <button className="primary" disabled={busy}>{busy ? 'Sending…' : 'Email me a code'}</button>
      </form>
      {github ? <p><a className="button" href="/api/auth/github" onClick={() => sessionStorage.setItem('next', next)}>Continue with GitHub</a></p> : null}
    </main>
  );
}
