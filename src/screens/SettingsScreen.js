import { useEffect, useState } from 'react';
import { useConfirm } from '../components/ConfirmProvider';
import {
  getSignatureUsageThisMonth,
  listAgreements,
  listAccounts,
  listTemplates,
  listClauseLibrary,
  listPlaybooks,
  createPlaybook,
  updatePlaybook,
  deletePlaybook,
  getReminderSettings,
  updateReminderSettings,
  listAuditLog,
  SIGNATURES_INCLUDED_PER_USER,
  SIGNATURE_OVERAGE_PRICE,
} from '../supabase';
import { indexObject } from '../embeddingsApi';
import AskELabel from '../components/AskELabel';
import { useAuth } from '../AuthContext';
import './SettingsScreen.css';
import { AGENT_ACTIONS } from '../aiFeatures';

const EMPTY_PLAYBOOK = { title: '', body: '', obligations: '', reviewCriteria: '', screeningCriteria: '', approvalRules: '', permittedActions: null };

// Sequential, not parallel — Voyage throttles accounts with no payment
// method on file to 3 requests/minute, and firing several at once just
// burns through that budget instantly. The edge function itself retries
// on 429 too, but avoiding the burst in the first place is better.
const REINDEX_CONCURRENCY = 1;

const AUDIT_ACTION_LABELS = {
  created: 'Created',
  updated: 'Updated',
  deleted: 'Deleted',
  viewed: 'Viewed',
  status_changed: 'Status changed',
  sent_for_signature: 'Sent for signature',
  marked_signed_manually: 'Marked as signed manually',
  signed: 'Signed',
  sent_for_approval: 'Sent for approval',
  sent_for_review: 'Sent for review',
  document_added: 'Document added',
  document_removed: 'Document removed',
  sent_to_salesforce: 'Sent to Salesforce',
  synced_to_salesforce: 'Synced to Salesforce',
  salesforce_account_sync: 'Salesforce account sync',
  profile_changed: 'Profile changed',
  user_created: 'User created',
};

const AUDIT_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'changes', label: 'Changes' },
  { id: 'views', label: 'Views' },
];

// One readable line describing what an entry did, built from its stored details.
function formatAuditDetails(entry) {
  const d = entry.details || {};
  const show = (v) => (v === undefined || v === null || v === '' ? '(empty)' : String(v));
  const changes = Array.isArray(d.changes)
    ? d.changes.map((c) => (c.edited ? `${c.field} edited` : `${c.field}: ${show(c.from)} \u2192 ${show(c.to)}`))
    : [];
  let lead = '';
  switch (entry.action) {
    case 'status_changed':
      lead = d.status ? `Status: ${show(d.from)} \u2192 ${d.status}` : '';
      break;
    case 'profile_changed':
      lead = `Profile: ${show(d.from)} \u2192 ${show(d.to)}`;
      break;
    case 'user_created':
      lead = d.profile ? `Profile: ${d.profile}` : '';
      break;
    case 'sent_for_review':
      lead = d.reviewerEmail ? `To: ${d.reviewerEmail}` : '';
      break;
    case 'sent_for_approval':
      lead = d.approverEmail ? `To: ${d.approverEmail}` : '';
      break;
    case 'document_added':
    case 'document_removed':
      lead = d.name || '';
      break;
    case 'sent_to_salesforce':
      lead = [d.document, d.outcome && `(${d.outcome})`].filter(Boolean).join(' ');
      break;
    case 'synced_to_salesforce':
      lead = `Contract ${d.action || 'synced'}, status ${d.sfStatus || '-'}, ${d.documents || 0} document(s) sent`;
      break;
    case 'salesforce_account_sync':
      lead = `${d.created || 0} new, ${d.updated || 0} updated`;
      break;
    default:
      break;
  }
  return [lead, ...changes].filter(Boolean).join('; ');
}

function formatAuditAction(action) {
  return AUDIT_ACTION_LABELS[action] || action;
}

const SETTINGS_SECTIONS = [
  { id: 'usage', label: 'Usage', desc: 'Signatures this month', icon: <svg viewBox="0 0 24 24" fill="none"><path d="M4 19h16" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"/><path d="M6 15.5l8.8-8.8a1.8 1.8 0 0 1 2.5 2.5L8.5 18H6v-2.5z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round"/></svg> },
  { id: 'reminders', label: 'Reminders', desc: 'Expiry emails', icon: <svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="13" r="7.5" stroke="currentColor" strokeWidth="1.7"/><path d="M12 9v4l2.5 2" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"/><path d="M5 4.5L3 6.5M19 4.5l2 2" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"/></svg>, adminOnly: true },
  { id: 'playbooks', label: 'Playbooks', desc: 'Rules the AI follows', icon: <svg viewBox="0 0 24 24" fill="none"><path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5v-15z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round"/><path d="M5 19.5A1.5 1.5 0 0 0 6.5 21H19v-3" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round"/><path d="M9 8h6M9 11.5h4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"/></svg> },
  { id: 'search', label: 'Search index', desc: 'Search by meaning', icon: <svg viewBox="0 0 24 24" fill="none"><circle cx="11" cy="11" r="6.5" stroke="currentColor" strokeWidth="1.7"/><path d="M16 16l4 4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"/></svg>, adminOnly: true },
  { id: 'audit', label: 'Audit log', desc: 'Who did what', icon: <svg viewBox="0 0 24 24" fill="none"><rect x="5" y="3.5" width="14" height="17" rx="2" stroke="currentColor" strokeWidth="1.7"/><path d="M9 8h6M9 12h6M9 16h3.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"/></svg>, adminOnly: true },
];

function SettingsScreen() {
  const confirm = useConfirm();
  const { isAdmin } = useAuth();
  const [section, setSection] = useState('usage');
  const [auditSearch, setAuditSearch] = useState('');
  const [usage, setUsage] = useState(null);
  const [loading, setLoading] = useState(true);

  const [reindexing, setReindexing] = useState(false);
  const [reindexDone, setReindexDone] = useState(0);
  const [reindexTotal, setReindexTotal] = useState(0);
  const [reindexFailed, setReindexFailed] = useState(0);
  const [reindexFinished, setReindexFinished] = useState(false);

  const [playbooks, setPlaybooks] = useState([]);
  const [loadingPlaybooks, setLoadingPlaybooks] = useState(true);
  const [editingPlaybookId, setEditingPlaybookId] = useState(null); // null | 'new' | an id
  const [playbookForm, setPlaybookForm] = useState(EMPTY_PLAYBOOK);
  const [savingPlaybook, setSavingPlaybook] = useState(false);
  const [playbookError, setPlaybookError] = useState('');

  const loadPlaybooks = async () => {
    setLoadingPlaybooks(true);
    try {
      setPlaybooks(await listPlaybooks());
    } catch (err) {
      console.error('Failed to load playbooks:', err);
    } finally {
      setLoadingPlaybooks(false);
    }
  };

  const [reminderDays, setReminderDays] = useState([]);
  const [loadingReminderDays, setLoadingReminderDays] = useState(true);
  const [newReminderDay, setNewReminderDay] = useState('');
  const [savingReminderDays, setSavingReminderDays] = useState(false);
  const [reminderDaysSaved, setReminderDaysSaved] = useState(false);

  const loadReminderDays = async () => {
    setLoadingReminderDays(true);
    try {
      setReminderDays(await getReminderSettings());
    } catch (err) {
      console.error('Failed to load reminder settings:', err);
    } finally {
      setLoadingReminderDays(false);
    }
  };

  const [auditLog, setAuditLog] = useState([]);
  const [loadingAuditLog, setLoadingAuditLog] = useState(true);
  const [auditLogError, setAuditLogError] = useState('');
  const [auditFilter, setAuditFilter] = useState('all');

  const loadAuditLog = async () => {
    setLoadingAuditLog(true);
    setAuditLogError('');
    try {
      setAuditLog(await listAuditLog());
    } catch (err) {
      console.error('Failed to load audit log:', err);
      setAuditLogError(`Could not load the audit log.${err?.message ? ` (${err.message})` : ''}`);
    } finally {
      setLoadingAuditLog(false);
    }
  };

  useEffect(() => {
    const load = async () => {
      setLoading(true);
      try {
        setUsage(await getSignatureUsageThisMonth());
      } catch (err) {
        console.error('Failed to load signature usage:', err);
      } finally {
        setLoading(false);
      }
    };
    load();
    loadPlaybooks();
    loadReminderDays();
    loadAuditLog();
  }, []);

  const visibleAuditLog = auditLog.filter((e) =>
    auditFilter === 'changes' ? e.action !== 'viewed' : auditFilter === 'views' ? e.action === 'viewed' : true,
  );

  const handleExportAuditLog = () => {
    const header = ['Date', 'Actor', 'Action', 'Object type', 'Object', 'Details', 'Raw details'];
    const rows = auditLog.map((e) => [
      e.createdAt ? new Date(e.createdAt).toISOString() : '',
      e.actorEmail || '',
      e.action,
      e.objectType,
      e.objectLabel || '',
      formatAuditDetails(e),
      JSON.stringify(e.details || {}),
    ]);
    const escapeCell = (cell) => `"${String(cell).replace(/"/g, '""')}"`;
    const csv = [header, ...rows].map((row) => row.map(escapeCell).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `audit-log-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleAddReminderDay = () => {
    const value = parseInt(newReminderDay, 10);
    if (!Number.isFinite(value) || value <= 0 || reminderDays.includes(value)) return;
    setReminderDays((prev) => [...prev, value].sort((a, b) => b - a));
    setNewReminderDay('');
    setReminderDaysSaved(false);
  };

  const handleRemoveReminderDay = (value) => {
    setReminderDays((prev) => prev.filter((d) => d !== value));
    setReminderDaysSaved(false);
  };

  const handleSaveReminderDays = async () => {
    setSavingReminderDays(true);
    setReminderDaysSaved(false);
    try {
      await updateReminderSettings(reminderDays);
      setReminderDaysSaved(true);
    } catch (err) {
      console.error('Failed to save reminder settings:', err);
      alert('Could not save reminder settings. Please try again.');
    } finally {
      setSavingReminderDays(false);
    }
  };

  const handleStartNewPlaybook = () => {
    setEditingPlaybookId('new');
    setPlaybookForm(EMPTY_PLAYBOOK);
    setPlaybookError('');
  };

  const handleStartEditPlaybook = (pb) => {
    setEditingPlaybookId(pb.id);
    setPlaybookForm({
      title: pb.title,
      body: pb.body,
      obligations: pb.obligations,
      reviewCriteria: pb.reviewCriteria,
      screeningCriteria: pb.screeningCriteria,
      approvalRules: pb.approvalRules,
      permittedActions: pb.permittedActions,
    });
    setPlaybookError('');
  };

  const handleCancelPlaybookEdit = () => {
    setEditingPlaybookId(null);
    setPlaybookForm(EMPTY_PLAYBOOK);
    setPlaybookError('');
  };

  const handleSavePlaybook = async (e) => {
    e.preventDefault();
    if (!playbookForm.title.trim() || !playbookForm.body.trim()) return;
    setSavingPlaybook(true);
    setPlaybookError('');
    try {
      if (editingPlaybookId === 'new') {
        await createPlaybook(playbookForm);
      } else {
        await updatePlaybook(editingPlaybookId, playbookForm);
      }
      setEditingPlaybookId(null);
      setPlaybookForm(EMPTY_PLAYBOOK);
      await loadPlaybooks();
    } catch (err) {
      console.error('Failed to save playbook:', err);
      setPlaybookError('Could not save the playbook. Please try again.');
    } finally {
      setSavingPlaybook(false);
    }
  };

  const handleDeletePlaybook = async (id) => {
    if (!(await confirm({ title: 'Delete playbook', message: "Accounts this playbook is assigned to will lose it too. This can't be undone.", confirmLabel: 'Delete', danger: true }))) return;
    try {
      await deletePlaybook(id);
      setPlaybooks((prev) => prev.filter((p) => p.id !== id));
    } catch (err) {
      console.error('Failed to delete playbook:', err);
      alert('Could not delete the playbook. Please try again.');
    }
  };

  const pct = usage && usage.included > 0 ? Math.min(100, Math.round((usage.used / usage.included) * 100)) : 0;

  const handleReindexAll = async () => {
    setReindexing(true);
    setReindexFinished(false);
    setReindexDone(0);
    setReindexFailed(0);
    try {
      const [agreements, accounts, templates, clauses] = await Promise.all([
        listAgreements(),
        listAccounts(),
        listTemplates(),
        listClauseLibrary(),
      ]);
      const items = [
        ...agreements.map((a) => ({ objectType: 'agreement', id: a.id, label: a.title })),
        ...accounts.map((a) => ({ objectType: 'account', id: a.id, label: a.name })),
        ...templates.map((t) => ({ objectType: 'template', id: t.id, label: t.name })),
        ...clauses.map((c) => ({ objectType: 'clause', id: c.id, label: c.title })),
      ];
      setReindexTotal(items.length);

      let cursor = 0;
      const worker = async () => {
        while (cursor < items.length) {
          const item = items[cursor];
          cursor += 1;
          try {
            await indexObject(item.objectType, item.id);
          } catch (err) {
            console.warn(`Failed to index "${item.label}":`, err);
            setReindexFailed((prev) => prev + 1);
          } finally {
            setReindexDone((prev) => prev + 1);
          }
        }
      };

      await Promise.all(Array.from({ length: REINDEX_CONCURRENCY }, worker));
      setReindexFinished(true);
    } catch (err) {
      console.error('Reindex failed:', err);
    } finally {
      setReindexing(false);
    }
  };

  const playbookTags = (pb) =>
    [
      pb.obligations && 'Obligations',
      pb.reviewCriteria && 'Review criteria',
      pb.screeningCriteria && 'Screening',
      pb.approvalRules && 'Approval rules',
      pb.permittedActions && 'AI limited',
    ].filter(Boolean);

  const auditQuery = auditSearch.trim().toLowerCase();
  const searchedAuditLog = auditQuery
    ? visibleAuditLog.filter((e) =>
        `${e.actorEmail || ''} ${formatAuditAction(e.action)} ${e.objectLabel || e.objectType} ${formatAuditDetails(e)}`
          .toLowerCase()
          .includes(auditQuery),
      )
    : visibleAuditLog;

  const sections = SETTINGS_SECTIONS.filter((sec) => !sec.adminOnly || isAdmin);
  const current = sections.find((sec) => sec.id === section) || sections[0];

  return (
    <div className="settings">
      <header className="settings__header">
        <h2 className="settings__title">Settings</h2>
        <p className="settings__subtitle">How your organization uses EsoVia: usage, reminders, playbooks, search and the audit trail.</p>
      </header>

      <div className="settings__layout">
        <nav className="settings__nav" aria-label="Settings sections">
          {sections.map((sec) => (
            <button
              key={sec.id}
              type="button"
              className={`settings__nav-item ${current.id === sec.id ? 'settings__nav-item--active' : ''}`}
              onClick={() => setSection(sec.id)}
            >
              <span className="settings__nav-icon" aria-hidden="true">{sec.icon}</span>
              <span className="settings__nav-text">
                <span className="settings__nav-label">{sec.id === 'search' ? <><AskELabel /> search</> : sec.label}</span>
                <span className="settings__nav-desc">{sec.desc}</span>
              </span>
            </button>
          ))}
        </nav>

        <div className="settings__content">
          {current.id === 'usage' && (
            <section className="settings__card">
              <div className="settings__card-header">
                <div>
                  <h3 className="settings__card-title">Signature usage</h3>
                  <p className="settings__card-hint">
                    This month. {SIGNATURES_INCLUDED_PER_USER} signatures are included per active user each month.
                  </p>
                </div>
                {usage && (
                  <span className={`settings__pill ${usage.over > 0 ? 'settings__pill--danger' : 'settings__pill--ok'}`}>
                    {usage.over > 0 ? 'Over quota' : 'Within quota'}
                  </span>
                )}
              </div>

              {loading ? (
                <p className="settings__loading">Loading…</p>
              ) : usage ? (
                <>
                  <div className="settings__usage-stats">
                    <div className="settings__usage-stat">
                      <span className="settings__usage-stat-label">Used</span>
                      <span className="settings__usage-stat-value">{usage.used}</span>
                    </div>
                    <div className="settings__usage-stat">
                      <span className="settings__usage-stat-label">Included</span>
                      <span className="settings__usage-stat-value">{usage.included}</span>
                      <span className="settings__usage-stat-sub">{usage.activeUsers} active user{usage.activeUsers === 1 ? '' : 's'}</span>
                    </div>
                    <div className="settings__usage-stat">
                      <span className="settings__usage-stat-label">Over quota</span>
                      <span className={`settings__usage-stat-value ${usage.over > 0 ? 'settings__usage-stat-value--over' : ''}`}>{usage.over}</span>
                      {usage.over > 0 && <span className="settings__usage-stat-sub">≈ €{usage.overageCost} extra</span>}
                    </div>
                  </div>
                  <div className="settings__usage-meter">
                    <div className="settings__usage-bar-track">
                      <div
                        className={`settings__usage-bar-fill ${usage.over > 0 ? 'settings__usage-bar-fill--over' : ''}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <span className="settings__usage-pct">{pct}%</span>
                  </div>
                  {usage.over > 0 && (
                    <p className="settings__overage-note">
                      {usage.over} signature{usage.over === 1 ? '' : 's'} over quota this month, at €{SIGNATURE_OVERAGE_PRICE} each.
                      Estimated extra charge: <strong>€{usage.overageCost}</strong>.
                    </p>
                  )}
                </>
              ) : (
                <p className="settings__loading">Could not load usage data.</p>
              )}
            </section>
          )}

          {current.id === 'reminders' && (
            <section className="settings__card">
              <div className="settings__card-header">
                <div>
                  <h3 className="settings__card-title">Expiration reminders</h3>
                  <p className="settings__card-hint">
                    How many days before an Activated agreement ends its creator gets an email. Runs once a day; each
                    reminder is sent only once per agreement.
                  </p>
                </div>
              </div>

              {loadingReminderDays ? (
                <p className="settings__loading">Loading…</p>
              ) : (
                <>
                  <div className="settings__timeline">
                    <div className="settings__timeline-line" />
                    {reminderDays.map((d) => {
                      const max = Math.max(...reminderDays, 30);
                      return (
                        <span key={d} className="settings__timeline-dot" style={{ left: `${100 - (d / max) * 92}%` }} title={`${d} days before`} />
                      );
                    })}
                    <span className="settings__timeline-end">End date</span>
                  </div>

                  <div className="settings__reminder-days">
                    {reminderDays.length === 0 ? (
                      <span className="settings__card-hint">No reminders set, so agreements get no expiry emails.</span>
                    ) : (
                      reminderDays.map((d) => (
                        <span key={d} className="settings__reminder-chip">
                          {d} day{d === 1 ? '' : 's'} before
                          <button
                            type="button"
                            className="settings__reminder-chip-remove"
                            onClick={() => handleRemoveReminderDay(d)}
                            aria-label={`Remove ${d}-day reminder`}
                          >
                            ✕
                          </button>
                        </span>
                      ))
                    )}
                  </div>

                  <div className="settings__reminder-add">
                    <span className="settings__field-label">Add a reminder</span>
                    <div className="settings__reminder-add-row">
                      <div className="settings__number-input">
                        <input
                          type="number"
                          min="1"
                          className="settings__input"
                          placeholder="60"
                          value={newReminderDay}
                          onChange={(e) => setNewReminderDay(e.target.value)}
                          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAddReminderDay(); } }}
                        />
                        <span>days before</span>
                      </div>
                      <button type="button" className="settings__btn settings__btn--secondary" onClick={handleAddReminderDay}>
                        Add
                      </button>
                    </div>
                    <div className="settings__presets">
                      {[90, 60, 30, 14, 7].filter((d) => !reminderDays.includes(d)).map((d) => (
                        <button
                          key={d}
                          type="button"
                          className="settings__preset"
                          onClick={() => {
                            setReminderDays((prev) => [...prev, d].sort((a, b) => b - a));
                            setReminderDaysSaved(false);
                          }}
                        >
                          + {d} days
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="settings__card-footer">
                    {reminderDaysSaved && <span className="settings__saved">✓ Saved</span>}
                    <button type="button" className="settings__btn" onClick={handleSaveReminderDays} disabled={savingReminderDays}>
                      {savingReminderDays ? 'Saving…' : 'Save reminders'}
                    </button>
                  </div>
                </>
              )}
            </section>
          )}

          {current.id === 'search' && (
            <section className="settings__card">
              <div className="settings__card-header">
                <div>
                  <h3 className="settings__card-title"><AskELabel /> search index</h3>
                  <p className="settings__card-hint">
                    Powers search by meaning in <AskELabel />, across agreements, accounts, templates and clauses. New and
                    edited records are indexed on their own; reindex everything at once only when needed, for example
                    before a demo.
                  </p>
                </div>
              </div>

              <div className="settings__index-box">
                {reindexing ? (
                  <>
                    <div className="settings__usage-meter">
                      <div className="settings__usage-bar-track">
                        <div
                          className="settings__usage-bar-fill"
                          style={{ width: `${reindexTotal > 0 ? Math.round((reindexDone / reindexTotal) * 100) : 0}%` }}
                        />
                      </div>
                      <span className="settings__usage-pct">{reindexDone}/{reindexTotal}</span>
                    </div>
                    <p className="settings__card-hint">
                      Indexing one record at a time{reindexFailed > 0 ? ` (${reindexFailed} failed)` : ''}. You can keep working.
                    </p>
                  </>
                ) : reindexFinished ? (
                  <p className={reindexFailed > 0 ? 'settings__overage-note' : 'settings__success-note'}>
                    Done: indexed {reindexDone - reindexFailed} of {reindexTotal} record{reindexTotal === 1 ? '' : 's'}
                    {reindexFailed > 0 ? `, ${reindexFailed} failed (details in the browser console).` : '.'}
                  </p>
                ) : (
                  <p className="settings__card-hint">The index is kept up to date automatically.</p>
                )}
                <button type="button" className="settings__btn" onClick={handleReindexAll} disabled={reindexing}>
                  {reindexing ? 'Indexing…' : 'Reindex everything'}
                </button>
              </div>
            </section>
          )}

          {current.id === 'playbooks' && (
            <section className="settings__card">
              <div className="settings__card-header">
                <div>
                  <h3 className="settings__card-title">Playbooks</h3>
                  <p className="settings__card-hint">
                    Your organization's rules. Assign them to accounts from the account's Playbook tab; drafting, AI
                    review, screening, obligations and approvals then follow them.
                  </p>
                </div>
                {editingPlaybookId === null && (
                  <button type="button" className="settings__btn" onClick={handleStartNewPlaybook}>
                    + New playbook
                  </button>
                )}
              </div>

              {editingPlaybookId !== null && (
                <form className="settings__playbook-form" onSubmit={handleSavePlaybook}>
                  <h4 className="settings__form-title">{editingPlaybookId === 'new' ? 'New playbook' : 'Edit playbook'}</h4>
                  {playbookError && <p className="settings__overage-note">{playbookError}</p>}

                  <label className="settings__field">
                    <span className="settings__field-label">Name</span>
                    <input
                      type="text"
                      className="settings__input"
                      placeholder="e.g. Procurement rules"
                      value={playbookForm.title}
                      onChange={(e) => setPlaybookForm((f) => ({ ...f, title: e.target.value }))}
                      required
                    />
                  </label>

                  <label className="settings__field">
                    <span className="settings__field-label">Rules</span>
                    <span className="settings__field-sub">The positions your agreements must respect. One per line.</span>
                    <textarea
                      className="settings__input settings__textarea"
                      value={playbookForm.body}
                      onChange={(e) => setPlaybookForm((f) => ({ ...f, body: e.target.value }))}
                      placeholder={'- Payment terms must not exceed Net 60\n- Liability cap must be at least 1x annual fees\n- Governing law must be Romanian law'}
                      rows={7}
                      required
                    />
                  </label>

                  <div className="settings__form-grid">
                    <label className="settings__field">
                      <span className="settings__field-label">Obligations to track</span>
                      <span className="settings__field-sub">What to follow up. Used by drafting, review and the obligations finder.</span>
                      <textarea
                        className="settings__input settings__textarea"
                        value={playbookForm.obligations}
                        onChange={(e) => setPlaybookForm((f) => ({ ...f, obligations: e.target.value }))}
                        placeholder={'- Quarterly service report from the supplier\n- Annual insurance certificate'}
                        rows={4}
                      />
                    </label>
                    <label className="settings__field">
                      <span className="settings__field-label">Review criteria</span>
                      <span className="settings__field-sub">What AI review checks, on top of the rules.</span>
                      <textarea
                        className="settings__input settings__textarea"
                        value={playbookForm.reviewCriteria}
                        onChange={(e) => setPlaybookForm((f) => ({ ...f, reviewCriteria: e.target.value }))}
                        placeholder={'- Flag any unlimited liability\n- Flag auto-renewal longer than 12 months'}
                        rows={4}
                      />
                    </label>
                    <label className="settings__field">
                      <span className="settings__field-label">Screening criteria</span>
                      <span className="settings__field-sub">What account screening checks. Empty = default criteria.</span>
                      <textarea
                        className="settings__input settings__textarea"
                        value={playbookForm.screeningCriteria}
                        onChange={(e) => setPlaybookForm((f) => ({ ...f, screeningCriteria: e.target.value }))}
                        placeholder={'- Tax registration number on file\n- No agreement past its notice deadline'}
                        rows={4}
                      />
                    </label>
                    <label className="settings__field">
                      <span className="settings__field-label">Approval rules</span>
                      <span className="settings__field-sub">Who approves and when. The approval form proposes the chain from these.</span>
                      <textarea
                        className="settings__input settings__textarea"
                        value={playbookForm.approvalRules}
                        onChange={(e) => setPlaybookForm((f) => ({ ...f, approvalRules: e.target.value }))}
                        placeholder={'- Every agreement: the Legal Manager\n- Over 50,000 EUR: also the CFO, last'}
                        rows={4}
                      />
                    </label>
                  </div>

                  <div className="settings__field">
                    <span className="settings__field-label">Allowed AI actions</span>
                    <span className="settings__field-sub">
                      On the accounts this playbook is assigned to. Untick an action to block it; when several playbooks
                      apply, the strictest wins.
                    </span>
                    <div className="settings__toggles">
                      {AGENT_ACTIONS.map((a) => {
                        const allowed = !playbookForm.permittedActions || playbookForm.permittedActions.includes(a.key);
                        return (
                          <label key={a.key} className={`settings__toggle ${allowed ? 'settings__toggle--on' : ''}`}>
                            <input
                              type="checkbox"
                              checked={allowed}
                              onChange={(e) =>
                                setPlaybookForm((f) => {
                                  const current = f.permittedActions || AGENT_ACTIONS.map((x) => x.key);
                                  const next = e.target.checked ? [...new Set([...current, a.key])] : current.filter((k) => k !== a.key);
                                  // Everything allowed is stored as null, so new actions are allowed by default.
                                  return { ...f, permittedActions: next.length === AGENT_ACTIONS.length ? null : next };
                                })
                              }
                            />
                            {a.label}
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  <div className="settings__card-footer">
                    <button type="button" className="settings__btn settings__btn--secondary" onClick={handleCancelPlaybookEdit}>
                      Cancel
                    </button>
                    <button type="submit" className="settings__btn" disabled={savingPlaybook}>
                      {savingPlaybook ? 'Saving…' : 'Save playbook'}
                    </button>
                  </div>
                </form>
              )}

              {loadingPlaybooks ? (
                <p className="settings__loading">Loading…</p>
              ) : playbooks.length === 0 && editingPlaybookId === null ? (
                <div className="settings__empty">
                  <p>No playbooks yet. Create one to give the AI your organization's rules.</p>
                </div>
              ) : (
                <div className="settings__playbook-list">
                  {playbooks.map((pb) => (
                    <article key={pb.id} className={`settings__playbook-card ${editingPlaybookId === pb.id ? 'settings__playbook-card--editing' : ''}`}>
                      <div className="settings__playbook-card-header">
                        <span className="settings__playbook-card-title">{pb.title}</span>
                        <div className="settings__playbook-card-actions">
                          <button type="button" className="settings__link" onClick={() => handleStartEditPlaybook(pb)}>Edit</button>
                          <button type="button" className="settings__link settings__link--danger" onClick={() => handleDeletePlaybook(pb.id)}>Delete</button>
                        </div>
                      </div>
                      <p className="settings__playbook-card-body">{pb.body}</p>
                      {playbookTags(pb).length > 0 && (
                        <div className="settings__tags">
                          {playbookTags(pb).map((t) => <span key={t} className="settings__tag">{t}</span>)}
                        </div>
                      )}
                    </article>
                  ))}
                </div>
              )}
            </section>
          )}

          {current.id === 'audit' && (
            <section className="settings__card">
              <div className="settings__card-header">
                <div>
                  <h3 className="settings__card-title">Audit log</h3>
                  <p className="settings__card-hint">
                    Who viewed, created, edited, sent or signed a record. Answers given through public approval and review
                    links are not tied to a signed-in user, so they are not listed here.
                  </p>
                </div>
                {auditLog.length > 0 && (
                  <button type="button" className="settings__btn settings__btn--secondary" onClick={handleExportAuditLog}>
                    Export CSV
                  </button>
                )}
              </div>

              {auditLogError && <p className="settings__overage-note">{auditLogError}</p>}

              {loadingAuditLog ? (
                <p className="settings__loading">Loading…</p>
              ) : auditLog.length === 0 ? (
                <p className="settings__card-hint">No activity logged yet.</p>
              ) : (
                <>
                  <div className="settings__audit-toolbar">
                    <div className="settings__segmented" role="group" aria-label="Filter the audit log">
                      {AUDIT_FILTERS.map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          className={`settings__segment ${auditFilter === f.id ? 'settings__segment--active' : ''}`}
                          onClick={() => setAuditFilter(f.id)}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>
                    <input
                      className="settings__input settings__audit-search"
                      placeholder="Search by person, action or record"
                      value={auditSearch}
                      onChange={(e) => setAuditSearch(e.target.value)}
                    />
                  </div>
                  <div className="settings__audit-table-wrap">
                    <table className="settings__audit-table">
                      <thead>
                        <tr>
                          <th>Date</th>
                          <th>Who</th>
                          <th>Action</th>
                          <th>Record</th>
                          <th>Details</th>
                        </tr>
                      </thead>
                      <tbody>
                        {searchedAuditLog.slice(0, 100).map((e) => (
                          <tr key={e.id}>
                            <td className="settings__audit-date">{e.createdAt ? new Date(e.createdAt).toLocaleString() : ''}</td>
                            <td>{e.actorEmail || '-'}</td>
                            <td>
                              <span className={`settings__audit-action settings__audit-action--${e.action === 'viewed' ? 'view' : e.action === 'deleted' ? 'delete' : 'change'}`}>
                                {formatAuditAction(e.action)}
                              </span>
                            </td>
                            <td className="settings__audit-object">{e.objectLabel || e.objectType}</td>
                            <td className="settings__audit-details" title={formatAuditDetails(e)}>{formatAuditDetails(e)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {searchedAuditLog.length === 0 && <p className="settings__card-hint">Nothing matches.</p>}
                  {searchedAuditLog.length > 100 && (
                    <p className="settings__card-hint">Showing the 100 most recent. Export CSV for the full list.</p>
                  )}
                </>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

export default SettingsScreen;
