import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useConfirm } from './ConfirmProvider';
import SalesforceConnection from './SalesforceConnection';
import { listIntegrations, connectAdobeSign, testIntegration, disconnectIntegration } from '../integrationsApi';
import './IntegrationsPanel.css';

const st = { stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' };
const ICONS = {
  cloud: <svg viewBox="0 0 24 24" fill="none"><path d="M7.5 18.5a4.5 4.5 0 0 1-.6-8.96A5.5 5.5 0 0 1 17.3 8.2a4.2 4.2 0 0 1 .7 8.33 3.5 3.5 0 0 1-3.5 1.97z" {...st} /></svg>,
  sign: <svg viewBox="0 0 24 24" fill="none"><path d="M4 19h16" {...st} /><path d="M6 15.5l8.8-8.8a1.8 1.8 0 0 1 2.5 2.5L8.5 18H6z" {...st} /></svg>,
  mail: <svg viewBox="0 0 24 24" fill="none"><rect x="3.5" y="5.5" width="17" height="13" rx="2" {...st} /><path d="M4 7l8 6 8-6" {...st} /></svg>,
  calendar: <svg viewBox="0 0 24 24" fill="none"><rect x="4" y="5" width="16" height="15" rx="2" {...st} /><path d="M4 10h16M8.5 3v4M15.5 3v4" {...st} /></svg>,
  folder: <svg viewBox="0 0 24 24" fill="none"><path d="M3.5 7a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" {...st} /></svg>,
  people: <svg viewBox="0 0 24 24" fill="none"><circle cx="9" cy="8.5" r="3" {...st} /><path d="M3.5 19c0-3 2.5-5 5.5-5s5.5 2 5.5 5" {...st} /><path d="M15.5 5.8a3 3 0 0 1 0 5.4M17.5 14.3c1.8.6 3 2.3 3 4.7" {...st} /></svg>,
  chat: <svg viewBox="0 0 24 24" fill="none"><path d="M4.5 5.5h15v10h-8l-4 3.5v-3.5h-3z" {...st} /></svg>,
};

const CATEGORIES = [
  { key: 'esign', label: 'E-signature' },
  { key: 'crm', label: 'CRM' },
  { key: 'storage', label: 'Storage' },
  { key: 'chat', label: 'Chat' },
];

// kind: builtin (provided by EsoVia), salesforce, connect (can be connected
// here), soon (not available yet).
const CATALOG = [
  { key: 'docusign', name: 'DocuSign', category: 'esign', kind: 'builtin', icon: 'sign', tone: 'yellow', desc: 'E-signatures. Status is checked every 30 minutes.' },
  { key: 'adobe_sign', name: 'Adobe Acrobat Sign', category: 'esign', kind: 'connect', icon: 'sign', tone: 'red', desc: 'Send agreements for signature with your own Adobe Sign account.' },
  { key: 'dropbox_sign', name: 'Dropbox Sign', category: 'esign', kind: 'soon', icon: 'sign', tone: 'blue', desc: 'E-signatures, formerly HelloSign.' },
  { key: 'pandadoc', name: 'PandaDoc', category: 'esign', kind: 'soon', icon: 'sign', tone: 'green', desc: 'Documents and e-signatures.' },
  { key: 'yousign', name: 'Yousign', category: 'esign', kind: 'soon', icon: 'sign', tone: 'purple', desc: 'European e-signatures (eIDAS).' },
  { key: 'salesforce', name: 'Salesforce', category: 'crm', kind: 'salesforce', icon: 'cloud', tone: 'sky', desc: 'Accounts in, contracts and files out.' },
  { key: 'hubspot', name: 'HubSpot', category: 'crm', kind: 'soon', icon: 'people', tone: 'orange', desc: 'Companies and deals.' },
  { key: 'dynamics', name: 'Microsoft Dynamics 365', category: 'crm', kind: 'soon', icon: 'people', tone: 'blue', desc: 'Accounts and opportunities.' },
  { key: 'sharepoint', name: 'SharePoint / OneDrive', category: 'storage', kind: 'soon', icon: 'folder', tone: 'blue', desc: 'Save signed agreements to a document library.' },
  { key: 'google_drive', name: 'Google Drive', category: 'storage', kind: 'soon', icon: 'folder', tone: 'green', desc: 'Save signed agreements to a shared drive.' },
  { key: 'dropbox', name: 'Dropbox', category: 'storage', kind: 'soon', icon: 'folder', tone: 'blue', desc: 'Save signed agreements to a folder.' },
  { key: 'box', name: 'Box', category: 'storage', kind: 'soon', icon: 'folder', tone: 'sky', desc: 'Save signed agreements to Box.' },
  { key: 'slack', name: 'Slack', category: 'chat', kind: 'soon', icon: 'chat', tone: 'purple', desc: 'Approve agreements and close tasks from Slack.' },
  { key: 'teams', name: 'Microsoft Teams', category: 'chat', kind: 'soon', icon: 'chat', tone: 'indigo', desc: 'Approvals and task alerts in Teams.' },
];

const PROVIDED = [
  { key: 'email', name: 'Email', icon: 'mail', tone: 'sky', desc: 'Invites, approvals, reminders and the weekly digest.', badge: 'Provided' },
  { key: 'calendar', name: 'Calendar feed', icon: 'calendar', tone: 'orange', desc: 'Each person subscribes from Tasks > Add to my calendar.', badge: 'Per user' },
];

const REGIONS = [
  ['auto', 'Find it automatically'],
  ['na1', 'North America (NA1)'],
  ['na2', 'North America (NA2)'],
  ['na3', 'North America (NA3)'],
  ['na4', 'North America (NA4)'],
  ['eu1', 'Europe (EU1)'],
  ['eu2', 'Europe (EU2)'],
  ['jp1', 'Japan (JP1)'],
  ['au1', 'Australia (AU1)'],
  ['in1', 'India (IN1)'],
];

function IntegrationsPanel() {
  const confirm = useConfirm();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showCatalog, setShowCatalog] = useState(false);
  const [category, setCategory] = useState('esign');
  const [search, setSearch] = useState('');
  const [connecting, setConnecting] = useState(null); // catalog entry being connected
  const [adobeForm, setAdobeForm] = useState({ integrationKey: '', region: 'auto' });
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const sfRef = useRef(null);

  const load = () =>
    listIntegrations()
      .then(setRows)
      .catch((err) => {
        console.error('Failed to load integrations:', err);
        setError('Could not load the integrations.');
      })
      .finally(() => setLoading(false));

  useEffect(() => {
    load();
  }, []);

  const rowOf = (key) => rows.find((r) => r.provider === key);
  const isConnected = (key) => rowOf(key)?.status === 'connected';

  const statusOf = (p) => {
    if (p.kind === 'builtin') return { label: 'Provided', tone: 'ok' };
    if (p.kind === 'soon') return { label: 'Coming soon', tone: 'muted' };
    const r = rowOf(p.key);
    if (!r) return { label: 'Not connected', tone: 'muted' };
    if (r.status === 'connected') return { label: 'Connected', tone: 'ok' };
    if (r.status === 'error') return { label: 'Error', tone: 'danger' };
    return { label: 'Setup in progress', tone: 'warn' };
  };

  // Shown on the page: what is provided, plus everything connected or started.
  const active = CATALOG.filter((p) => p.kind === 'builtin' || ((p.kind === 'connect' || p.kind === 'salesforce') && rowOf(p.key)));

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return CATALOG.filter((p) => (q ? `${p.name} ${p.desc}`.toLowerCase().includes(q) : p.category === category));
  }, [search, category]);

  const scrollToSalesforce = () => {
    setShowCatalog(false);
    setTimeout(() => sfRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  };

  const openConnect = (p) => {
    if (p.kind === 'salesforce') {
      scrollToSalesforce();
      return;
    }
    if (p.kind !== 'connect') return;
    setShowCatalog(false);
    setError('');
    setAdobeForm({ integrationKey: '', region: rowOf(p.key)?.region || 'auto' });
    setConnecting(p);
  };

  const handleConnectAdobe = async (e) => {
    e.preventDefault();
    if (!adobeForm.integrationKey.trim()) {
      setError('Paste the integration key.');
      return;
    }
    setBusy('connect');
    setError('');
    try {
      const res = await connectAdobeSign(adobeForm);
      setConnecting(null);
      setMessage(`Adobe Acrobat Sign connected${res?.account ? ` as ${res.account}` : ''}.`);
      await load();
    } catch (err) {
      setError(err.message || 'Could not connect Adobe Acrobat Sign.');
    } finally {
      setBusy('');
    }
  };

  const handleTest = async (key) => {
    setBusy(`test-${key}`);
    setMessage('');
    setError('');
    try {
      const res = await testIntegration(key);
      if (res?.ok) setMessage('Connection works.');
      else setError(res?.error || 'The test failed.');
      await load();
    } catch (err) {
      setError(err.message || 'The test failed.');
    } finally {
      setBusy('');
    }
  };

  const handleDisconnect = async (p) => {
    if (!(await confirm({
      title: `Disconnect ${p.name}`,
      message: 'Agreements already sent stay where they are, but EsoVia stops checking them and nobody can send new ones with this provider.',
      confirmLabel: 'Disconnect',
      danger: true,
    }))) return;
    setBusy(`disconnect-${p.key}`);
    try {
      await disconnectIntegration(p.key);
      setMessage(`${p.name} disconnected.`);
      await load();
    } catch (err) {
      setError(err.message || 'Could not disconnect.');
    } finally {
      setBusy('');
    }
  };

  const renderCard = (p, { inCatalog = false } = {}) => {
    const s = statusOf(p);
    const r = rowOf(p.key);
    return (
      <div key={p.key} className={`intg__card ${p.kind === 'soon' ? 'intg__card--soon' : ''}`}>
        <div className="intg__card-top">
          <span className={`intg__icon intg__icon--${p.tone}`}>{ICONS[p.icon]}</span>
          <span className={`intg__badge intg__badge--${s.tone}`}>{s.label}</span>
        </div>
        <span className="intg__name">{p.name}</span>
        <span className="intg__desc">{p.desc}</span>
        {!inCatalog && r?.account && <span className="intg__account">{r.account}{r.detail ? ` · ${r.detail}` : ''}</span>}
        {!inCatalog && r?.status === 'error' && r.lastError && <span className="intg__err">{r.lastError}</span>}
        <div className="intg__card-actions">
          {inCatalog ? (
            p.kind === 'connect' ? (
              <button type="button" className="intg__btn" onClick={() => openConnect(p)}>{isConnected(p.key) ? 'Reconnect' : 'Connect'}</button>
            ) : p.kind === 'salesforce' ? (
              <button type="button" className="intg__btn" onClick={() => openConnect(p)}>{isConnected(p.key) ? 'Manage' : 'Set up'}</button>
            ) : p.kind === 'builtin' ? (
              <span className="intg__note">Already included</span>
            ) : (
              <span className="intg__note">We are working on it</span>
            )
          ) : p.kind === 'connect' ? (
            <>
              <button type="button" className="intg__btn-ghost" onClick={() => handleTest(p.key)} disabled={!!busy}>
                {busy === `test-${p.key}` ? 'Testing…' : 'Test'}
              </button>
              <button type="button" className="intg__btn-ghost" onClick={() => openConnect(p)} disabled={!!busy}>Change key</button>
              <button type="button" className="intg__btn-ghost intg__btn-ghost--danger" onClick={() => handleDisconnect(p)} disabled={!!busy}>
                {busy === `disconnect-${p.key}` ? 'Removing…' : 'Disconnect'}
              </button>
            </>
          ) : p.kind === 'salesforce' ? (
            <button type="button" className="intg__btn-ghost" onClick={scrollToSalesforce}>Manage</button>
          ) : null}
        </div>
      </div>
    );
  };

  return (
    <div className="intg">
      <header className="intg__header">
        <div>
          <h2 className="intg__title">Integrations</h2>
          <p className="intg__subtitle">The systems EsoVia works with. Add a provider to connect your own accounts.</p>
        </div>
        <button type="button" className="obj__btn" onClick={() => { setShowCatalog(true); setSearch(''); }}>
          <span aria-hidden="true">+</span> Add provider
        </button>
      </header>

      {message && <p className="intg__message">{message}</p>}
      {error && !connecting && <p className="intg__error">{error}</p>}

      <section className="intg__section">
        <h3 className="intg__section-title">Your integrations</h3>
        {loading ? (
          <p className="intg__note">Loading…</p>
        ) : (
          <div className="intg__grid">
            {active.map((p) => renderCard(p))}
            {PROVIDED.map((p) => (
              <div key={p.key} className="intg__card">
                <div className="intg__card-top">
                  <span className={`intg__icon intg__icon--${p.tone}`}>{ICONS[p.icon]}</span>
                  <span className="intg__badge intg__badge--ok">{p.badge}</span>
                </div>
                <span className="intg__name">{p.name}</span>
                <span className="intg__desc">{p.desc}</span>
              </div>
            ))}
            <button type="button" className="intg__add-card" onClick={() => { setShowCatalog(true); setSearch(''); }}>
              <span className="obj__empty-plus" aria-hidden="true">+</span>
              <span className="intg__name">Add provider</span>
              <span className="intg__desc">Adobe Acrobat Sign, HubSpot, SharePoint, Slack…</span>
            </button>
          </div>
        )}
      </section>

      <div ref={sfRef}>
        <SalesforceConnection />
      </div>

      {showCatalog && createPortal(
        <div className="admin__modal-backdrop" onClick={() => setShowCatalog(false)}>
          <div className="admin__modal intg__catalog" onClick={(e) => e.stopPropagation()}>
            <div className="intg__catalog-head">
              <div>
                <h3 className="intg__catalog-title">Add a provider</h3>
                <p className="intg__desc">Connect the tools your team already uses.</p>
              </div>
              <button type="button" className="obj__icon-btn" onClick={() => setShowCatalog(false)} aria-label="Close">
                <svg viewBox="0 0 24 24" fill="none"><path d="M7 7l10 10M17 7L7 17" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
              </button>
            </div>
            <div className="intg__catalog-bar">
              <div className="intg__tabs">
                {CATEGORIES.map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    className={`intg__tab ${!search && category === c.key ? 'intg__tab--active' : ''}`}
                    onClick={() => { setCategory(c.key); setSearch(''); }}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
              <input className="obj__input intg__search" placeholder="Search providers" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <div className="intg__catalog-grid">
              {filtered.map((p) => renderCard(p, { inCatalog: true }))}
              {filtered.length === 0 && <p className="intg__note">No provider matches. Tell us which one you need.</p>}
            </div>
          </div>
        </div>,
        document.body
      )}

      {connecting?.key === 'adobe_sign' && createPortal(
        <div className="admin__modal-backdrop" onClick={() => !busy && setConnecting(null)}>
          <form className="admin__modal intg__connect" onClick={(e) => e.stopPropagation()} onSubmit={handleConnectAdobe}>
            <div className="admin__modal-scroll">
              <div className="intg__connect-head">
                <span className="intg__icon intg__icon--red">{ICONS.sign}</span>
                <div>
                  <h3 className="intg__catalog-title">Connect Adobe Acrobat Sign</h3>
                  <p className="intg__desc">Your agreements are sent from your organization's own Adobe Sign account.</p>
                </div>
              </div>

              <ol className="intg__steps">
                <li>Sign in to Adobe Acrobat Sign as an account admin.</li>
                <li>Go to <strong>Account</strong> &gt; <strong>Acrobat Sign API</strong> &gt; <strong>API Information</strong> and open <strong>Integration Key</strong>.</li>
                <li>
                  Name it "EsoVia" and enable <strong>user_read</strong>, <strong>agreement_read</strong>,{' '}
                  <strong>agreement_write</strong> and <strong>agreement_send</strong>.
                </li>
                <li>Save, open the key again and copy it here.</li>
              </ol>

              {error && <p className="admin__error">{error}</p>}

              <label className="obj__step-label" htmlFor="adobe-key">Integration key</label>
              <input
                id="adobe-key"
                className="obj__input"
                type="password"
                autoComplete="off"
                placeholder="3AAABLblqZhB…"
                value={adobeForm.integrationKey}
                onChange={(e) => setAdobeForm({ ...adobeForm, integrationKey: e.target.value })}
                autoFocus
              />
              <p className="intg__hint">Stored encrypted. Nobody can read it back from the app, not even admins.</p>

              <label className="obj__step-label" htmlFor="adobe-region">Data center</label>
              <select id="adobe-region" className="obj__input" value={adobeForm.region} onChange={(e) => setAdobeForm({ ...adobeForm, region: e.target.value })}>
                {REGIONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
              <p className="intg__hint">Leave it on automatic unless connecting fails; your Adobe Sign address shows it (for example eu2 in secure.eu2.adobesign.com).</p>
            </div>
            <div className="admin__modal-actions">
              <button type="button" className="admin__btn-secondary" onClick={() => setConnecting(null)} disabled={busy === 'connect'}>Cancel</button>
              <button type="submit" className="admin__btn-primary" disabled={busy === 'connect'}>{busy === 'connect' ? 'Connecting…' : 'Connect'}</button>
            </div>
          </form>
        </div>,
        document.body
      )}
    </div>
  );
}

export default IntegrationsPanel;
