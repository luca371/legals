import { useEffect, useState, useMemo } from 'react';
import { useConfirm } from '../components/ConfirmProvider';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../AuthContext';
import { listAccounts, deleteAccount, listAgreements, logAuditEvent } from '../supabase';
import { syncAccountsFromSalesforce } from '../salesforceApi';
import NoticeModal from '../components/NoticeModal';
import CreateAccountModal from '../components/CreateAccountModal';
import { computeHealthByAccount } from '../healthScore';
import './AccountsScreen.css';

const STATUS_OPTIONS = ['Active', 'Inactive'];

function ChevronIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" className="acc__chevron">
      <path d="M9 6l6 6-6 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg className="acc__search-icon" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      <circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="1.8" />
      <path d="M16.5 16.5l4 4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function AccountsScreen() {
  const confirm = useConfirm();
  const navigate = useNavigate();

  const [accounts, setAccounts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [healthByAccount, setHealthByAccount] = useState(new Map());

  const [search, setSearch] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [filterCountry, setFilterCountry] = useState('');

  const [showForm, setShowForm] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [notice, setNotice] = useState(null);
  const { isAdmin, canWrite } = useAuth();

  const loadAccounts = async () => {
    setLoading(true);
    try {
      setAccounts(await listAccounts());
    } catch (err) {
      console.error('Failed to load accounts:', err);
    } finally {
      setLoading(false);
    }
  };

  const loadHealth = async () => {
    try {
      const agreements = await listAgreements();
      setHealthByAccount(computeHealthByAccount(agreements));
    } catch (err) {
      console.error('Failed to load account health scores (non-blocking):', err);
    }
  };

  useEffect(() => {
    loadAccounts();
    loadHealth();
  }, []);

  const countryOptions = useMemo(() => {
    const set = new Set(accounts.map((a) => a.country).filter(Boolean));
    return [...set].sort();
  }, [accounts]);

  const filtered = useMemo(() => {
    const q = search.toLowerCase().trim();
    return accounts.filter((acc) => {
      if (filterStatus && acc.status !== filterStatus) return false;
      if (filterCountry && acc.country !== filterCountry) return false;
      if (q) {
        const haystack = [
          acc.name,
          acc.country,
          acc.city,
          acc.taxRegistrationNumber,
          acc.abbreviation,
        ].join(' ').toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [accounts, search, filterStatus, filterCountry]);

  const activeFilterCount = [filterStatus, filterCountry].filter(Boolean).length;

  const handleClearFilters = () => {
    setSearch('');
    setFilterStatus('');
    setFilterCountry('');
  };

  const handleOpenCreate = () => setShowForm(true);

  const handleDelete = async (account, e) => {
    e.stopPropagation();
    if (!(await confirm({ title: 'Delete account', message: `"${account.name}" will be permanently deleted. This can't be undone.`, confirmLabel: 'Delete', danger: true }))) return;
    try {
      await deleteAccount(account.id);
      await loadAccounts();
    } catch (err) {
      console.error('Failed to delete account:', err);
      alert('Could not delete the account. Please try again.');
    }
  };

  const handleSalesforceSync = async () => {
    setSyncing(true);
    try {
      const result = await syncAccountsFromSalesforce();
      logAuditEvent('salesforce_account_sync', 'account', null, 'Accounts from Salesforce', { created: result.created, updated: result.updated });
      await loadAccounts();
      setNotice({
        type: 'success',
        title: 'Salesforce sync complete',
        message: `${result.fetched} account${result.fetched === 1 ? '' : 's'} checked in Salesforce.`,
        stats: [
          { label: 'New', value: result.created },
          { label: 'Updated', value: result.updated },
        ],
      });
    } catch (err) {
      console.error('Salesforce sync failed:', err);
      setNotice({ type: 'error', title: 'Salesforce sync failed', message: err.message });
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="acc">
      <div className="acc__header">
        <h2 className="acc__title">Accounts</h2>
        <div className="acc__header-actions">
          {isAdmin && (
            <button className="acc__sync-btn" onClick={handleSalesforceSync} disabled={syncing}>
              {syncing ? 'Syncing…' : 'Sync from Salesforce'}
            </button>
          )}
          {canWrite && (
            <button className="acc__add-btn" data-tour="create-account" onClick={handleOpenCreate}>+ Create account</button>
          )}
        </div>
      </div>

      <div className="acc__toolbar">
        <div className="acc__search-wrap">
          <SearchIcon />
          <input
            type="text"
            className="acc__search"
            placeholder="Search by name, country, city, tax ID…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {search && (
            <button className="acc__search-clear" onClick={() => setSearch('')} aria-label="Clear search">✕</button>
          )}
        </div>

        <div className="acc__filters">
          <select
            className="acc__filter-select"
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value)}
          >
            <option value="">All statuses</option>
            {STATUS_OPTIONS.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>

          <select
            className="acc__filter-select"
            value={filterCountry}
            onChange={(e) => setFilterCountry(e.target.value)}
          >
            <option value="">All countries</option>
            {countryOptions.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>

          {(activeFilterCount > 0 || search) && (
            <button className="acc__filter-clear" onClick={handleClearFilters}>
              Clear all {activeFilterCount > 0 && `(${activeFilterCount})`}
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <p className="acc__empty">Loading…</p>
      ) : accounts.length === 0 ? (
        <p className="acc__empty">No accounts yet. Create the first one.</p>
      ) : filtered.length === 0 ? (
        <p className="acc__empty">No accounts match your search or filters.</p>
      ) : (
        <div className="acc__table-wrap">
          <table className="acc__table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Country</th>
                <th>ID</th>
                <th>Tax ID</th>
                <th>Status</th>
                <th>Health</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((acc) => {
                const health = healthByAccount.get(acc.id);
                return (
                <tr key={acc.id}>
                  <td className="acc__td-name">{acc.name}</td>
                  <td>{acc.country}</td>
                  <td className="acc__td-muted">{acc.abbreviation || '-'}</td>
                  <td className="acc__td-muted">{acc.taxRegistrationNumber || '-'}</td>
                  <td>
                    <span className={`acc__status ${acc.status === 'Inactive' ? 'acc__status--inactive' : 'acc__status--active'}`}>
                      {acc.status || 'Active'}
                    </span>
                  </td>
                  <td>
                    {health ? (
                      <span
                        className={`acc__health-pill acc__health-pill--${health.label === 'Good' ? 'good' : health.label === 'At risk' ? 'bad' : 'warn'}`}
                        title={`${health.activeCount} active · ${health.expiringSoonCount} expiring soon · ${health.highRiskCount} high risk · ${health.playbookViolationCount} playbook violations`}
                      >
                        {health.label}
                      </span>
                    ) : (
                      <span className="acc__td-muted">-</span>
                    )}
                  </td>
                  <td>
                    <button
                      className="acc__detail-btn"
                      onClick={() => navigate(`/dashboard/accounts/${acc.id}`)}
                      aria-label="View details"
                    >
                      <ChevronIcon />
                    </button>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {showForm && <CreateAccountModal onClose={() => setShowForm(false)} onCreated={loadAccounts} />}
      <NoticeModal notice={notice} onClose={() => setNotice(null)} />
    </div>
  );
}

export default AccountsScreen;