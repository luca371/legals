import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { TASK_TYPES } from '../aiFeatures';
import { listTasks, createTasks, updateTask, listUsers } from '../supabase';
import { todayIso, daysBetween, PRIORITIES, byPriorityThenDue, taskStake } from '../tasksLogic';
import './AgreementTasks.css';

const TYPE_LABELS = Object.fromEntries(TASK_TYPES.map((t) => [t.key, t.label]));
const EMPTY = { title: '', dueDate: '', assigneeEmail: '', taskType: 'other', priority: 'normal' };

// The agreement's own tasks (open first), with a quick form that links the new
// task to this agreement.
export default function AgreementTasks({ agreementId, accountId, canWrite }) {
  const [tasks, setTasks] = useState([]);
  const [showDone, setShowDone] = useState(false);
  const [users, setUsers] = useState([]);
  const [form, setForm] = useState(EMPTY);
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const today = todayIso();

  const load = useCallback(() => {
    setLoading(true);
    listTasks({ status: 'all', agreementId })
      .then(setTasks)
      .catch((err) => {
        console.error('Failed to load tasks:', err);
        setError('Could not load the tasks.');
      })
      .finally(() => setLoading(false));
  }, [agreementId]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    listUsers()
      .then((rows) => setUsers(rows.filter((u) => u.isActive && !u.isDeleted && u.email)))
      .catch(() => {});
  }, []);

  const nameOf = (email) => {
    const u = users.find((x) => (x.email || '').toLowerCase() === (email || '').toLowerCase());
    return u ? `${u.firstName || ''} ${u.lastName || ''}`.trim() || u.email : email;
  };

  const open = tasks.filter((t) => t.status === 'open').sort(byPriorityThenDue);
  const done = tasks.filter((t) => t.status === 'done');

  const handleAdd = async (e) => {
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
      await createTasks([{ ...form, title: form.title.trim(), assigneeEmail: form.assigneeEmail.trim().toLowerCase(), agreementId, accountId }]);
      setForm(EMPTY);
      setAdding(false);
      load();
    } catch (err) {
      console.error('Failed to create task:', err);
      setError('Could not create the task.');
    } finally {
      setSaving(false);
    }
  };

  const toggleDone = async (t) => {
    const next = t.status === 'done' ? 'open' : 'done';
    setTasks((prev) => prev.map((x) => (x.id === t.id ? { ...x, status: next } : x)));
    try {
      await updateTask(t.id, { status: next });
      if (next === 'done' && t.recurrence) load();
    } catch (err) {
      console.error('Failed to update task:', err);
      setError('Could not update the task.');
      load();
    }
  };

  const renderTask = (t) => {
    const stake = t.status === 'open' ? taskStake(t, today) : null;
    const d = t.dueDate ? daysBetween(today, t.dueDate) : null;
    return (
      <li key={t.id} className={`agt__item ${t.status === 'done' ? 'agt__item--done' : ''}`}>
        <input type="checkbox" checked={t.status === 'done'} disabled={!canWrite} onChange={() => toggleDone(t)} aria-label="Done" />
        <div className="agt__body">
          <div className="agt__row">
            <span className={`agt__prio agt__prio--${t.priority}`} />
            <Link to={`/dashboard/tasks?task=${t.id}`} className="agt__title">{t.title}</Link>
            <span className="agt__type">{TYPE_LABELS[t.taskType] || t.taskType}</span>
            {t.startedAt && t.status === 'open' && <span className="agt__type agt__type--progress">In progress</span>}
          </div>
          {stake && <p className={`agt__stake agt__stake--${stake.level}`}>{stake.text}</p>}
          <div className="agt__meta">
            {t.dueDate && (
              <span className={t.status === 'open' && d < 0 ? 'agt__overdue' : ''}>
                {t.status === 'open' && d < 0 ? `${-d} day${d === -1 ? '' : 's'} overdue` : `Due ${t.dueDate}`}
              </span>
            )}
            <span>{nameOf(t.assigneeEmail || t.createdBy)}</span>
            {t.checklist.length > 0 && <span>Checklist {t.checklist.filter((c) => c.done).length}/{t.checklist.length}</span>}
            {t.commentCount > 0 && <span>{t.commentCount} comment{t.commentCount === 1 ? '' : 's'}</span>}
          </div>
        </div>
      </li>
    );
  };

  return (
    <div className="agt">
      <div className="agrd__content-header">
        <h3 className="agrd__content-title">Tasks</h3>
        {canWrite && (
          <button type="button" className="agrd__btn-primary" onClick={() => { setAdding((v) => !v); setError(''); }}>
            {adding ? 'Cancel' : '+ Add task'}
          </button>
        )}
      </div>
      <p className="agrd__renewal-hint">
        Everything to do on this agreement: tasks people added, and the ones created automatically for reviews,
        approvals, signatures and obligations. Open a task to see its checklist and comments.
      </p>

      {adding && (
        <form className="agt__form" onSubmit={handleAdd}>
          <datalist id="agt-users">
            {users.map((u) => <option key={u.email} value={u.email.toLowerCase()}>{`${u.firstName || ''} ${u.lastName || ''}`.trim()}</option>)}
          </datalist>
          <div className="agrd__field">
            <label className="agrd__label" htmlFor="agt-title">What needs to be done</label>
            <input id="agt-title" className="agrd__input" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} autoFocus />
          </div>
          <div className="agt__grid">
            <div className="agrd__field">
              <label className="agrd__label" htmlFor="agt-due">Due date</label>
              <input id="agt-due" type="date" className="agrd__input" value={form.dueDate} onChange={(e) => setForm({ ...form, dueDate: e.target.value })} />
            </div>
            <div className="agrd__field">
              <label className="agrd__label" htmlFor="agt-who">Assignee</label>
              <input id="agt-who" className="agrd__input" list="agt-users" placeholder="Empty = you" value={form.assigneeEmail} onChange={(e) => setForm({ ...form, assigneeEmail: e.target.value })} />
            </div>
            <div className="agrd__field">
              <label className="agrd__label" htmlFor="agt-type">Type</label>
              <select id="agt-type" className="agrd__input" value={form.taskType} onChange={(e) => setForm({ ...form, taskType: e.target.value })}>
                {TASK_TYPES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
              </select>
            </div>
            <div className="agrd__field">
              <label className="agrd__label" htmlFor="agt-prio">Priority</label>
              <select id="agt-prio" className="agrd__input" value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })}>
                {PRIORITIES.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
              </select>
            </div>
          </div>
          <div className="agt__actions">
            <button type="submit" className="agrd__btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Create task'}</button>
          </div>
        </form>
      )}

      {error && <p className="agrd__error">{error}</p>}
      {loading && <p className="agt__empty">Loading…</p>}
      {!loading && open.length === 0 && <p className="agt__empty">No open tasks on this agreement.</p>}
      {open.length > 0 && <ul className="agt__list">{open.map(renderTask)}</ul>}

      {done.length > 0 && (
        <>
          <button type="button" className="agt__toggle" onClick={() => setShowDone((v) => !v)}>
            {showDone ? 'Hide' : 'Show'} {done.length} done
          </button>
          {showDone && <ul className="agt__list">{done.map(renderTask)}</ul>}
        </>
      )}
    </div>
  );
}
