import { useMemo } from 'react';
import { Link, NavLink, useParams } from 'react-router';
import { api, type Language, type Problem as ProblemData, useData } from './api.ts';
import { Clock, letter, useContest, useNews } from './contestData.tsx';
import { Workspace } from './Solve.tsx';
import { Icon, LoadError, Skeleton, useMe, useTitle } from './ui.tsx';

export default function SolveContest() {
  const { id = '', letter: name = '' } = useParams();
  const me = useMe().user;
  const base = `/contests/${encodeURIComponent(id)}`;
  const contest = useContest(id);
  const position = name.toUpperCase().charCodeAt(0) - 64;
  const problem = useData<ProblemData & { drafts: Partial<Record<Language, string>> }>(`${base}/problems/${position}`);
  const { news, markSeen } = useNews(contest.data);
  const c = contest.data;
  const open = c?.phase === 'running' && c.registered;
  const { reload } = contest;
  const drafts = problem.data?.drafts;
  const slug = problem.data?.slug;
  const inContest = useMemo(() => drafts && {
    id, open, drafts, judged: reload,
    save: async (language: Language, source: string) => {
      await api(`${base}/drafts`, 'PUT', { problem: slug, language, source });
      drafts[language] = source; // so changing the language and back shows it
    },
  }, [id, open, drafts, reload, base, slug]);
  useTitle(problem.data ? `${letter(position)}. ${problem.data.title}` : undefined);
  const failed = problem.error && !problem.data ? problem : contest.error && !c ? contest : null;
  if (failed) return <LoadError error={failed.error!} retry={failed.reload} />;
  if (!problem.data || !c || !inContest) return <main className="page"><Skeleton lines={8} /></main>;
  return (
    <div className="contest">
      <nav className="strip" aria-label="Contest">
        <Link to={base} className="title">{c.title}</Link>
        <span className="letters">{c.problems?.map((p) => (
          <NavLink key={p.position} to={`${base}/problems/${letter(p.position)}`} title={p.title}>{letter(p.position)}
            {p.minute !== null ? <><Icon kind="good" /><span className="hidden"> solved</span></> : null}</NavLink>
        ))}</span>
        <Link to={`${base}/board`}>Leaderboard</Link>
        <Clock contest={c} reload={reload} />
      </nav>
      <div role="status">{news ? <p className="news"><span><strong>{news.question ? 'New answer' : 'Announcement'}:</strong> {news.answer}</span><button className="small" onClick={markSeen}>Got it</button></p> : null}</div>
      <Workspace key={`${id} ${position} ${me?.id}`} problem={problem.data} contest={inContest} />
    </div>
  );
}
