import { useEffect, useState } from 'react';
import { useAuth } from '../AuthContext';
import { AI_FEATURES, featureOn } from '../aiFeatures';
import { getAiFeatures, updateAiFeatures, getCreditStatus, getAiUsage, getMonitoringSettings, saveMonitoringSettings } from '../supabase';
import './AiFeaturesPanel.css';

// Credits are built (supabase/sql/012_automation.sql) but not offered yet: no
// organization is charged until set_credits_enforced() is run for it. Turn this
// on to show the balance and the per-feature costs here.
const SHOW_CREDITS = false;


const svg = (paths) => (
  <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">{paths}</svg>
);
const st = { stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' };
const FEATURE_ICONS = {
  drafting: svg(<><path d="M6 3.5h8l4 4v13H6z" {...st} /><path d="M9 13.5l3-3 2 2-3 3-2.5.5z" {...st} /></>),
  review: svg(<><circle cx="11" cy="11" r="6" {...st} /><path d="M15.5 15.5L20 20M8.5 11l2 2 3-3.5" {...st} /></>),
  renewals: svg(<><path d="M20 12a8 8 0 1 1-2.3-5.7" {...st} /><path d="M20 4v4h-4" {...st} /></>),
  portfolio: svg(<><rect x="3.5" y="7" width="17" height="12.5" rx="2" {...st} /><path d="M9 7V5h6v2M3.5 12.5h17" {...st} /></>),
  obligations: svg(<><rect x="4.5" y="3.5" width="15" height="17" rx="2" {...st} /><path d="M8 9l1.5 1.5L12 8M8 15l1.5 1.5L12 14M14.5 9.5H16M14.5 15.5H16" {...st} /></>),
  screening: svg(<><path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z" {...st} /><path d="M9 12l2 2 4-4" {...st} /></>),
  ask_ai: svg(<><path d="M4.5 5.5h15v10h-8l-4 3.5v-3.5h-3z" {...st} /><path d="M9 10.5h6" {...st} /></>),
  monitoring: svg(<><rect x="3.5" y="5" width="17" height="15" rx="2" {...st} /><path d="M3.5 10h17M8 3v4M16 3v4M8 14.5h3" {...st} /></>),
  default: svg(<><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" {...st} /></>),
};

const FEATURE_LABELS = { ...Object.fromEntries(AI_FEATURES.map((f) => [f.key, f.label])), core: 'Core (field extraction, search)' };

// Admin > AI features: switch each AI feature on or off for the organization,
// and see the credit balance and the last 30 days of usage. Credits are added
// by the platform owner, not from here.
function AiFeaturesPanel() {
  const { setAiFeatures } = useAuth();
  const [features, setFeatures] = useState({});
  const [credits, setCredits] = useState(null);
  const [usage, setUsage] = useState([]);
  const [loading, setLoading] = useState(true);
  const [savingKey, setSavingKey] = useState('');
  const [error, setError] = useState('');
  const [monitoring, setMonitoring] = useState({ enabled: false, recipients: '' });
  const [savingMonitoring, setSavingMonitoring] = useState(false);
  const [monitoringSaved, setMonitoringSaved] = useState(false);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      getAiFeatures(),
      getCreditStatus().catch(() => null),
      getAiUsage(30).catch(() => []),
      getMonitoringSettings().catch(() => ({ enabled: false, recipients: '' })),
    ])
      .then(([f, c, u, m]) => {
        if (cancelled) return;
        setFeatures(f);
        setCredits(c);
        setUsage(u);
        setMonitoring(m);
      })
      .catch((err) => {
        console.error('Failed to load AI settings:', err);
        if (!cancelled) setError('Could not load the AI settings.');
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  const handleToggle = async (key) => {
    const next = { ...features, [key]: !featureOn(features, key) };
    // Store only the switched-off ones; on is the default.
    Object.keys(next).forEach((k) => { if (next[k] !== false) delete next[k]; });
    setSavingKey(key);
    setError('');
    try {
      await updateAiFeatures(next);
      setFeatures(next);
      setAiFeatures?.(next);
    } catch (err) {
      console.error('Failed to save AI features:', err);
      setError('Could not save. Admin changes need a session verified with two-factor - sign out and in again if this keeps failing.');
    } finally {
      setSavingKey('');
    }
  };

  const handleSaveMonitoring = async (next) => {
    const emails = String(next.recipients || '').split(/[,;\s]+/).filter(Boolean);
    if (emails.some((e) => !/^\S+@\S+\.\S+$/.test(e))) {
      setError('Enter the digest recipients as email addresses separated by commas.');
      return;
    }
    setSavingMonitoring(true);
    setMonitoringSaved(false);
    setError('');
    try {
      await saveMonitoringSettings({ enabled: next.enabled, recipients: emails.join(', ') });
      setMonitoring({ enabled: next.enabled, recipients: emails.join(', ') });
      setMonitoringSaved(true);
    } catch (err) {
      console.error('Failed to save monitoring settings:', err);
      setError('Could not save. Admin changes need a session verified with two-factor - sign out and in again if this keeps failing.');
    } finally {
      setSavingMonitoring(false);
    }
  };

  if (loading) return <div className="aif"><p className="admin__empty">Loading…</p></div>;

  const totalCredits = usage.reduce((sum, u) => sum + u.credits, 0);
  const totalCalls = usage.reduce((sum, u) => sum + u.calls, 0);

  const onCount = AI_FEATURES.filter((f) => featureOn(features, f.key)).length;
  const maxCalls = Math.max(1, ...usage.map((u) => u.calls));

  return (
    <div className="aif">
      <header className="aif__header">
        <div>
          <h2 className="aif__title">AI features</h2>
          <p className="aif__subtitle">
            Switch each AI feature on or off for the whole organization. When a feature is off, its buttons and tabs
            disappear for everyone.
          </p>
        </div>
        <span className="aif__summary">
          <strong>{onCount}</strong> of {AI_FEATURES.length} on
        </span>
      </header>

      {error && <p className="aif__error">{error}</p>}

      {SHOW_CREDITS && (
      <div className="aif__credits">
        <div>
          <span className="aif__credits-label">Credit balance</span>
          <strong className="aif__credits-value">
            {credits?.enforced ? credits.balance.toLocaleString() : 'Not metered'}
          </strong>
        </div>
        <div>
          <span className="aif__credits-label">Used in the last 30 days</span>
          <strong className="aif__credits-value">{totalCredits.toLocaleString()} credits · {totalCalls.toLocaleString()} calls</strong>
        </div>
        <p className="aif__note">
          {credits?.enforced
            ? 'Each AI use spends credits from this balance. When it runs out, AI features stop until more credits are added. Contact EsoVia to buy credits.'
            : 'Your organization is not charged per use yet. Usage is still counted below, so you can see what it would cost.'}
        </p>
      </div>
      )}

      <div className="aif__grid">
        {AI_FEATURES.map((f) => {
          const on = featureOn(features, f.key);
          return (
            <div key={f.key} className={`aif__card ${on ? 'aif__card--on' : ''}`}>
              <div className="aif__card-top">
                <span className="aif__icon">{FEATURE_ICONS[f.key] || FEATURE_ICONS.default}</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={on}
                  className={`aif__switch ${on ? 'aif__switch--on' : ''}`}
                  onClick={() => handleToggle(f.key)}
                  disabled={savingKey === f.key}
                  aria-label={`${f.label} ${on ? 'on' : 'off'}`}
                >
                  <span className="aif__knob" />
                </button>
              </div>
              <span className="aif__name">{f.label}</span>
              <span className="aif__desc">{f.description}</span>
              {SHOW_CREDITS && <span className="aif__cost">{f.costs}</span>}
              <span className={`aif__state ${on ? 'aif__state--on' : ''}`}>{savingKey === f.key ? 'Saving…' : on ? 'On' : 'Off'}</span>
            </div>
          );
        })}
      </div>

      <section className={`aif__monitor ${monitoring.enabled ? 'aif__monitor--on' : ''}`}>
        <div className="aif__monitor-top">
          <span className="aif__icon aif__icon--large">{FEATURE_ICONS.monitoring}</span>
          <div className="aif__monitor-text">
            <span className="aif__name">Weekly portfolio monitoring</span>
            <span className="aif__desc">
              Every Monday morning, screens the accounts with live agreements and emails a digest: notice deadlines and
              end dates in the next 30 days, overdue tasks and obligations, and accounts that need attention.
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={monitoring.enabled}
            className={`aif__switch ${monitoring.enabled ? 'aif__switch--on' : ''}`}
            onClick={() => handleSaveMonitoring({ ...monitoring, enabled: !monitoring.enabled })}
            disabled={savingMonitoring || !featureOn(features, 'screening')}
            aria-label={`Weekly portfolio monitoring ${monitoring.enabled ? 'on' : 'off'}`}
          >
            <span className="aif__knob" />
          </button>
        </div>
        {!featureOn(features, 'screening') && <p className="aif__note">Turn on Account screening to use weekly monitoring.</p>}
        {monitoring.enabled && (
          <div className="aif__recipients">
            <label className="aif__label" htmlFor="aif-recipients">Send the digest to</label>
            <div className="aif__recipients-row">
              <input
                id="aif-recipients"
                className="aif__input"
                value={monitoring.recipients}
                onChange={(e) => { setMonitoring({ ...monitoring, recipients: e.target.value }); setMonitoringSaved(false); }}
                placeholder="Empty = all admins. Or: legal@company.com, cfo@company.com"
              />
              <button type="button" className="aif__save" onClick={() => handleSaveMonitoring(monitoring)} disabled={savingMonitoring}>
                {savingMonitoring ? 'Saving…' : monitoringSaved ? 'Saved' : 'Save'}
              </button>
            </div>
          </div>
        )}
      </section>

      {usage.length > 0 && (
        <section className="aif__usage">
          <div className="aif__usage-head">
            <span className="aif__name">Usage, last 30 days</span>
            <span className="aif__desc">{totalCalls.toLocaleString()} AI calls{SHOW_CREDITS ? ` · ${totalCredits.toLocaleString()} credits` : ''}</span>
          </div>
          <ul className="aif__bars">
            {[...usage].sort((a, b) => b.calls - a.calls).map((u) => (
              <li key={u.feature} className="aif__bar-row">
                <span className="aif__bar-label">{FEATURE_LABELS[u.feature] || u.feature}</span>
                <span className="aif__bar-track">
                  <span className="aif__bar-fill" style={{ width: `${Math.max(2, Math.round((u.calls / maxCalls) * 100))}%` }} />
                </span>
                <span className="aif__bar-value">{u.calls.toLocaleString()}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className="aif__footnote">
        AI agents only read and propose: people approve every change, message and signature. Which actions are allowed
        on each account is set in its playbooks (Settings &gt; Playbooks). Everything asked and answered is in AI activity.
      </p>
    </div>
  );
}

export default AiFeaturesPanel;
