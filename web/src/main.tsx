import '@fontsource-variable/atkinson-hyperlegible-next';
import '@fontsource-variable/atkinson-hyperlegible-mono';
import './styles.css';
import { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Link, NavLink, Outlet, RouterProvider, useLocation, useNavigate, useRouteError } from 'react-router';
import { type Me, useData } from './api.ts';
import Problems from './Problems.tsx';
import SignIn from './SignIn.tsx';
import { LoadError, MeContext, SignOut, Skeleton, useTitle } from './ui.tsx';

function Offline() {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update); };
  }, []);
  return online ? null : <p className="offline" role="status">You are offline. Your code is saved in this browser.</p>;
}

function Layout() {
  const { data, error, reload } = useData<Me>('/me');
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const me = useMemo(() => ({ user: data?.user ?? null, github: data?.github ?? false, reload }), [data, reload]);
  const user = me.user;
  useEffect(() => {
    // GitHub sends people back to the first page. Take them to where they were.
    const next = sessionStorage.getItem('next');
    if (user && next) { sessionStorage.removeItem('next'); navigate(next, { replace: true }); }
  }, [user, navigate]);
  if (error && !data) return <LoadError error={error} retry={reload} />;
  return (
    <MeContext value={me}>
      <a className="skip" href="#main">Skip to the content</a>
      <header className="top">
        <Link className="brand" to="/"><img src="/icon.svg" alt="" width="24" height="24" />CodeArena</Link>
        <nav aria-label="Main">
          <NavLink to="/" end>Problems</NavLink>
          <NavLink to="/contests">Contests</NavLink>
          {user?.role === 'organiser' ? <NavLink to="/people">People</NavLink> : null}
        </nav>
        <div className="who">
          {!data ? null : user ? (
            <>
              <Link to="/signin" className="name" title="Change your name">{user.name ?? 'Add your name'}</Link>
              <SignOut />
            </>
          ) : pathname === '/signin' ? null : <Link className="button" to={`/signin?next=${encodeURIComponent(pathname)}`}>Sign in</Link>}
        </div>
      </header>
      <Offline />
      <div id="main" tabIndex={-1}>{data ? <Outlet /> : <main className="page"><Skeleton /></main>}</div>
    </MeContext>
  );
}

function NotFound() {
  useTitle('Not found');
  return <main className="page narrow"><h1>Not found</h1><p>There is no page at this address.</p><p><Link to="/">See all problems</Link></p></main>;
}

function Crash() {
  // Usually a page file that a new release has replaced. Loading again fetches the new one.
  console.error(useRouteError());
  return <main className="page narrow"><h1>This page stopped working</h1><p>Your code is saved in this browser.</p><button className="primary" onClick={() => location.reload()}>Load it again</button></main>;
}

const page = (load: () => Promise<{ default: React.ComponentType }>) => async () => ({ Component: (await load()).default });
const router = createBrowserRouter([{
  Component: Layout, ErrorBoundary: Crash, HydrateFallback: () => <main className="page"><Skeleton /></main>,
  children: [
    { path: '/', Component: Problems },
    { path: '/signin', Component: SignIn },
    { path: '/problems/:slug', lazy: page(() => import('./Solve.tsx')) },
    { path: '/problems/:slug/edit', lazy: page(() => import('./EditProblem.tsx')) },
    { path: '/contests', lazy: page(() => import('./Contests.tsx')) },
    { path: '/contests/new', lazy: page(() => import('./EditContest.tsx')) },
    { path: '/contests/:id', lazy: page(() => import('./Contest.tsx')) },
    { path: '/contests/:id/edit', lazy: page(() => import('./EditContest.tsx')) },
    { path: '/contests/:id/board', lazy: page(() => import('./Board.tsx')) },
    { path: '/contests/:id/problems/:letter', lazy: page(() => import('./SolveContest.tsx')) },
    { path: '/people', lazy: page(() => import('./People.tsx')) },
    { path: '*', Component: NotFound },
  ],
}]);
createRoot(document.getElementById('root')!).render(<RouterProvider router={router} />);
