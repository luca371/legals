import { useEffect, useState } from 'react';
import { useConfirm } from './ConfirmProvider';
import { TASK_TYPES } from '../aiFeatures';
import { listAutomationRules, saveAutomationRule, deleteAutomationRule, getBuiltInFieldConfigs, listUsers } from '../supabase';
import '../components/AiFeaturesPanel.css';
import '../screens/AdminObjects.css';
import './AutomationPanel.css';

const DEFAULT_STATUSES = ['Draft', 'Generated', 'Import offline', 'In review', 'Reviewed', 'In approval', 'Approved', 'Pending signatures', 'Signed', 'Activated'];
const TYPE_LABELS = Object.fromEntries(TASK_TYPES.map((t) => [t.key, t.label]));
const st = { stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' };
const BUILT_INS = [
  {
    title: 'Obligations become tasks',
    text: 'When an agreement is activated, each open obligation with a due date becomes a task.',
    icon: <svg viewBox="0 0 24 24" fill="none"><rect x="4.5" y="3.5" width="15" height="17" rx="2" {...st} /><path d="M8 9l1.5 1.5L12 8M8 15l1.5 1.5L12 14" {...st} /></svg>,
  },
  {
    title: 'Recurring obligations roll forward',
    text: 'When a weekly, monthly, quarterly or yearly obligation is done, the next one is created with its task.',
    icon: <svg viewBox="0 0 24 24" fill="none"><path d="M20 12a8 8 0 1 1-2.3-5.7" {...st} /><path d="M20 4v4h-4" {...st} /></svg>,
  },
  {
    title: 'Follow-ups close themselves',
    text: "Sending for review, approval or signature creates a task for the agreement's creator; it closes when the step is complete.",
    icon: <svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="8.5" {...st} /><path d="M8.5 12.2l2.4 2.4 4.6-4.8" {...st} /></svg>,
  },
  {
    title: 'People hear about it',
    text: 'Answers to reviews and approvals, signed agreements, task comments and assigned tasks appear in notifications.',
    icon: <svg viewBox="0 0 24 24" fill="none"><path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15z" {...st} /><path d="M10 20.5a2 2 0 0 0 4 0" {...st} /></svg>,
  },
];

const EMPTY = { name: '', triggerStatus: 'Activated', taskTitle: '', taskType: 'other', dueInDays: '', assignee: 'creator', enabled: true };

// Built-in automations (always on) plus the organization's own rules:
// "when an agreement's status becomes X, create task Y".
function AutomationPanel() {
  const confirm = useConfirm();
  const [rules, setRules] = useState([]);
  const [statuses, setStatuses] = useState(DEFAULT_STATUSES);
  const [form, setForm] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [users, setUsers] = useState([]);

  const load = async () => {
    try {
      setRules(await listAutomationRules());
    } catch (err) {
      console.error('Failed to load rules:', err);
      setError('Could not load the automation rules.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    listUsers()
      .then((rows) => setUsers(rows.filter((u) => u.isActive && !u.isDeleted && u.email)))
      .catch(() => {});
    getBuiltInFieldConfigs('agreement')
      .then((c) => { if (c?.status?.length) setStatuses(c.status); })
      .catch(() => {});
  }, []);

  const handleSave = async (e) => {
    e.preventDefault();
    if (!form.taskTitle.trim()) {
      setError('Give the task a title.');
      return;
    }
    if (form.assignee !== 'creator' && !/^\S+@\S+\.\S+$/.test(form.assignee.trim())) {
      setError('The assignee must be "creator" or an email address.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await saveAutomationRule(form);
      setForm(null);
      await load();
    } catch (err) {
      console.error('Failed to save rule:', err);
      setError('Could not save the rule. Admin changes need a session verified with two-factor.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (rule) => {
    try {
      await saveAutomationRule({ ...rule, enabled: !rule.enabled });
      setRules((prev) => prev.map((r) => (r.id === rule.id ? { ...r, enabled: !r.enabled } : r)));
    } catch (err) {
      console.error('Failed to update rule:', err);
      setError('Could not update the rule.');
    }
  };

  const handleDelete = async (rule) => {
    if (!(await confirm({ title: 'Delete rule', message: `Delete "${rule.name || rule.taskTitle}"?`, confirmLabel: 'Delete', danger: true }))) return;
    try {
      await deleteAutomationRule(rule.id);
      setRules((prev) => prev.filter((r) => r.id !== rule.id));
    } catch (err) {
      console.error('Failed to delete rule:', err);
      setError('Could not delete the rule.');
    }
  };

  const ruleSentence = (r) => (
    <>
      {TYPE_LABELS[r.taskType] || r.taskType} task <strong>"{r.taskTitle}"</strong>
    </>
  );

  return (
    <div className="aut">
      <header className="aut__header">
        <div>
          <h2 className="aut__title">Automation</h2>
          <p className="aut__subtitle-text">
            What happens on its own as agreements move through their lifecycle, and the rules your organization adds.
          </p>
        </div>
        {!form && (
          <button type="button" className="obj__btn" onClick={() => setForm({ ...EMPTY })}>
            <span aria-hidden="true">+</span> Add rule
          </button>
        )}
      </header>

      {error && <p className="aut__error">{error}</p>}

      {form && (
        <form className="aut__builder" onSubmit={handleSave}>
          <h3 className="aut__builder-title">{form.id ? 'Edit rule' : 'New rule'}</h3>
          <div className="aut__steps">
            <div className="aut__step">
              <span className="aut__step-tag aut__step-tag--when">When</span>
              <label className="aut__label">
                An agreement's status becomes
                <select className="aut__input" value={form.triggerStatus} onChange={(e) => setForm({ ...form, triggerStatus: e.target.value })}>
                  {statuses.map((st) => <option key={st} value={st}>{st}</option>)}
                </select>
              </label>
            </div>
            <span className="aut__arrow" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none"><path d="M5 12h14M13 6l6 6-6 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </span>
            <div className="aut__step aut__step--wide">
              <span className="aut__step-tag aut__step-tag--then">Then create a task</span>
              <div className="aut__step-grid">
                <label className="aut__label">
                  Type
                  <select className="aut__input" value={form.taskType} onChange={(e) => setForm({ ...form, taskType: e.target.value })}>
                    {TASK_TYPES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
                  </select>
                </label>
                <label className="aut__label aut__label--grow">
                  Title <span className="aut__hint">{'{title}'} = the agreement's title</span>
                  <input className="aut__input" value={form.taskTitle} onChange={(e) => setForm({ ...form, taskTitle: e.target.value })} placeholder="e.g. Archive the signed copy of {title}" />
                </label>
                <label className="aut__label">
                  Due after
                  <span className="aut__suffix">
                    <input type="number" min="0" className="aut__input" value={form.dueInDays ?? ''} onChange={(e) => setForm({ ...form, dueInDays: e.target.value })} placeholder="-" />
                    days
                  </span>
                </label>
                <label className="aut__label aut__label--grow">
                  Assign to
                  <input className="aut__input" list="aut-assignees" value={form.assignee} onChange={(e) => setForm({ ...form, assignee: e.target.value })} placeholder="creator, or an email" />
                  <datalist id="aut-assignees">
                    <option value="creator">The agreement's creator</option>
                    {users.map((u) => <option key={u.email} value={u.email.toLowerCase()}>{`${u.firstName || ''} ${u.lastName || ''}`.trim()}</option>)}
                  </datalist>
                </label>
              </div>
            </div>
          </div>
          <div className="aut__builder-foot">
            <label className="aut__label aut__label--inline">
              Name (optional)
              <input className="aut__input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Kickoff call" />
            </label>
            <div className="aut__actions">
              <button type="button" className="aut__btn-secondary" onClick={() => { setForm(null); setError(''); }}>Cancel</button>
              <button type="submit" className="obj__btn" disabled={saving}>{saving ? 'Saving…' : 'Save rule'}</button>
            </div>
          </div>
        </form>
      )}

      <section className="aut__section">
        <div className="aut__section-head">
          <h3 className="aut__section-title">Your rules</h3>
          <span className="aut__count">{rules.filter((r) => r.enabled).length} active</span>
        </div>
        {loading ? (
          <p className="admin__empty">Loading…</p>
        ) : rules.length === 0 ? (
          !form && (
            <button type="button" className="obj__empty" onClick={() => setForm({ ...EMPTY })}>
              <span className="obj__empty-plus" aria-hidden="true">+</span>
              <span className="obj__empty-title">No rules yet</span>
              <span className="obj__empty-text">For example: when an agreement is Activated, create a kickoff call task due in 2 days.</span>
            </button>
          )
        ) : (
          <ul className="aut__rules">
            {rules.map((r) => (
              <li key={r.id} className={`aut__rule ${r.enabled ? '' : 'aut__rule--off'}`}>
                <div className="aut__flow">
                  <span className="aut__pill aut__pill--when">
                    <span className="aut__pill-tag">When</span>
                    {r.triggerStatus}
                  </span>
                  <svg className="aut__flow-arrow" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
                  <span className="aut__pill aut__pill--then">
                    <span className="aut__pill-tag">Then</span>
                    {ruleSentence(r)}
                  </span>
                </div>
                <div className="aut__rule-meta">
                  {r.name && <strong>{r.name}</strong>}
                  <span>{r.dueInDays !== null && r.dueInDays !== undefined && r.dueInDays !== '' ? `Due after ${r.dueInDays} day${Number(r.dueInDays) === 1 ? '' : 's'}` : 'No due date'}</span>
                  <span>For {r.assignee === 'creator' ? "the agreement's creator" : r.assignee}</span>
                </div>
                <div className="aut__rule-actions">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={r.enabled}
                    className={`aif__switch ${r.enabled ? 'aif__switch--on' : ''}`}
                    onClick={() => handleToggle(r)}
                    aria-label={r.enabled ? 'Pause rule' : 'Resume rule'}
                    title={r.enabled ? 'Pause' : 'Resume'}
                  >
                    <span className="aif__knob" />
                  </button>
                  <button type="button" className="obj__btn-ghost" onClick={() => setForm({ ...r, dueInDays: r.dueInDays ?? '' })}>Edit</button>
                  <button type="button" className="obj__icon-btn obj__icon-btn--danger" onClick={() => handleDelete(r)} aria-label="Delete rule" title="Delete">
                    <svg viewBox="0 0 24 24" fill="none"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="aut__section">
        <div className="aut__section-head">
          <h3 className="aut__section-title">Always on</h3>
          <span className="aut__count aut__count--muted">Built in</span>
        </div>
        <div className="aut__builtins">
          {BUILT_INS.map((b) => (
            <div key={b.title} className="aut__builtin-card">
              <span className="aif__icon">{b.icon}</span>
              <div>
                <span className="aut__builtin-title">{b.title}</span>
                <span className="aut__builtin-text">{b.text}</span>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

export default AutomationPanel;
