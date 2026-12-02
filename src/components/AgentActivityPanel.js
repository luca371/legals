import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { listAgentRuns, listAiInteractions, listUsers } from '../supabase';
import './AgentActivityPanel.css';

const AGENT_LABELS = {
  draft: 'Draft',
  account_brief: 'Account brief',
  renewal_brief: 'Renewal brief',
  obligations: 'Find obligations',
  account_screening: 'Account screening',
  approval_route: 'Approval routing',
};

// Where each conversation came from.
const SOURCES = {
  'ask-ai': { label: 'Ask E', tone: 'ask' },
  'agent-draft': { label: 'Draft Studio', tone: 'draft' },
  'parse-task': { label: 'Quick add task', tone: 'task' },
  'review-agreement': { label: 'AI review', tone: 'review' },
  'analyze-clause': { label: 'Clause analysis', tone: 'review' },
  'suggest-clauses': { label: 'Clause suggestions', tone: 'template' },
  'ai-builder': { label: 'Template fields', tone: 'template' },
};

const PERIODS = [
  { days: 7, label: '7 days' },
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
];

const TOOL_LABELS = {
  list_accounts: 'Looked up accounts',
  list_agreements: 'Searched agreements',
  search_agreements_semantic: 'Searched by meaning',
  get_agreement_details: 'Read an agreement',
  get_account_details: 'Read an account',
  render_chart: 'Built a chart',
};

function subjectLink(type, id) {
  if (type === 'agreement' && id) return `/dashboard/agreements/${id}`;
  if (type === 'account' && id) return `/dashboard/accounts/${id}`;
  return null;
}

function duration(run) {
  if (!run.finishedAt) return '-';
  const s = Math.round((new Date(run.finishedAt) - new Date(run.createdAt)) / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

const initials = (nameOrEmail) =>
  (nameOrEmail || '?')
    .replace(/@.*/, '')
    .split(/[\s._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0].toUpperCase())
    .join('') || '?';

function relativeTime(iso) {
  const diff = (Date.now() - new Date(iso)) / 1000;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)} min ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} h ago`;
  if (diff < 7 * 86400) return `${Math.floor(diff / 86400)} d ago`;
  return new Date(iso).toLocaleDateString();
}

// "list_agreements({...})" lines from Ask E, made readable.
function describeToolLine(line) {
  const m = line.match(/^(\w+)\((.*)\)$/s);
  if (!m) return line;
  let detail = '';
  try {
    const input = JSON.parse(m[2]);
    detail = input.query || input.search || input.name || input.title || input.status || '';
  } catch {
    detail = '';
  }
  return `${TOOL_LABELS[m[1]] || m[1]}${detail ? `: "${detail}"` : ''}`;
}

// Turns the flat log (newest first) into conversations: a session's turns
// together, and for one-off calls each question with its answer.
function groupConversations(entries) {
  const asc = [...entries].reverse();
  const bySession = new Map();
  const loose = [];
  asc.forEach((e) => {
    if (e.sessionId) {
      const key = `${e.fn}|${e.actorEmail}|${e.sessionId}`;
      if (!bySession.has(key)) bySession.set(key, { key, fn: e.fn, actorEmail: e.actorEmail, turns: [] });
      bySession.get(key).turns.push(e);
    } else {
      const last = loose[loose.length - 1];
      if (e.role !== 'user' && last && last.fn === e.fn && last.actorEmail === e.actorEmail) last.turns.push(e);
      else loose.push({ key: e.id, fn: e.fn, actorEmail: e.actorEmail, turns: [e] });
    }
  });
  return [...bySession.values(), ...loose]
    .map((c) => {
      const first = c.turns.find((t) => t.role === 'user') || c.turns[0];
      const subject = c.turns.find((t) => t.subjectId);
      return {
        ...c,
        title: first.content,
        startedAt: c.turns[0].createdAt,
        lastAt: c.turns[c.turns.length - 1].createdAt,
        questions: c.turns.filter((t) => t.role === 'user').length,
        failed: c.turns.some((t) => t.role === 'error'),
        tokens: c.turns.reduce((sum, t) => sum + t.inputTokens + t.outputTokens, 0),
        subjectType: subject?.subjectType || null,
        subjectId: subject?.subjectId || null,
      };
    })
    .sort((a, b) => String(b.lastAt).localeCompare(String(a.lastAt)));
}

// Everything people did with the AI: what they asked and what it answered
// (conversations), and the agent runs. Entries are written by the server only
// and cannot be edited or deleted from the app.
function AgentActivityPanel() {
  const [view, setView] = useState('conversations');
  const [entries, setEntries] = useState([]);
  const [runs, setRuns] = useState([]);
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [days, setDays] = useState(30);
  const [person, setPerson] = useState('');
  const [source, setSource] = useState('');
  const [agent, setAgent] = useState('all');
  const [query, setQuery] = useState('');
  const [openKey, setOpenKey] = useState(null);

  useEffect(() => {
    listUsers().then(setUsers).catch(() => {});
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    Promise.all([listAiInteractions({ sinceDays: days }), listAgentRuns(500)])
      .then(([log, agentRuns]) => {
        if (cancelled) return;
        setEntries(log);
        const since = new Date(Date.now() - days * 86400000).toISOString();
        setRuns(agentRuns.filter((r) => r.createdAt >= since));
      })
      .catch((err) => {
        console.error('Failed to load AI activity:', err);
        if (!cancelled) setError('Could not load the AI activity.');
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [days]);

  const nameOf = (email) => {
    const u = users.find((x) => (x.email || '').toLowerCase() === (email || '').toLowerCase());
    return u ? `${u.firstName || ''} ${u.lastName || ''}`.trim() || email : email || 'Unknown';
  };

  const conversations = useMemo(() => groupConversations(entries), [entries]);
  const people = useMemo(
    () => [...new Set([...entries.map((e) => e.actorEmail), ...runs.map((r) => r.actorEmail)].filter(Boolean))].sort(),
    [entries, runs]
  );

  const q = query.trim().toLowerCase();
  const visibleConversations = conversations.filter(
    (c) =>
      (!person || c.actorEmail === person) &&
      (!source || c.fn === source) &&
      (!q || c.turns.some((t) => t.content.toLowerCase().includes(q)))
  );
  const visibleRuns = runs.filter((r) => (agent === 'all' || r.agent === agent) && (!person || r.actorEmail === person));

  const stats = {
    conversations: visibleConversations.length,
    questions: visibleConversations.reduce((s, c) => s + c.questions, 0),
    people: new Set(visibleConversations.map((c) => c.actorEmail)).size,
    tokens:
      visibleConversations.reduce((s, c) => s + c.tokens, 0) +
      visibleRuns.reduce((s, r) => s + r.inputTokens + r.outputTokens, 0),
  };

  const handleExport = () => {
    const rows = [['Date', 'Person', 'Source', 'Conversation', 'Role', 'Content']];
    [...entries]
      .filter((e) => (!person || e.actorEmail === person) && (!source || e.fn === source))
      .reverse()
      .forEach((e) =>
        rows.push([new Date(e.createdAt).toISOString(), e.actorEmail, SOURCES[e.fn]?.label || e.fn, e.sessionId || '', e.role, e.content])
      );
    const csv = rows.map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `ai-audit-trail-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const renderTurn = (t) => {
    if (t.role === 'tool') {
      return (
        <div key={t.id} className="agx__tool">
          {t.content.split('\n').map((line, i) => (
            <span key={i} className="agx__tool-line">{describeToolLine(line)}</span>
          ))}
        </div>
      );
    }
    if (t.role === 'error') {
      return <div key={t.id} className="agx__turn-error">{t.content}</div>;
    }
    const mine = t.role === 'user';
    return (
      <div key={t.id} className={`agx__turn ${mine ? 'agx__turn--user' : 'agx__turn--ai'}`}>
        <div className="agx__bubble">{t.content}</div>
        <span className="agx__turn-meta">
          {mine ? nameOf(t.actorEmail) : 'AI'} · {new Date(t.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          {!mine && t.inputTokens + t.outputTokens > 0 ? ` · ${(t.inputTokens + t.outputTokens).toLocaleString()} tokens` : ''}
        </span>
      </div>
    );
  };

  return (
    <div className="agx">
      <header className="agx__header">
        <div>
          <h2 className="agx__title">AI activity</h2>
          <p className="agx__subtitle">
            What people asked the AI and what it answered, plus every agent run. Recorded by the server; nobody can
            edit or delete an entry from the app.
          </p>
        </div>
        <div className="agx__periods" role="group" aria-label="Period">
          {PERIODS.map((p) => (
            <button key={p.days} type="button" className={`agx__period ${days === p.days ? 'agx__period--active' : ''}`} onClick={() => setDays(p.days)}>
              {p.label}
            </button>
          ))}
        </div>
      </header>

      <div className="agx__stats">
        <div className="agx__stat"><span className="agx__stat-label">Conversations</span><span className="agx__stat-value">{stats.conversations}</span></div>
        <div className="agx__stat"><span className="agx__stat-label">Questions asked</span><span className="agx__stat-value">{stats.questions}</span></div>
        <div className="agx__stat"><span className="agx__stat-label">People</span><span className="agx__stat-value">{stats.people}</span></div>
        <div className="agx__stat"><span className="agx__stat-label">Tokens</span><span className="agx__stat-value">{stats.tokens.toLocaleString()}</span></div>
      </div>

      <div className="agx__card">
        <div className="agx__toolbar">
          <div className="agx__views">
            <button type="button" className={`agx__view ${view === 'conversations' ? 'agx__view--active' : ''}`} onClick={() => setView('conversations')}>
              Conversations
            </button>
            <button type="button" className={`agx__view ${view === 'runs' ? 'agx__view--active' : ''}`} onClick={() => setView('runs')}>
              Agent runs
            </button>
          </div>
          <select className="agx__input" value={person} onChange={(e) => setPerson(e.target.value)}>
            <option value="">Everyone</option>
            {people.map((p) => <option key={p} value={p}>{nameOf(p)}</option>)}
          </select>
          {view === 'conversations' ? (
            <>
              <select className="agx__input" value={source} onChange={(e) => setSource(e.target.value)}>
                <option value="">All sources</option>
                {Object.entries(SOURCES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
              </select>
              <input className="agx__input agx__search" placeholder="Search what was asked or answered" value={query} onChange={(e) => setQuery(e.target.value)} />
              <button type="button" className="agx__btn" onClick={handleExport} disabled={!entries.length}>Export CSV</button>
            </>
          ) : (
            <select className="agx__input" value={agent} onChange={(e) => setAgent(e.target.value)}>
              <option value="all">All agents</option>
              {Object.entries(AGENT_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          )}
        </div>

        {error && <p className="agx__error">{error}</p>}
        {loading && <p className="agx__empty">Loading…</p>}

        {!loading && view === 'conversations' && (
          visibleConversations.length === 0 ? (
            <p className="agx__empty">
              {entries.length ? 'Nothing matches these filters.' : 'No AI conversations recorded in this period yet. New questions are recorded from now on.'}
            </p>
          ) : (
            <ul className="agx__list">
              {visibleConversations.map((c) => {
                const open = openKey === c.key;
                const src = SOURCES[c.fn] || { label: c.fn, tone: 'other' };
                const link = subjectLink(c.subjectType, c.subjectId);
                return (
                  <li key={c.key} className={`agx__conv ${open ? 'agx__conv--open' : ''}`}>
                    <button type="button" className="agx__conv-head" onClick={() => setOpenKey(open ? null : c.key)} aria-expanded={open}>
                      <span className="agx__avatar" title={c.actorEmail}>{initials(nameOf(c.actorEmail))}</span>
                      <span className="agx__conv-main">
                        <span className="agx__conv-title">{c.title}</span>
                        <span className="agx__conv-meta">
                          <strong>{nameOf(c.actorEmail)}</strong>
                          <span className={`agx__source agx__source--${src.tone}`}>{src.label}</span>
                          <span>{c.questions} question{c.questions === 1 ? '' : 's'}</span>
                          {c.failed && <span className="agx__failed">had an error</span>}
                        </span>
                      </span>
                      <span className="agx__conv-time" title={new Date(c.lastAt).toLocaleString()}>{relativeTime(c.lastAt)}</span>
                      <svg className="agx__chevron" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                        <path d="M8 10l4 4 4-4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </button>
                    {open && (
                      <div className="agx__transcript">
                        <div className="agx__transcript-head">
                          <span>Started {new Date(c.startedAt).toLocaleString()}</span>
                          {c.tokens > 0 && <span>{c.tokens.toLocaleString()} tokens</span>}
                          {link && <Link to={link} className="agx__link">Open the {c.subjectType}</Link>}
                        </div>
                        {c.turns.map(renderTurn)}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )
        )}

        {!loading && view === 'runs' && (
          <>
            <p className="agx__note">
              Agents only read and propose. Nothing they suggest is saved, sent or signed until a person does it, and
              those actions are in the audit log (Settings).
            </p>
            {visibleRuns.length === 0 ? (
              <p className="agx__empty">No agent runs in this period.</p>
            ) : (
              <div className="agx__table-wrap">
                <table className="agx__table">
                  <thead>
                    <tr>
                      <th>When</th>
                      <th>Agent</th>
                      <th>On</th>
                      <th>Run by</th>
                      <th>Status</th>
                      <th>Time</th>
                      <th>Tokens</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleRuns.map((r) => {
                      const link = subjectLink(r.subjectType, r.subjectId);
                      return (
                        <tr key={r.id}>
                          <td className="agx__muted">{new Date(r.createdAt).toLocaleString()}</td>
                          <td className="agx__strong">{AGENT_LABELS[r.agent] || r.agent}</td>
                          <td>{link ? <Link to={link} className="agx__link">Open {r.subjectType}</Link> : r.subjectType}</td>
                          <td>{r.actorEmail === 'weekly monitoring' ? 'Weekly monitoring' : nameOf(r.actorEmail)}</td>
                          <td><span className={`agx__status agx__status--${r.status}`} title={r.error || ''}>{r.status}</span></td>
                          <td className="agx__muted">{duration(r)}</td>
                          <td className="agx__muted">{(r.inputTokens + r.outputTokens).toLocaleString()}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export default AgentActivityPanel;
