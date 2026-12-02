import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../AuthContext';
import { useConfirm } from '../components/ConfirmProvider';
import { TASK_TYPES } from '../aiFeatures';
import {
  listTasks, createTasks, updateTask, updateTasks, deleteTask, listAgreements, listUsers, getCurrentUser,
  getCalendarFeedUrl, listTaskComments, addTaskComment, deleteTaskComment,
} from '../supabase';
import { invokeFunction } from '../functionsClient';
import {
  todayIso, addDays, daysBetween, PRIORITIES, RECURRENCES, byPriorityThenDue, taskStake, taskScore,
} from '../tasksLogic';
import './TasksScreen.css';

const TYPE_LABELS = Object.fromEntries(TASK_TYPES.map((t) => [t.key, t.label]));
const PRIORITY_LABELS = Object.fromEntries(PRIORITIES.map((p) => [p.key, p.label]));
const RECURRENCE_LABELS = Object.fromEntries(RECURRENCES.map((r) => [r.key, r.label]));
const EMPTY_FORM = {
  title: '', taskType: 'other', dueDate: '', assigneeEmail: '', agreementId: '', details: '',
  priority: 'normal', recurrence: '', checklistText: '',
};
const EMPTY_FILTERS = { q: '', type: '', assignee: '', agreement: '' };

function groupOf(task, today) {
  if (!task.dueDate) return 'none';
  if (task.dueDate < today) return 'overdue';
  if (task.dueDate === today) return 'today';
  if (task.dueDate <= addDays(today, 7)) return 'week';
  return 'later';
}

const GROUPS = [
  { key: 'overdue', label: 'Overdue' },
  { key: 'today', label: 'Today' },
  { key: 'week', label: 'Next 7 days' },
  { key: 'later', label: 'Later' },
  { key: 'none', label: 'No due date' },
];

const COLUMNS = [
  { key: 'todo', label: 'To do' },
  { key: 'progress', label: 'In progress' },
  { key: 'done', label: 'Done' },
];

// Whose task it is: the assignee, or the creator when nobody is assigned.
const ownerOf = (t) => (t.assigneeEmail || t.createdBy || '').toLowerCase();

const columnOf = (t) => (t.status === 'done' ? 'done' : t.startedAt ? 'progress' : 'todo');

// Keeps the done state of steps whose text did not change.
const checklistFromText = (text, previous = []) =>
  text
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 30)
    .map((s) => ({ text: s.slice(0, 200), done: !!previous.find((p) => p.text === s)?.done }));

// Reviews, approvals, signatures, renewals and obligation follow-ups, with due
// dates. Open tasks due by tomorrow are emailed to the assignee (or the
// creator) by the daily reminder job.
function TasksScreen() {
  const { canWrite, isAdmin } = useAuth();
  const confirm = useConfirm();
  const [searchParams, setSearchParams] = useSearchParams();
  const [tasks, setTasks] = useState([]);
  const [status, setStatus] = useState('open');
  const [view, setView] = useState('list');
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [me, setMe] = useState('');
  const [users, setUsers] = useState([]);
  const [agreements, setAgreements] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [quickText, setQuickText] = useState('');
  const [quickBusy, setQuickBusy] = useState(false);
  const [aiFilled, setAiFilled] = useState(false);
  const [expandedId, setExpandedId] = useState(() => searchParams.get('task'));
  const [comments, setComments] = useState({});
  const [commentDraft, setCommentDraft] = useState('');
  const [newStep, setNewStep] = useState('');
  const [snoozeId, setSnoozeId] = useState(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState(() => new Set());
  const [bulkAssignee, setBulkAssignee] = useState('');
  const [dragId, setDragId] = useState(null);
  const [dragOver, setDragOver] = useState(null);
  const [calendarUrl, setCalendarUrl] = useState('');
  const [showCalendar, setShowCalendar] = useState(false);
  const [calendarBusy, setCalendarBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const today = todayIso();
  // The board and the team view need finished tasks too.
  const fetchStatus = view === 'list' ? status : 'all';

  useEffect(() => {
    getCurrentUser().then((u) => setMe((u?.email || '').toLowerCase())).catch(() => {});
    listUsers()
      .then((rows) =>
        setUsers(
          rows
            .filter((u) => u.isActive && !u.isDeleted && u.email)
            .map((u) => ({ email: u.email.toLowerCase(), name: `${u.firstName || ''} ${u.lastName || ''}`.trim() }))
            .sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email))
        )
      )
      .catch((err) => console.error('Failed to load users:', err));
  }, []);

  const reload = useCallback(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    listTasks({ status: fetchStatus })
      .then((rows) => { if (!cancelled) setTasks(rows); })
      .catch((err) => {
        console.error('Failed to load tasks:', err);
        if (!cancelled) setError('Could not load the tasks.');
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [fetchStatus]);

  useEffect(() => reload(), [reload]);

  useEffect(() => {
    if (!showForm || agreements.length) return;
    listAgreements()
      .then((rows) => setAgreements(rows.map((a) => ({ id: a.id, title: a.title, accountId: a.accountId }))))
      .catch((err) => console.error('Failed to load agreements:', err));
  }, [showForm, agreements.length]);

  // Comments load when a task is opened.
  useEffect(() => {
    if (!expandedId || comments[expandedId]) return;
    listTaskComments(expandedId)
      .then((rows) => setComments((prev) => ({ ...prev, [expandedId]: rows })))
      .catch((err) => console.error('Failed to load comments:', err));
  }, [expandedId, comments]);

  const nameOf = useCallback(
    (email) => {
      if (!email) return '';
      const u = users.find((x) => x.email === email.toLowerCase());
      return u?.name || email;
    },
    [users]
  );

  const agreementOptions = useMemo(() => {
    const map = new Map();
    tasks.forEach((t) => { if (t.agreementId) map.set(t.agreementId, t.agreementTitle || 'Agreement'); });
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [tasks]);

  const filtersOn = Object.values(filters).some(Boolean);

  const visible = useMemo(() => {
    const q = filters.q.trim().toLowerCase();
    return tasks.filter((t) => {
      if (q && !`${t.title} ${t.details} ${t.agreementTitle}`.toLowerCase().includes(q)) return false;
      if (filters.type && t.taskType !== filters.type) return false;
      if (filters.agreement && t.agreementId !== filters.agreement) return false;
      if (filters.assignee === 'me' && ownerOf(t) !== me) return false;
      if (filters.assignee === 'unassigned' && t.assigneeEmail) return false;
      if (filters.assignee && !['me', 'unassigned'].includes(filters.assignee) && ownerOf(t) !== filters.assignee) return false;
      return true;
    });
  }, [tasks, filters, me]);

  const grouped = useMemo(() => {
    const map = {};
    visible.forEach((t) => {
      const g = status === 'open' ? groupOf(t, today) : 'all';
      (map[g] = map[g] || []).push(t);
    });
    Object.values(map).forEach((list) => list.sort(byPriorityThenDue));
    return map;
  }, [visible, status, today]);

  const focus = useMemo(() => {
    if (view !== 'list' || status !== 'open' || filtersOn) return [];
    return tasks
      .filter((t) => t.status === 'open' && ownerOf(t) === me)
      .map((t) => ({ t, score: taskScore(t, today) }))
      .filter((x) => x.score >= 10)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map((x) => x.t);
  }, [tasks, view, status, filtersOn, me, today]);

  const team = useMemo(() => {
    if (view !== 'team') return [];
    const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString();
    const map = new Map();
    tasks.forEach((t) => {
      const who = ownerOf(t) || 'unassigned';
      const row = map.get(who) || { email: who, open: 0, overdue: 0, week: 0, high: 0, doneWeek: 0 };
      if (t.status === 'open') {
        row.open += 1;
        if (t.dueDate && t.dueDate < today) row.overdue += 1;
        else if (t.dueDate && t.dueDate <= addDays(today, 7)) row.week += 1;
        if (t.priority === 'high') row.high += 1;
      } else if (t.status === 'done' && t.completedAt && t.completedAt >= weekAgo) {
        row.doneWeek += 1;
      }
      map.set(who, row);
    });
    return [...map.values()].sort((a, b) => b.overdue - a.overdue || b.open - a.open);
  }, [tasks, view, today]);

  // -- calendar -------------------------------------------------------------------
  const loadCalendarUrl = async (regenerate) => {
    if (regenerate && !(await confirm({
      title: 'Get a new calendar link',
      message: 'The old link stops working, so calendars subscribed to it stop updating. Subscribe again with the new one.',
      confirmLabel: 'Get new link',
    }))) return;
    setCalendarBusy(true);
    setCopied(false);
    try {
      setCalendarUrl(await getCalendarFeedUrl(regenerate));
    } catch (err) {
      console.error('Failed to get calendar link:', err);
      setError('Could not get your calendar link.');
    } finally {
      setCalendarBusy(false);
    }
  };

  const handleToggleCalendar = () => {
    const next = !showCalendar;
    setShowCalendar(next);
    if (next && !calendarUrl) loadCalendarUrl(false);
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(calendarUrl);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  // -- form -----------------------------------------------------------------------
  const openNew = () => {
    if (showForm && !editingId) {
      closeForm();
      return;
    }
    setEditingId(null);
    setForm(EMPTY_FORM);
    setAiFilled(false);
    setError('');
    setShowForm(true);
  };

  const openEdit = (task) => {
    setEditingId(task.id);
    setAiFilled(false);
    setForm({
      title: task.title,
      taskType: task.taskType || 'other',
      dueDate: task.dueDate || '',
      assigneeEmail: task.assigneeEmail || '',
      agreementId: task.agreementId || '',
      details: task.details || '',
      priority: task.priority || 'normal',
      recurrence: task.recurrence || '',
      checklistText: (task.checklist || []).map((c) => c.text).join('\n'),
    });
    setError('');
    setShowForm(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const closeForm = () => {
    setShowForm(false);
    setEditingId(null);
    setAiFilled(false);
    setForm(EMPTY_FORM);
  };

  const handleQuickAdd = async (e) => {
    e.preventDefault();
    if (!quickText.trim()) return;
    setQuickBusy(true);
    setError('');
    try {
      const r = await invokeFunction('parse-task', { text: quickText, today });
      setEditingId(null);
      setForm({
        title: r.title || quickText.trim(),
        taskType: r.taskType || 'other',
        dueDate: r.dueDate || '',
        assigneeEmail: r.assigneeEmail || '',
        agreementId: r.agreementId || '',
        details: r.details || '',
        priority: r.priority || 'normal',
        recurrence: r.recurrence || '',
        checklistText: (r.checklist || []).map((c) => c.text).join('\n'),
      });
      setAiFilled(true);
      setShowForm(true);
      setQuickText('');
    } catch (err) {
      console.error('Quick add failed:', err);
      setError(err.message || 'Could not understand the task. Fill it in by hand.');
    } finally {
      setQuickBusy(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!form.title.trim()) {
      setError('Give the task a title.');
      return;
    }
    if (form.assigneeEmail.trim() && !/^\S+@\S+\.\S+$/.test(form.assigneeEmail.trim())) {
      setError('Enter a valid email for the assignee, or leave it empty.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const agreement = agreements.find((a) => a.id === form.agreementId);
      const original = editingId ? tasks.find((t) => t.id === editingId) : null;
      const checklist = checklistFromText(form.checklistText, original?.checklist || []);
      const common = {
        title: form.title.trim(),
        taskType: form.taskType,
        dueDate: form.dueDate,
        assigneeEmail: form.assigneeEmail.trim().toLowerCase(),
        details: form.details,
        priority: form.priority,
        recurrence: form.recurrence,
        checklist,
      };
      if (editingId) {
        const agreementChanged = (original?.agreementId || '') !== form.agreementId;
        const updates = {
          ...common,
          ...(agreementChanged ? { agreementId: form.agreementId, accountId: agreement?.accountId || null } : {}),
        };
        await updateTask(editingId, updates);
        if (agreementChanged) reload();
        else setTasks((prev) => prev.map((t) => (t.id === editingId ? { ...t, ...updates, dueDate: form.dueDate || null } : t)));
      } else {
        const [created] = await createTasks([{ ...common, agreementId: form.agreementId, accountId: agreement?.accountId || null }]);
        if (fetchStatus !== 'done') setTasks((prev) => [created, ...prev]);
      }
      closeForm();
    } catch (err) {
      console.error('Failed to save task:', err);
      setError(editingId ? 'Could not save the task.' : 'Could not create the task.');
    } finally {
      setSaving(false);
    }
  };

  // -- changes to one task ------------------------------------------------------------
  const patchLocal = (id, patch) => setTasks((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));

  const save = async (task, updates, local = updates) => {
    patchLocal(task.id, local);
    try {
      await updateTask(task.id, updates);
      return true;
    } catch (err) {
      console.error('Failed to update task:', err);
      setError('Could not update the task.');
      patchLocal(task.id, task);
      return false;
    }
  };

  const handleToggleDone = async (task) => {
    const next = task.status === 'done' ? 'open' : 'done';
    const ok = await save(task, { status: next }, { status: next, completedAt: next === 'done' ? new Date().toISOString() : null });
    if (!ok) return;
    // A recurring task creates its next occurrence in the database.
    if (next === 'done' && task.recurrence) reload();
    else if (view === 'list' && status !== 'all') setTasks((prev) => prev.filter((t) => t.id !== task.id));
  };

  const handleToggleStarted = (task) => {
    const startedAt = task.startedAt ? null : new Date().toISOString();
    save(task, { startedAt });
  };

  const handleSnooze = (task, dueDate) => {
    setSnoozeId(null);
    if (!dueDate) return;
    save(task, { dueDate });
  };

  const handleToggleStep = (task, index) => {
    const checklist = task.checklist.map((c, i) => (i === index ? { ...c, done: !c.done } : c));
    save(task, { checklist });
  };

  const handleAddStep = (task) => {
    const text = newStep.trim();
    if (!text) return;
    setNewStep('');
    save(task, { checklist: [...task.checklist, { text: text.slice(0, 200), done: false }] });
  };

  const handleRemoveStep = (task, index) => {
    save(task, { checklist: task.checklist.filter((_, i) => i !== index) });
  };

  const handleDelete = async (task) => {
    if (!(await confirm({ title: 'Delete task', message: `Delete "${task.title}"?`, confirmLabel: 'Delete', danger: true }))) return;
    try {
      await deleteTask(task.id);
      setTasks((prev) => prev.filter((t) => t.id !== task.id));
    } catch (err) {
      console.error('Failed to delete task:', err);
      setError('Could not delete the task.');
    }
  };

  const toggleExpanded = (id) => {
    setExpandedId((cur) => (cur === id ? null : id));
    setCommentDraft('');
    setNewStep('');
    if (searchParams.get('task')) setSearchParams({}, { replace: true });
  };

  const handleAddComment = async (task) => {
    const body = commentDraft.trim();
    if (!body) return;
    try {
      const c = await addTaskComment(task.id, body);
      setComments((prev) => ({ ...prev, [task.id]: [...(prev[task.id] || []), c] }));
      patchLocal(task.id, { commentCount: (task.commentCount || 0) + 1 });
      setCommentDraft('');
    } catch (err) {
      console.error('Failed to add comment:', err);
      setError('Could not add the comment.');
    }
  };

  const handleDeleteComment = async (task, comment) => {
    try {
      await deleteTaskComment(comment.id);
      setComments((prev) => ({ ...prev, [task.id]: (prev[task.id] || []).filter((c) => c.id !== comment.id) }));
      patchLocal(task.id, { commentCount: Math.max(0, (task.commentCount || 1) - 1) });
    } catch (err) {
      console.error('Failed to delete comment:', err);
      setError('Could not delete the comment.');
    }
  };

  // -- bulk ---------------------------------------------------------------------------
  const toggleSelected = (id) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const exitSelect = () => {
    setSelectMode(false);
    setSelected(new Set());
    setBulkAssignee('');
  };

  const runBulk = async (updates, label) => {
    const ids = [...selected];
    if (!ids.length) return;
    try {
      await updateTasks(ids, updates);
      exitSelect();
      reload();
    } catch (err) {
      console.error(`Bulk ${label} failed:`, err);
      setError('Some tasks could not be updated.');
      reload();
    }
  };

  const bulkShift = (days) => {
    const ids = [...selected];
    Promise.all(
      ids.map((id) => {
        const t = tasks.find((x) => x.id === id);
        return updateTask(id, { dueDate: addDays(t?.dueDate && t.dueDate > today ? t.dueDate : today, days) });
      })
    )
      .catch((err) => {
        console.error('Bulk reschedule failed:', err);
        setError('Some tasks could not be rescheduled.');
      })
      .finally(() => {
        exitSelect();
        reload();
      });
  };

  const bulkDelete = async () => {
    const ids = [...selected];
    if (!ids.length) return;
    if (!(await confirm({ title: 'Delete tasks', message: `Delete ${ids.length} task(s)?`, confirmLabel: 'Delete', danger: true }))) return;
    await Promise.all(ids.map((id) => deleteTask(id).catch((err) => console.error('Delete failed:', err))));
    exitSelect();
    reload();
  };

  // -- board ----------------------------------------------------------------------------
  const handleDrop = async (column) => {
    const task = tasks.find((t) => t.id === dragId);
    setDragId(null);
    setDragOver(null);
    if (!task || columnOf(task) === column) return;
    if (column === 'done') {
      await save(task, { status: 'done' }, { status: 'done', completedAt: new Date().toISOString() });
      if (task.recurrence) reload();
    } else {
      const startedAt = column === 'progress' ? task.startedAt || new Date().toISOString() : null;
      await save(task, { status: 'open', startedAt }, { status: 'open', startedAt, completedAt: null });
    }
  };

  // -- rendering ------------------------------------------------------------------------
  const dueLabel = (t) => {
    if (!t.dueDate) return null;
    if (t.status !== 'open') return `Due ${t.dueDate}`;
    const d = daysBetween(today, t.dueDate);
    if (d < 0) return `${-d} day${d === -1 ? '' : 's'} overdue`;
    if (d === 0) return 'Due today';
    if (d === 1) return 'Due tomorrow';
    return `Due ${t.dueDate}`;
  };

  const renderSnooze = (t) => (
    <div className="tsk__snooze">
      <button type="button" className="tsk__edit" onClick={() => setSnoozeId(snoozeId === t.id ? null : t.id)}>
        Snooze
      </button>
      {snoozeId === t.id && (
        <div className="tsk__snooze-menu">
          <button type="button" onClick={() => handleSnooze(t, addDays(t.dueDate && t.dueDate > today ? t.dueDate : today, 1))}>+1 day</button>
          <button type="button" onClick={() => handleSnooze(t, addDays(t.dueDate && t.dueDate > today ? t.dueDate : today, 7))}>+1 week</button>
          <button type="button" onClick={() => handleSnooze(t, addDays(today, (8 - new Date().getDay()) % 7 || 7))}>Next Monday</button>
          <label className="tsk__snooze-date">
            Pick a date
            <input type="date" min={today} onChange={(e) => handleSnooze(t, e.target.value)} />
          </label>
        </div>
      )}
    </div>
  );

  const renderDetail = (t) => {
    const list = comments[t.id];
    return (
      <div className="tsk__detail">
        {t.details && <p className="tsk__details">{t.details}</p>}

        <div className="tsk__detail-block">
          <h4 className="tsk__detail-title">
            Checklist{t.checklist.length ? ` · ${t.checklist.filter((c) => c.done).length}/${t.checklist.length}` : ''}
          </h4>
          {t.checklist.length > 0 && (
            <ul className="tsk__steps">
              {t.checklist.map((c, i) => (
                <li key={`${i}-${c.text}`} className={c.done ? 'tsk__step--done' : ''}>
                  <label>
                    <input type="checkbox" checked={!!c.done} disabled={!canWrite} onChange={() => handleToggleStep(t, i)} />
                    <span>{c.text}</span>
                  </label>
                  {canWrite && (
                    <button type="button" className="tsk__delete" onClick={() => handleRemoveStep(t, i)} aria-label="Remove step">×</button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {canWrite && (
            <div className="tsk__inline-add">
              <input
                className="tsk__input"
                placeholder="Add a step"
                value={newStep}
                onChange={(e) => setNewStep(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAddStep(t); } }}
              />
              <button type="button" className="tsk__btn-secondary" onClick={() => handleAddStep(t)} disabled={!newStep.trim()}>Add</button>
            </div>
          )}
        </div>

        <div className="tsk__detail-block">
          <h4 className="tsk__detail-title">Comments{list?.length ? ` · ${list.length}` : ''}</h4>
          {!list && <p className="tsk__empty">Loading…</p>}
          {list && list.length === 0 && <p className="tsk__empty">No comments yet.</p>}
          {list && list.length > 0 && (
            <ul className="tsk__comments">
              {list.map((c) => (
                <li key={c.id}>
                  <div className="tsk__comment-head">
                    <strong>{nameOf(c.authorEmail)}</strong>
                    <span>{new Date(c.createdAt).toLocaleString()}</span>
                    {c.authorEmail === me && (
                      <button type="button" className="tsk__delete" onClick={() => handleDeleteComment(t, c)} aria-label="Delete comment">×</button>
                    )}
                  </div>
                  <p>{c.body}</p>
                </li>
              ))}
            </ul>
          )}
          {canWrite && (
            <div className="tsk__inline-add">
              <textarea
                className="tsk__input tsk__textarea"
                rows={2}
                placeholder="Write a comment. The assignee and the creator are notified."
                value={commentDraft}
                onChange={(e) => setCommentDraft(e.target.value)}
              />
              <button type="button" className="tsk__btn-primary" onClick={() => handleAddComment(t)} disabled={!commentDraft.trim()}>Comment</button>
            </div>
          )}
        </div>
      </div>
    );
  };

  const renderTask = (t) => {
    const stake = t.status === 'open' ? taskStake(t, today) : null;
    const done = t.checklist.filter((c) => c.done).length;
    const expanded = expandedId === t.id;
    return (
      <li key={t.id} className={`tsk__item ${t.status === 'done' ? 'tsk__item--done' : ''} ${expanded ? 'tsk__item--open' : ''}`}>
        <div className="tsk__item-main">
          {selectMode ? (
            <input
              type="checkbox"
              className="tsk__check tsk__check--select"
              checked={selected.has(t.id)}
              onChange={() => toggleSelected(t.id)}
              aria-label="Select task"
            />
          ) : (
            <input
              type="checkbox"
              className="tsk__check"
              checked={t.status === 'done'}
              onChange={() => handleToggleDone(t)}
              disabled={!canWrite}
              aria-label={t.status === 'done' ? 'Mark as open' : 'Mark as done'}
            />
          )}
          <div className="tsk__body">
            <div className="tsk__row">
              <span className={`tsk__prio tsk__prio--${t.priority}`} title={`${PRIORITY_LABELS[t.priority]} priority`} />
              <button type="button" className="tsk__title" onClick={() => toggleExpanded(t.id)}>{t.title}</button>
              <span className={`tsk__type tsk__type--${t.taskType}`}>{TYPE_LABELS[t.taskType] || t.taskType}</span>
              {t.startedAt && t.status === 'open' && <span className="tsk__badge tsk__badge--progress">In progress</span>}
              {t.recurrence && <span className="tsk__badge tsk__badge--muted">{RECURRENCE_LABELS[t.recurrence] || t.recurrence}</span>}
              {t.source === 'agent' && <span className="tsk__badge">From AI brief</span>}
              {t.source === 'automation' && <span className="tsk__badge tsk__badge--muted">Automatic</span>}
            </div>
            {stake && <p className={`tsk__stake tsk__stake--${stake.level}`}>{stake.text}</p>}
            {!expanded && t.details && <p className="tsk__details tsk__details--clamp">{t.details}</p>}
            <div className="tsk__meta">
              {t.dueDate && <span className={groupOf(t, today) === 'overdue' && t.status === 'open' ? 'tsk__overdue' : ''}>{dueLabel(t)}</span>}
              <span>{t.assigneeEmail ? nameOf(t.assigneeEmail) : `${nameOf(t.createdBy) || 'Creator'} (creator)`}</span>
              {t.agreementId && (
                <Link to={`/dashboard/agreements/${t.agreementId}`} className="tsk__link">{t.agreementTitle || 'Agreement'}</Link>
              )}
              {t.checklist.length > 0 && <button type="button" className="tsk__meta-btn" onClick={() => toggleExpanded(t.id)}>Checklist {done}/{t.checklist.length}</button>}
              <button type="button" className="tsk__meta-btn" onClick={() => toggleExpanded(t.id)}>
                {expanded ? 'Hide' : t.commentCount ? `${t.commentCount} comment${t.commentCount === 1 ? '' : 's'}` : 'Comments'}
              </button>
            </div>
          </div>
          {canWrite && !selectMode && (
            <div className="tsk__item-actions">
              {t.status === 'open' && (
                <button type="button" className="tsk__edit" onClick={() => handleToggleStarted(t)}>
                  {t.startedAt ? 'Pause' : 'Start'}
                </button>
              )}
              {t.status === 'open' && renderSnooze(t)}
              <button type="button" className="tsk__edit" onClick={() => openEdit(t)}>Edit</button>
              <button type="button" className="tsk__delete" onClick={() => handleDelete(t)} aria-label="Delete task">×</button>
            </div>
          )}
        </div>
        {expanded && renderDetail(t)}
      </li>
    );
  };

  const renderCard = (t) => (
    <div
      key={t.id}
      className={`tsk__card ${dragId === t.id ? 'tsk__card--drag' : ''}`}
      draggable={canWrite}
      onDragStart={() => setDragId(t.id)}
      onDragEnd={() => { setDragId(null); setDragOver(null); }}
    >
      <div className="tsk__row">
        <span className={`tsk__prio tsk__prio--${t.priority}`} />
        <button type="button" className="tsk__title" onClick={() => { setView('list'); setStatus(t.status === 'done' ? 'done' : 'open'); setExpandedId(t.id); }}>
          {t.title}
        </button>
      </div>
      <div className="tsk__meta">
        <span className={`tsk__type tsk__type--${t.taskType}`}>{TYPE_LABELS[t.taskType] || t.taskType}</span>
        {t.dueDate && <span className={t.status === 'open' && t.dueDate < today ? 'tsk__overdue' : ''}>{dueLabel(t)}</span>}
        <span>{nameOf(ownerOf(t))}</span>
        {t.checklist.length > 0 && <span>Checklist {t.checklist.filter((c) => c.done).length}/{t.checklist.length}</span>}
      </div>
    </div>
  );

  const boardTasks = useMemo(() => {
    const cutoff = new Date(Date.now() - 14 * 86400000).toISOString();
    const cols = { todo: [], progress: [], done: [] };
    visible.forEach((t) => {
      if (t.status === 'cancelled') return;
      if (t.status === 'done' && (t.completedAt || '') < cutoff) return;
      cols[columnOf(t)].push(t);
    });
    cols.todo.sort(byPriorityThenDue);
    cols.progress.sort(byPriorityThenDue);
    cols.done.sort((a, b) => String(b.completedAt).localeCompare(String(a.completedAt)));
    return cols;
  }, [visible]);

  const userOptions = (
    <datalist id="tsk-users">
      {users.map((u) => <option key={u.email} value={u.email}>{u.name}</option>)}
    </datalist>
  );

  return (
    <div className="tsk">
      {userOptions}
      <div className="tsk__header">
        <div>
          <h2 className="tsk__heading">Tasks</h2>
          <p className="tsk__sub">Reviews, approvals, signatures, renewals and obligation follow-ups. Open tasks due by tomorrow are emailed to their assignee.</p>
        </div>
        <div className="tsk__header-actions">
          <button type="button" className="tsk__btn-secondary" onClick={handleToggleCalendar}>
            {showCalendar ? 'Hide calendar link' : 'Add to my calendar'}
          </button>
          {canWrite && (
            <button type="button" className="tsk__btn-primary" onClick={openNew}>
              {showForm && !editingId ? 'Cancel' : 'New task'}
            </button>
          )}
        </div>
      </div>

      {canWrite && (
        <form className="tsk__quick" onSubmit={handleQuickAdd} data-tour="tasks-quick-add">
          <svg className="tsk__quick-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
          </svg>
          <input
            className="tsk__quick-input"
            placeholder='Write a task, e.g. "Ana to send the insurance certificate for Thames by Friday, urgent"'
            value={quickText}
            onChange={(e) => setQuickText(e.target.value)}
            disabled={quickBusy}
          />
          <button type="submit" className="tsk__btn-primary" disabled={quickBusy || !quickText.trim()}>
            {quickBusy ? 'Reading…' : 'Add'}
          </button>
        </form>
      )}

      {showCalendar && (
        <div className="tsk__form">
          <p className="tsk__cal-text">
            Subscribe to this link in Outlook (Add calendar &gt; Subscribe from web), Google Calendar (Other calendars &gt;
            From URL) or Apple Calendar. It shows your open tasks and the notice deadlines and end dates of your
            organization's agreements, and refreshes on its own. The link is personal: anyone who has it can see these
            dates, so do not share it.
          </p>
          <div className="tsk__cal-row">
            <input className="tsk__input tsk__cal-url" readOnly value={calendarBusy ? 'Loading…' : calendarUrl} onFocus={(e) => e.target.select()} />
            <button type="button" className="tsk__btn-primary" onClick={handleCopy} disabled={!calendarUrl || calendarBusy}>
              {copied ? 'Copied' : 'Copy'}
            </button>
            <button type="button" className="tsk__btn-secondary" onClick={() => loadCalendarUrl(true)} disabled={calendarBusy}>
              New link
            </button>
          </div>
        </div>
      )}

      {showForm && (
        <form className="tsk__form" onSubmit={handleSubmit}>
          {editingId && <h3 className="tsk__form-title">Edit task</h3>}
          {aiFilled && <p className="tsk__ai-note">Filled in from your sentence. Check it, then create the task.</p>}
          <label className="tsk__label">
            Title
            <input className="tsk__input" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} autoFocus />
          </label>
          <div className="tsk__grid">
            <label className="tsk__label">
              Type
              <select className="tsk__input" value={form.taskType} onChange={(e) => setForm({ ...form, taskType: e.target.value })}>
                {TASK_TYPES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
              </select>
            </label>
            <label className="tsk__label">
              Priority
              <select className="tsk__input" value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })}>
                {PRIORITIES.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
              </select>
            </label>
            <label className="tsk__label">
              Due date
              <input type="date" className="tsk__input" value={form.dueDate} onChange={(e) => setForm({ ...form, dueDate: e.target.value })} />
            </label>
            <label className="tsk__label">
              Repeats
              <select className="tsk__input" value={form.recurrence} onChange={(e) => setForm({ ...form, recurrence: e.target.value })}>
                {RECURRENCES.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
              </select>
            </label>
            <label className="tsk__label">
              Assignee
              <input
                className="tsk__input"
                list="tsk-users"
                placeholder="Start typing a name or email. Empty = you"
                value={form.assigneeEmail}
                onChange={(e) => setForm({ ...form, assigneeEmail: e.target.value })}
              />
              {form.assigneeEmail && nameOf(form.assigneeEmail) !== form.assigneeEmail && (
                <span className="tsk__hint">{nameOf(form.assigneeEmail)}</span>
              )}
            </label>
            <label className="tsk__label">
              Agreement
              <select className="tsk__input" value={form.agreementId} onChange={(e) => setForm({ ...form, agreementId: e.target.value })}>
                <option value="">None</option>
                {form.agreementId && !agreements.some((a) => a.id === form.agreementId) && (
                  <option value={form.agreementId}>{tasks.find((t) => t.agreementId === form.agreementId)?.agreementTitle || 'Loading…'}</option>
                )}
                {agreements.map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}
              </select>
            </label>
          </div>
          <label className="tsk__label">
            Details
            <textarea className="tsk__input tsk__textarea" rows={3} value={form.details} onChange={(e) => setForm({ ...form, details: e.target.value })} />
          </label>
          <label className="tsk__label">
            Checklist <span className="tsk__hint">One step per line (optional)</span>
            <textarea
              className="tsk__input tsk__textarea"
              rows={3}
              placeholder={'Check the notice period\nAsk finance for the spend\nSend the notice'}
              value={form.checklistText}
              onChange={(e) => setForm({ ...form, checklistText: e.target.value })}
            />
          </label>
          <div className="tsk__form-actions">
            <button type="button" className="tsk__btn-secondary" onClick={closeForm}>Cancel</button>
            <button type="submit" className="tsk__btn-primary" disabled={saving}>
              {saving ? 'Saving…' : editingId ? 'Save changes' : 'Create task'}
            </button>
          </div>
        </form>
      )}

      {focus.length > 0 && !selectMode && (
        <section className="tsk__focus">
          <h3 className="tsk__focus-title">Focus today</h3>
          <ol className="tsk__focus-list">
            {focus.map((t) => {
              const stake = taskStake(t, today);
              return (
                <li key={t.id}>
                  <button type="button" className="tsk__focus-item" onClick={() => toggleExpanded(t.id)}>
                    <span className="tsk__focus-name">{t.title}</span>
                    <span className="tsk__focus-why">
                      {[dueLabel(t), t.priority === 'high' ? 'High priority' : null, stake?.level === 'high' ? stake.text : null].filter(Boolean).join(' · ')}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </section>
      )}

      <div className="tsk__toolbar">
        <div className="tsk__views" data-tour="tasks-views">
          {[['list', 'List'], ['board', 'Board'], ...(isAdmin ? [['team', 'Team']] : [])].map(([key, label]) => (
            <button key={key} type="button" className={`tsk__view ${view === key ? 'tsk__view--active' : ''}`} onClick={() => { setView(key); exitSelect(); }}>
              {label}
            </button>
          ))}
        </div>
        {view === 'list' && (
          <div className="tsk__filters">
            {['open', 'done', 'all'].map((s) => (
              <button key={s} type="button" className={`tsk__filter ${status === s ? 'tsk__filter--active' : ''}`} onClick={() => setStatus(s)}>
                {s === 'open' ? 'Open' : s === 'done' ? 'Done' : 'All'}
              </button>
            ))}
          </div>
        )}
        {view === 'list' && canWrite && (
          <button type="button" className="tsk__btn-secondary tsk__select-btn" onClick={() => (selectMode ? exitSelect() : setSelectMode(true))}>
            {selectMode ? 'Done selecting' : 'Select'}
          </button>
        )}
      </div>

      {view !== 'team' && (
        <div className="tsk__filterbar">
          <input
            className="tsk__input tsk__search"
            placeholder="Search tasks"
            value={filters.q}
            onChange={(e) => setFilters({ ...filters, q: e.target.value })}
          />
          <select className="tsk__input" value={filters.type} onChange={(e) => setFilters({ ...filters, type: e.target.value })}>
            <option value="">All types</option>
            {TASK_TYPES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
          </select>
          <select className="tsk__input" value={filters.assignee} onChange={(e) => setFilters({ ...filters, assignee: e.target.value })}>
            <option value="">Anyone</option>
            <option value="me">Me</option>
            <option value="unassigned">Not assigned</option>
            {users.map((u) => <option key={u.email} value={u.email}>{u.name || u.email}</option>)}
          </select>
          <select className="tsk__input" value={filters.agreement} onChange={(e) => setFilters({ ...filters, agreement: e.target.value })}>
            <option value="">All agreements</option>
            {agreementOptions.map(([id, title]) => <option key={id} value={id}>{title}</option>)}
          </select>
          {filtersOn && (
            <button type="button" className="tsk__edit" onClick={() => setFilters(EMPTY_FILTERS)}>Clear</button>
          )}
        </div>
      )}

      {selectMode && (
        <div className="tsk__bulk">
          <span className="tsk__bulk-count">{selected.size} selected</span>
          <button type="button" className="tsk__edit" onClick={() => setSelected(new Set(visible.map((t) => t.id)))}>Select all</button>
          <span className="tsk__bulk-sep" />
          <button type="button" className="tsk__btn-secondary" disabled={!selected.size} onClick={() => runBulk({ status: 'done' }, 'done')}>Mark done</button>
          <button type="button" className="tsk__btn-secondary" disabled={!selected.size} onClick={() => bulkShift(1)}>+1 day</button>
          <button type="button" className="tsk__btn-secondary" disabled={!selected.size} onClick={() => bulkShift(7)}>+1 week</button>
          <input
            className="tsk__input tsk__bulk-assign"
            list="tsk-users"
            placeholder="Assign to…"
            value={bulkAssignee}
            onChange={(e) => setBulkAssignee(e.target.value)}
          />
          <button
            type="button"
            className="tsk__btn-secondary"
            disabled={!selected.size || !/^\S+@\S+\.\S+$/.test(bulkAssignee.trim())}
            onClick={() => runBulk({ assigneeEmail: bulkAssignee.trim().toLowerCase() }, 'assign')}
          >
            Assign
          </button>
          <button type="button" className="tsk__btn-danger" disabled={!selected.size} onClick={bulkDelete}>Delete</button>
        </div>
      )}

      {error && <p className="tsk__error">{error}</p>}
      {loading && <p className="tsk__empty">Loading…</p>}

      {!loading && view === 'list' && (
        <>
          {visible.length === 0 && <p className="tsk__empty">{filtersOn ? 'No tasks match these filters.' : 'No tasks here.'}</p>}
          {status === 'open' &&
            GROUPS.filter((g) => grouped[g.key]?.length).map((g) => (
              <section key={g.key} className="tsk__group">
                <h3 className={`tsk__group-title ${g.key === 'overdue' ? 'tsk__overdue' : ''}`}>{g.label} · {grouped[g.key].length}</h3>
                <ul className="tsk__list">{grouped[g.key].map(renderTask)}</ul>
              </section>
            ))}
          {status !== 'open' && visible.length > 0 && <ul className="tsk__list">{(grouped.all || []).map(renderTask)}</ul>}
        </>
      )}

      {!loading && view === 'board' && (
        <div className="tsk__board">
          {COLUMNS.map((c) => (
            <div
              key={c.key}
              className={`tsk__column ${dragOver === c.key ? 'tsk__column--over' : ''}`}
              onDragOver={(e) => { if (canWrite) { e.preventDefault(); setDragOver(c.key); } }}
              onDragLeave={() => setDragOver((cur) => (cur === c.key ? null : cur))}
              onDrop={(e) => { e.preventDefault(); handleDrop(c.key); }}
            >
              <h3 className="tsk__column-title">{c.label} · {boardTasks[c.key].length}</h3>
              {c.key === 'done' && <p className="tsk__column-note">Last 14 days</p>}
              <div className="tsk__column-cards">
                {boardTasks[c.key].map(renderCard)}
                {boardTasks[c.key].length === 0 && <p className="tsk__empty tsk__column-empty">Drop tasks here</p>}
              </div>
            </div>
          ))}
        </div>
      )}

      {!loading && view === 'team' && (
        <div className="tsk__team">
          <table className="tsk__team-table">
            <thead>
              <tr>
                <th>Person</th>
                <th>Open</th>
                <th>Overdue</th>
                <th>Due in 7 days</th>
                <th>High priority</th>
                <th>Done last 7 days</th>
              </tr>
            </thead>
            <tbody>
              {team.map((r) => (
                <tr key={r.email}>
                  <td>
                    <button
                      type="button"
                      className="tsk__link tsk__team-name"
                      onClick={() => { setFilters({ ...EMPTY_FILTERS, assignee: r.email === 'unassigned' ? 'unassigned' : r.email }); setStatus('open'); setView('list'); }}
                    >
                      {r.email === 'unassigned' ? 'Not assigned' : nameOf(r.email)}
                    </button>
                    {r.email !== 'unassigned' && nameOf(r.email) !== r.email && <span className="tsk__team-email">{r.email}</span>}
                  </td>
                  <td>{r.open}</td>
                  <td className={r.overdue ? 'tsk__overdue' : ''}>{r.overdue}</td>
                  <td>{r.week}</td>
                  <td>{r.high}</td>
                  <td>{r.doneWeek}</td>
                </tr>
              ))}
              {team.length === 0 && (
                <tr><td colSpan={6} className="tsk__empty">No tasks yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default TasksScreen;
