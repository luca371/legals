import { useEffect, useRef, useState } from 'react';
import { useConfirm } from '../components/ConfirmProvider';
import { createPortal } from 'react-dom';
import {
  listUsers,
  createUserAsAdmin,
  updateUserProfile,
  sendInviteEmail,
  setUserActive,
  softDeleteUser,
  OBJECT_TYPES,
  getObjectSchema,
  addCustomField,
  removeCustomField,
  getBuiltInFieldConfigs,
  updateBuiltInFieldConfig,
  getTypeSubtypeMap,
  updateTypeSubtypeMap,
  getCurrentUser,
  logAuditEvent,
} from '../supabase';
import { PROFILES, PROFILE_LABELS } from '../AuthContext';
import IntegrationsPanel from '../components/IntegrationsPanel';
import AiFeaturesPanel from '../components/AiFeaturesPanel';
import AutomationPanel from '../components/AutomationPanel';
import AgentActivityPanel from '../components/AgentActivityPanel';
import './AdminScreen.css';
import './AdminObjects.css';

const EMPTY_FORM = {
  firstName: '',
  lastName: '',
  email: '',
  role: '',
  profile: 'reader',
  department: '',
  employeeId: '',
  password: '',
};

const BUILT_IN_FIELDS = {
  account: [
    { label: 'Account name', type: 'Text' },
    { label: 'Industry', type: 'Text' },
    { label: 'Owner', type: 'Text' },
  ],
  agreement: [
    { key: 'status', label: 'Status', type: 'Dropdown', configurable: true, defaultOptions: ['Draft', 'Generated', 'Import offline', 'In review', 'Reviewed', 'In approval', 'Approved', 'Pending signatures', 'Signed', 'Activated'] },
    { key: 'agreementType', label: 'Agreement type', type: 'Dropdown', configurable: true, defaultOptions: [] },
    { key: 'agreementSubtype', label: 'Agreement subtype', type: 'Dropdown', configurable: true, defaultOptions: [] },
    { key: 'agreementTypeSubtypeMap', label: 'Type → Subtype mapping', type: 'Mapping', configurable: true, isMap: true },
    { label: 'Account', type: 'Lookup to Account' },
    { label: 'Effective date', type: 'Date' },
    { label: 'End date', type: 'Date' },
  ],
  template: [
    { label: 'Template name', type: 'Text' },
    { label: 'Agreement type', type: 'Text' },
    { label: 'Agreement subtype', type: 'Text' },
    { label: 'Language', type: 'Dropdown (English, Romanian, French, German, Spanish)' },
    { label: 'Document content', type: 'Rich text (uploaded from Word)' },
  ],
};

const OBJECT_LABELS = { account: 'Account', agreement: 'Agreement', template: 'Template' };

const OBJECT_ICONS = {
  account: (
    <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      <circle cx="12" cy="8" r="3.2" stroke="currentColor" strokeWidth="1.6" />
      <path d="M5 20c0-3.6 3.13-6 7-6s7 2.4 7 6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  ),
  agreement: (
    <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M7 3h8l4 4v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
      <path d="M15 3v4h4" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
      <path d="M9 12h6M9 15.5h6M9 8.5h3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  ),
  template: (
    <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      <rect x="3.5" y="3.5" width="17" height="17" rx="1.5" stroke="currentColor" strokeWidth="1.6" />
      <path d="M3.5 9h17" stroke="currentColor" strokeWidth="1.6" />
      <path d="M9 9v11" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  ),
};

const OBJECT_DESCRIPTIONS = {
  account: 'Companies you sign with',
  agreement: 'Contracts and their lifecycle',
  template: 'Starting points for drafting',
};

const FIELD_TYPES = [
  { value: 'text', label: 'Text', desc: 'Any short text, like a PO number', example: 'e.g. PO-2026-0142' },
  { value: 'number', label: 'Number', desc: 'Amounts, counts, percentages', example: 'e.g. 45000' },
  { value: 'date', label: 'Date', desc: 'A day in the calendar', example: 'dd/mm/yyyy' },
  { value: 'dropdown', label: 'Dropdown', desc: 'One choice from a fixed list', example: 'Choose…' },
  { value: 'lookup', label: 'Lookup', desc: 'A link to another record', example: 'Search…' },
];

const FIELD_TYPE_ICONS = {
  text: (
    <svg viewBox="0 0 24 24" fill="none"><path d="M5 6h14M12 6v13M9 19h6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
  ),
  number: (
    <svg viewBox="0 0 24 24" fill="none"><path d="M9 4L7 20M17 4l-2 16M4.5 9h15M3.5 15h15" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
  ),
  date: (
    <svg viewBox="0 0 24 24" fill="none"><rect x="4" y="5" width="16" height="15" rx="2" stroke="currentColor" strokeWidth="1.7" /><path d="M4 10h16M8.5 3v4M15.5 3v4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
  ),
  dropdown: (
    <svg viewBox="0 0 24 24" fill="none"><rect x="3.5" y="6" width="17" height="12" rx="2" stroke="currentColor" strokeWidth="1.7" /><path d="M13.5 11l2 2 2-2" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /><path d="M7 12h4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
  ),
  lookup: (
    <svg viewBox="0 0 24 24" fill="none"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
  ),
  mapping: (
    <svg viewBox="0 0 24 24" fill="none"><circle cx="6" cy="12" r="2.2" stroke="currentColor" strokeWidth="1.7" /><circle cx="18" cy="6" r="2.2" stroke="currentColor" strokeWidth="1.7" /><circle cx="18" cy="18" r="2.2" stroke="currentColor" strokeWidth="1.7" /><path d="M8 11l8-4M8 13l8 4" stroke="currentColor" strokeWidth="1.7" /></svg>
  ),
};

// Which icon a built-in field gets, from its description.
function builtInKind(f) {
  if (f.isMap) return 'mapping';
  const t = String(f.type).toLowerCase();
  if (t.startsWith('dropdown')) return 'dropdown';
  if (t.startsWith('lookup')) return 'lookup';
  if (t.startsWith('date')) return 'date';
  if (t.startsWith('number')) return 'number';
  return 'text';
}

function AdminScreen() {
  const confirm = useConfirm();
  const [tab, setTab] = useState('users');
  const [selfId, setSelfId] = useState(null);

  useEffect(() => {
    getCurrentUser().then((u) => setSelfId(u?.id ?? null));
  }, []);

  // ---- Users state ----
  const [users, setUsers] = useState([]);
  const [loadingUsers, setLoadingUsers] = useState(true);
  const [userSearch, setUserSearch] = useState('');
  const [userFilter, setUserFilter] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editingUser, setEditingUser] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [openMenu, setOpenMenu] = useState(null);
  const menuRef = useRef(null);

  // ---- Objects state ----
  const [objectType, setObjectType] = useState('account');
  const [customFields, setCustomFields] = useState([]);
  const [loadingFields, setLoadingFields] = useState(true);
  const [builtInConfigs, setBuiltInConfigs] = useState({});
  const [showFieldForm, setShowFieldForm] = useState(false);
  const [fieldForm, setFieldForm] = useState({ label: '', type: 'text', lookupTarget: 'account' });
  const [dropdownOptions, setDropdownOptions] = useState(['']);
  const [fieldError, setFieldError] = useState('');
  const [savingField, setSavingField] = useState(false);

  // ---- Built-in edit state ----
  const [editingBuiltIn, setEditingBuiltIn] = useState(null);
  const [builtInOptions, setBuiltInOptions] = useState(['']);
  const [savingBuiltIn, setSavingBuiltIn] = useState(false);

  // ---- Type→Subtype map state ----
  const [showMapModal, setShowMapModal] = useState(false);
  const [typeSubtypeMap, setTypeSubtypeMap] = useState({});
  const [savingMap, setSavingMap] = useState(false);

  const isEditMode = editingUser !== null;

  const userQuery = userSearch.trim().toLowerCase();
  const visibleUsers = users.filter((u) => {
    if (userFilter === 'inactive' && u.isActive !== false) return false;
    if (userFilter && userFilter !== 'inactive' && u.profile !== userFilter) return false;
    if (!userQuery) return true;
    return `${u.firstName || ''} ${u.lastName || ''} ${u.email || ''} ${u.role || ''} ${u.department || ''}`.toLowerCase().includes(userQuery);
  });

  // ---------- Users ----------
  const loadUsers = async () => {
    setLoadingUsers(true);
    try {
      const data = await listUsers();
      setUsers(data);
    } catch (err) {
      console.error('Failed to load users:', err);
    } finally {
      setLoadingUsers(false);
    }
  };

  useEffect(() => {
    if (tab === 'users') loadUsers();
  }, [tab]);

  useEffect(() => {
    if (!openMenu) return;
    const handleClickOutside = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) setOpenMenu(null);
    };
    const handleClose = () => setOpenMenu(null);
    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('scroll', handleClose, true);
    window.addEventListener('resize', handleClose);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('scroll', handleClose, true);
      window.removeEventListener('resize', handleClose);
    };
  }, [openMenu]);

  const handleToggleMenu = (e, targetUser) => {
    e.stopPropagation();
    if (openMenu?.user.id === targetUser.id) { setOpenMenu(null); return; }
    const rect = e.currentTarget.getBoundingClientRect();
    setOpenMenu({ user: targetUser, top: rect.bottom + 6, left: rect.right - 200 });
  };

  const handleChange = (e) => {
    const { name, value } = e.target;
    setForm((prev) => ({ ...prev, [name]: value }));
  };

  const handleOpenAddForm = () => {
    setEditingUser(null);
    setForm(EMPTY_FORM);
    setError('');
    setShowForm(true);
  };

  const handleOpenEditForm = (targetUser) => {
    setOpenMenu(null);
    setEditingUser(targetUser);
    setForm({
      firstName: targetUser.firstName || '',
      lastName: targetUser.lastName || '',
      email: targetUser.email || '',
      role: targetUser.role || '',
      profile: targetUser.profile || 'reader',
      department: targetUser.department || '',
      employeeId: targetUser.employeeId || '',
      password: '',
    });
    setError('');
    setShowForm(true);
  };

  const handleCloseForm = () => {
    setShowForm(false);
    setEditingUser(null);
    setForm(EMPTY_FORM);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      if (isEditMode) {
        const result = await updateUserProfile(editingUser.id, form);
        if (result?.error) throw result.error;
        if (form.profile !== editingUser.profile) {
          logAuditEvent('profile_changed', 'user', editingUser.id, editingUser.email, { from: editingUser.profile, to: form.profile });
        }
        setSuccessMsg(`${form.firstName} ${form.lastName} was updated.`);
      } else {
        // Password is optional here — the server route auto-generates one
        // if it's left empty, same behavior as before.
        const newUserId = await createUserAsAdmin(form);
        logAuditEvent('user_created', 'user', newUserId, form.email, { profile: form.profile });
        setSuccessMsg(`${form.firstName} ${form.lastName} was added and received an invite email.`);
      }
      handleCloseForm();
      await loadUsers();
      setTimeout(() => setSuccessMsg(''), 5000);
    } catch (err) {
      console.error('Save user failed:', err);
      setError(err.message || 'Something went wrong while saving the user.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResetPassword = async (targetUser) => {
    setOpenMenu(null);
    try {
      await sendInviteEmail(targetUser.email);
      setSuccessMsg(`Password reset email sent to ${targetUser.email}.`);
      setTimeout(() => setSuccessMsg(''), 5000);
    } catch (err) {
      alert('Could not send the reset email. Please try again.');
    }
  };

  const handleToggleActive = async (targetUser) => {
    setOpenMenu(null);
    if (targetUser.id === selfId) {
      alert("You can't deactivate your own account.");
      return;
    }
    const nextActive = targetUser.isActive === false;
    const fullName = `${targetUser.firstName} ${targetUser.lastName}`;
    const proceed = await confirm(
      nextActive
        ? { title: 'Reactivate user', message: `${fullName} will be able to sign in again.`, confirmLabel: 'Reactivate' }
        : { title: 'Deactivate user', message: `${fullName} will no longer be able to sign in. You can reactivate them later.`, confirmLabel: 'Deactivate', danger: true },
    );
    if (!proceed) return;
    try {
      const result = await setUserActive(targetUser.id, nextActive);
      if (result?.error) throw result.error;
      await loadUsers();
    } catch (err) {
      alert(err?.message || 'Could not update the user. Please try again.');
    }
  };

  const handleDeleteUser = async (targetUser) => {
    setOpenMenu(null);
    if (targetUser.id === selfId) {
      alert("You can't delete your own account.");
      return;
    }
    if (!(await confirm({ title: 'Delete user', message: `${targetUser.firstName} ${targetUser.lastName} will be removed from the platform.`, confirmLabel: 'Delete', danger: true }))) return;
    try {
      const result = await softDeleteUser(targetUser.id);
      if (result?.error) throw result.error;
      await loadUsers();
    } catch (err) {
      alert(err?.message || 'Could not delete the user. Please try again.');
    }
  };

  // ---------- Objects ----------
  const loadFields = async (type) => {
    setLoadingFields(true);
    try {
      const [fields, configs, map] = await Promise.all([
        getObjectSchema(type),
        getBuiltInFieldConfigs(type),
        type === 'agreement' ? getTypeSubtypeMap() : Promise.resolve({}),
      ]);
      setCustomFields(fields);
      setBuiltInConfigs(configs);
      setTypeSubtypeMap(map);
    } catch (err) {
      console.error('Failed to load object schema:', err);
    } finally {
      setLoadingFields(false);
    }
  };

  useEffect(() => {
    if (tab === 'objects') loadFields(objectType);
  }, [tab, objectType]);

  const handleOpenFieldForm = () => {
    setFieldForm({ label: '', type: 'text', lookupTarget: OBJECT_TYPES.find((t) => t !== objectType) || 'account' });
    setDropdownOptions(['']);
    setFieldError('');
    setShowFieldForm(true);
  };

  const handleFieldFormChange = (e) => {
    const { name, value } = e.target;
    setFieldForm((prev) => ({ ...prev, [name]: value }));
  };

  const handleOptionChange = (index, value) => setDropdownOptions((prev) => prev.map((o, i) => (i === index ? value : o)));
  const handleAddOption = () => setDropdownOptions((prev) => [...prev, '']);
  const handleRemoveOption = (index) => setDropdownOptions((prev) => prev.filter((_, i) => i !== index));

  const handleSaveField = async (e) => {
    e.preventDefault();
    setFieldError('');
    if (!fieldForm.label.trim()) { setFieldError('Field name is required.'); return; }

    let options = null;
    if (fieldForm.type === 'dropdown') {
      options = dropdownOptions.map((o) => o.trim()).filter(Boolean);
      if (options.length < 2) { setFieldError('Add at least 2 options for a dropdown field.'); return; }
    }

    setSavingField(true);
    try {
      await addCustomField(objectType, {
        label: fieldForm.label.trim(),
        type: fieldForm.type,
        options,
        lookupTarget: fieldForm.type === 'lookup' ? fieldForm.lookupTarget : null,
      });
      setShowFieldForm(false);
      await loadFields(objectType);
    } catch (err) {
      setFieldError('Something went wrong while saving the field.');
    } finally {
      setSavingField(false);
    }
  };

  const handleRemoveField = async (field) => {
    if (!(await confirm({ title: 'Remove field', message: `The "${field.label}" field will be removed from ${OBJECT_LABELS[objectType]}.`, confirmLabel: 'Remove', danger: true }))) return;
    try {
      await removeCustomField(objectType, field.id);
      await loadFields(objectType);
    } catch (err) {
      alert('Could not remove the field. Please try again.');
    }
  };

  // ---------- Built-in field edit ----------
  const handleOpenBuiltInEdit = (field) => {
    if (field.isMap) {
      setShowMapModal(true);
      return;
    }
    const currentOptions = builtInConfigs[field.key] ?? field.defaultOptions ?? [];
    setEditingBuiltIn(field);
    setBuiltInOptions(currentOptions.length > 0 ? currentOptions : ['']);
  };

  const handleBuiltInOptionChange = (index, value) => setBuiltInOptions((prev) => prev.map((o, i) => (i === index ? value : o)));
  const handleAddBuiltInOption = () => setBuiltInOptions((prev) => [...prev, '']);
  const handleRemoveBuiltInOption = (index) => setBuiltInOptions((prev) => prev.filter((_, i) => i !== index));

  const handleSaveBuiltIn = async () => {
    const options = builtInOptions.map((o) => o.trim()).filter(Boolean);
    if (options.length < 1) return;
    setSavingBuiltIn(true);
    try {
      await updateBuiltInFieldConfig(objectType, editingBuiltIn.key, options);
      setEditingBuiltIn(null);
      await loadFields(objectType);
    } catch (err) {
      console.error('Save built-in config failed:', err);
    } finally {
      setSavingBuiltIn(false);
    }
  };

  const getBuiltInTypeLabel = (field) => {
    if (!field.configurable) return field.type;
    if (field.isMap) {
      const count = Object.values(typeSubtypeMap).reduce((acc, arr) => acc + arr.length, 0);
      return count > 0 ? `${Object.keys(typeSubtypeMap).length} types configured` : 'Not configured';
    }
    const opts = builtInConfigs[field.key] ?? field.defaultOptions ?? [];
    return opts.length > 0 ? `Dropdown (${opts.join(', ')})` : 'Dropdown (not configured)';
  };

  // ---------- Type→Subtype map ----------
  const handleMapSubtypeChange = (type, index, value) => {
    setTypeSubtypeMap((prev) => {
      const current = [...(prev[type] || [])];
      current[index] = value;
      return { ...prev, [type]: current };
    });
  };

  const handleAddMapSubtype = (type) => {
    setTypeSubtypeMap((prev) => ({
      ...prev,
      [type]: [...(prev[type] || []), ''],
    }));
  };

  const handleRemoveMapSubtype = (type, index) => {
    setTypeSubtypeMap((prev) => {
      const current = (prev[type] || []).filter((_, i) => i !== index);
      return { ...prev, [type]: current };
    });
  };

  const handleSaveMap = async () => {
    setSavingMap(true);
    try {
      const cleaned = {};
      Object.entries(typeSubtypeMap).forEach(([type, subs]) => {
        const filtered = subs.map((s) => s.trim()).filter(Boolean);
        if (filtered.length > 0) cleaned[type] = filtered;
      });
      await updateTypeSubtypeMap(cleaned);
      setShowMapModal(false);
      await loadFields(objectType);
    } catch (err) {
      console.error('Failed to save map:', err);
    } finally {
      setSavingMap(false);
    }
  };

  const configuredTypes = builtInConfigs.agreementType || [];

  return (
    <div className="admin">
      <div className="admin__tabs">
        <button className={`admin__tab ${tab === 'users' ? 'admin__tab--active' : ''}`} onClick={() => setTab('users')}>Users</button>
        <button className={`admin__tab ${tab === 'objects' ? 'admin__tab--active' : ''}`} onClick={() => setTab('objects')}>Objects</button>
        <button className={`admin__tab ${tab === 'integrations' ? 'admin__tab--active' : ''}`} onClick={() => setTab('integrations')}>Integrations</button>
        <button className={`admin__tab ${tab === 'ai' ? 'admin__tab--active' : ''}`} onClick={() => setTab('ai')}>AI features</button>
        <button className={`admin__tab ${tab === 'automation' ? 'admin__tab--active' : ''}`} onClick={() => setTab('automation')}>Automation</button>
        <button className={`admin__tab ${tab === 'activity' ? 'admin__tab--active' : ''}`} onClick={() => setTab('activity')}>AI activity</button>
      </div>

      {successMsg && <div className="admin__toast">{successMsg}</div>}

      {/* ---- Integrations tab ---- */}
      {tab === 'integrations' && <IntegrationsPanel />}

      {/* ---- AI features tab ---- */}
      {tab === 'ai' && <AiFeaturesPanel />}
      {tab === 'automation' && <AutomationPanel />}
      {tab === 'activity' && <AgentActivityPanel />}

      {/* ---- Users tab ---- */}
      {tab === 'users' && (
        <div className="usr">
          <header className="usr__header">
            <div>
              <h2 className="usr__title">Users</h2>
              <p className="usr__subtitle">Who can sign in, and what they can do. Admins also manage settings, users and integrations.</p>
            </div>
            <button type="button" className="obj__btn" onClick={handleOpenAddForm}>
              <span aria-hidden="true">+</span> Add user
            </button>
          </header>

          <div className="usr__stats">
            {[
              { key: '', label: 'All users', value: users.length },
              { key: 'admin', label: 'Admins', value: users.filter((u) => u.profile === 'admin').length },
              { key: 'writer', label: 'Writers', value: users.filter((u) => u.profile === 'writer').length },
              { key: 'reader', label: 'Readers', value: users.filter((u) => u.profile === 'reader').length },
              { key: 'inactive', label: 'Inactive', value: users.filter((u) => u.isActive === false).length },
            ].map((st) => (
              <button
                key={st.label}
                type="button"
                className={`usr__stat ${userFilter === st.key ? 'usr__stat--active' : ''}`}
                onClick={() => setUserFilter(st.key)}
              >
                <span className="usr__stat-label">{st.label}</span>
                <span className="usr__stat-value">{st.value}</span>
              </button>
            ))}
          </div>

          <div className="usr__card">
            <div className="usr__toolbar">
              <input
                className="obj__input usr__search"
                placeholder="Search by name, email, role or department"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
              />
            </div>

            {loadingUsers ? (
              <p className="admin__empty">Loading…</p>
            ) : users.length === 0 ? (
              <p className="admin__empty">No users yet. Add the first one.</p>
            ) : visibleUsers.length === 0 ? (
              <p className="admin__empty">Nobody matches.</p>
            ) : (
              <div className="usr__table-wrap">
                <table className="usr__table">
                  <thead>
                    <tr><th>User</th><th>Role</th><th>Profile</th><th>Department</th><th>ID</th><th>Status</th><th></th></tr>
                  </thead>
                  <tbody>
                    {visibleUsers.map((u) => (
                      <tr key={u.id} className={u.isActive === false ? 'usr__row--inactive' : ''}>
                        <td>
                          <div className="usr__person">
                            <span className={`usr__avatar usr__avatar--${u.profile}`}>
                              {`${(u.firstName || u.email || '?')[0] || ''}${(u.lastName || '')[0] || ''}`.toUpperCase()}
                            </span>
                            <div className="usr__person-text">
                              <span className="usr__name">
                                {u.firstName} {u.lastName}
                                {u.id === selfId && <span className="usr__you">You</span>}
                              </span>
                              <span className="usr__email">{u.email}</span>
                            </div>
                          </div>
                        </td>
                        <td>{u.role || <span className="usr__muted">-</span>}</td>
                        <td>
                          <span className={`admin__profile admin__profile--${u.profile}`}>{PROFILE_LABELS[u.profile] || u.profile}</span>
                        </td>
                        <td>{u.department || <span className="usr__muted">-</span>}</td>
                        <td>{u.employeeId || <span className="usr__muted">-</span>}</td>
                        <td>
                          <span className={`usr__status ${u.isActive === false ? 'usr__status--off' : 'usr__status--on'}`}>
                            {u.isActive === false ? 'Inactive' : 'Active'}
                          </span>
                        </td>
                        <td className="admin__actions-cell">
                          <button className="obj__icon-btn" onClick={(e) => handleToggleMenu(e, u)} aria-label="User actions" title="Actions">
                            <svg viewBox="0 0 24 24" fill="none"><circle cx="5.5" cy="12" r="1.6" fill="currentColor" /><circle cx="12" cy="12" r="1.6" fill="currentColor" /><circle cx="18.5" cy="12" r="1.6" fill="currentColor" /></svg>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ---- Objects tab ---- */}
      {tab === 'objects' && (
        <div className="obj">
          <nav className="obj__nav" aria-label="Objects">
            <p className="obj__nav-title">Objects</p>
            {OBJECT_TYPES.map((type) => (
              <button
                key={type}
                type="button"
                className={`obj__nav-item ${objectType === type ? 'obj__nav-item--active' : ''}`}
                onClick={() => setObjectType(type)}
              >
                <span className="obj__nav-icon">{OBJECT_ICONS[type]}</span>
                <span className="obj__nav-text">
                  <span className="obj__nav-label">{OBJECT_LABELS[type]}</span>
                  <span className="obj__nav-desc">{OBJECT_DESCRIPTIONS[type]}</span>
                </span>
              </button>
            ))}
          </nav>

          <div className="obj__main">
            <header className="obj__header">
              <span className="obj__header-icon">{OBJECT_ICONS[objectType]}</span>
              <div className="obj__header-text">
                <h2 className="obj__title">{OBJECT_LABELS[objectType]}</h2>
                <p className="obj__subtitle">
                  {BUILT_IN_FIELDS[objectType].length} built-in field{BUILT_IN_FIELDS[objectType].length === 1 ? '' : 's'}
                  {' · '}
                  {loadingFields ? '…' : `${customFields.length} custom field${customFields.length === 1 ? '' : 's'}`}
                </p>
              </div>
              <button type="button" className="obj__btn" onClick={handleOpenFieldForm}>
                <span aria-hidden="true">+</span> Add field
              </button>
            </header>

            <section className="obj__section">
              <div className="obj__section-head">
                <h3 className="obj__section-title">Custom fields</h3>
                <p className="obj__section-hint">Fields your organization added. They show on every {OBJECT_LABELS[objectType].toLowerCase()} form.</p>
              </div>
              {loadingFields ? (
                <p className="obj__empty-text">Loading…</p>
              ) : customFields.length === 0 ? (
                <button type="button" className="obj__empty" onClick={handleOpenFieldForm}>
                  <span className="obj__empty-plus" aria-hidden="true">+</span>
                  <span className="obj__empty-title">No custom fields yet</span>
                  <span className="obj__empty-text">Add the information you track on every {OBJECT_LABELS[objectType].toLowerCase()}, like a contract value or a cost center.</span>
                </button>
              ) : (
                <ul className="obj__list">
                  {customFields.map((f) => (
                    <li key={f.id} className="obj__row">
                      <span className={`obj__type-icon obj__type-icon--${f.type}`}>{FIELD_TYPE_ICONS[f.type] || FIELD_TYPE_ICONS.text}</span>
                      <div className="obj__row-main">
                        <span className="obj__row-label">{f.label}</span>
                        {f.type === 'dropdown' && (f.options || []).length > 0 ? (
                          <span className="obj__chips">
                            {(f.options || []).slice(0, 6).map((o) => <span key={o} className="obj__chip">{o}</span>)}
                            {(f.options || []).length > 6 && <span className="obj__chip obj__chip--more">+{f.options.length - 6}</span>}
                          </span>
                        ) : f.type === 'lookup' ? (
                          <span className="obj__row-sub">Links to {OBJECT_LABELS[f.lookupTarget] || '-'}</span>
                        ) : null}
                      </div>
                      <span className="obj__badge">{FIELD_TYPES.find((t) => t.value === f.type)?.label || f.type}</span>
                      <button type="button" className="obj__icon-btn obj__icon-btn--danger" onClick={() => handleRemoveField(f)} aria-label={`Remove ${f.label}`} title="Remove field">
                        <svg viewBox="0 0 24 24" fill="none"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="obj__section">
              <div className="obj__section-head">
                <h3 className="obj__section-title">Built-in fields</h3>
                <p className="obj__section-hint">Part of EsoVia. They can't be removed; some have options you can change.</p>
              </div>
              <ul className="obj__list">
                {BUILT_IN_FIELDS[objectType].map((f) => {
                  const kind = builtInKind(f);
                  const opts = f.configurable && !f.isMap ? builtInConfigs[f.key] ?? f.defaultOptions ?? [] : [];
                  return (
                    <li key={f.label} className="obj__row obj__row--builtin">
                      <span className={`obj__type-icon obj__type-icon--${kind}`}>{FIELD_TYPE_ICONS[kind]}</span>
                      <div className="obj__row-main">
                        <span className="obj__row-label">
                          {f.label}
                          <svg className="obj__lock" viewBox="0 0 24 24" fill="none" aria-label="Built-in"><rect x="5.5" y="10.5" width="13" height="9" rx="2" stroke="currentColor" strokeWidth="1.7" /><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" stroke="currentColor" strokeWidth="1.7" /></svg>
                        </span>
                        {f.configurable && !f.isMap ? (
                          opts.length > 0 ? (
                            <span className="obj__chips">
                              {opts.slice(0, 6).map((o) => <span key={o} className="obj__chip">{o}</span>)}
                              {opts.length > 6 && <span className="obj__chip obj__chip--more">+{opts.length - 6}</span>}
                            </span>
                          ) : (
                            <span className="obj__row-sub obj__row-sub--warn">No options yet</span>
                          )
                        ) : f.configurable && f.isMap ? (
                          <span className="obj__row-sub">{getBuiltInTypeLabel(f)}</span>
                        ) : kind === 'dropdown' || kind === 'lookup' || f.type.includes('(') ? (
                          <span className="obj__row-sub">{f.type}</span>
                        ) : null}
                      </div>
                      <span className="obj__badge obj__badge--muted">{f.isMap ? 'Mapping' : String(f.type).split(' (')[0]}</span>
                      {f.configurable ? (
                        <button type="button" className="obj__btn-ghost" onClick={() => handleOpenBuiltInEdit(f)}>
                          {f.isMap ? 'Configure' : 'Edit options'}
                        </button>
                      ) : (
                        <span className="obj__btn-spacer" />
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          </div>
        </div>
      )}

      {/* User actions menu portal */}
      {openMenu && createPortal(
        <div className="admin__menu" ref={menuRef} style={{ top: openMenu.top, left: Math.max(openMenu.left, 8) }}>
          <button className="admin__menu-item" onClick={() => handleOpenEditForm(openMenu.user)}>Edit user</button>
          <button className="admin__menu-item" onClick={() => handleResetPassword(openMenu.user)}>Reset password for this user</button>
          <button className="admin__menu-item" onClick={() => handleToggleActive(openMenu.user)}>
            {openMenu.user.isActive === false ? 'Activate user' : 'Deactivate user'}
          </button>
          <button className="admin__menu-item admin__menu-item--danger" onClick={() => handleDeleteUser(openMenu.user)}>Delete user</button>
        </div>,
        document.body
      )}

      {/* Add/Edit user modal */}
      {showForm && (
        <div className="admin__modal-backdrop" onClick={handleCloseForm}>
          <form className="admin__modal usr__modal" onClick={(e) => e.stopPropagation()} onSubmit={handleSubmit}>
            <div className="admin__modal-scroll">
              <h3 className="admin__modal-title">{isEditMode ? 'Edit user' : 'Add user'}</h3>
              {error && <p className="admin__error">{error}</p>}

              <label className="admin__label" htmlFor="firstName">First name</label>
              <input id="firstName" name="firstName" className="admin__input" value={form.firstName} onChange={handleChange} required />

              <label className="admin__label" htmlFor="lastName">Last name</label>
              <input id="lastName" name="lastName" className="admin__input" value={form.lastName} onChange={handleChange} required />

              <label className="admin__label" htmlFor="email">Email</label>
              <input id="email" name="email" type="email" className="admin__input" value={form.email} onChange={handleChange} required disabled={isEditMode} />
              {isEditMode && <p className="admin__hint admin__hint--top">Email can't be changed here yet - it's tied to the login account.</p>}

              <label className="admin__label" htmlFor="role">Role</label>
              <input id="role" name="role" className="admin__input" placeholder="e.g. Legal Counsel, Sales Rep" value={form.role} onChange={handleChange} required />

              <span className="admin__label">Profile</span>
              <div className="usr__profiles" role="radiogroup" aria-label="Profile">
                {PROFILES.map((p) => {
                  const locked = isEditMode && editingUser?.id === selfId;
                  return (
                    <button
                      key={p}
                      type="button"
                      role="radio"
                      aria-checked={form.profile === p}
                      disabled={locked}
                      className={`usr__profile-card ${form.profile === p ? 'usr__profile-card--active' : ''}`}
                      onClick={() => setForm((prev) => ({ ...prev, profile: p }))}
                    >
                      <span className="usr__profile-name">{PROFILE_LABELS[p]}</span>
                      <span className="usr__profile-desc">
                        {p === 'admin'
                          ? 'Everything, plus users, settings and integrations.'
                          : p === 'writer'
                            ? 'Creates, edits, approves and sends agreements.'
                            : 'Read-only: agreements, accounts, dashboards.'}
                      </span>
                    </button>
                  );
                })}
              </div>
              {isEditMode && editingUser?.id === selfId && (
                <p className="admin__hint admin__hint--top">You can't change your own profile.</p>
              )}

              <label className="admin__label" htmlFor="department">Department</label>
              <input id="department" name="department" className="admin__input" value={form.department} onChange={handleChange} />

              <label className="admin__label" htmlFor="employeeId">ID</label>
              <input id="employeeId" name="employeeId" className="admin__input" value={form.employeeId} onChange={handleChange} />

              {!isEditMode && (
                <>
                  <label className="admin__label" htmlFor="password">
                    Password <span className="admin__label-hint">(leave empty to auto-generate)</span>
                  </label>
                  <input id="password" name="password" type="text" className="admin__input" placeholder="Auto-generated if empty" value={form.password} onChange={handleChange} />
                  <p className="admin__hint">The user can change this password themselves after logging in.</p>
                </>
              )}
            </div>
            <div className="admin__modal-actions">
              <button type="button" className="admin__btn-secondary" onClick={handleCloseForm}>Cancel</button>
              <button type="submit" className="admin__btn-primary" disabled={submitting}>
                {submitting ? (isEditMode ? 'Saving…' : 'Creating…') : (isEditMode ? 'Save changes' : 'Create + Send invite')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Add custom field modal */}
      {showFieldForm && (
        <div className="admin__modal-backdrop" onClick={() => setShowFieldForm(false)}>
          <form className="admin__modal obj__modal" onClick={(e) => e.stopPropagation()} onSubmit={handleSaveField}>
            <div className="admin__modal-scroll">
              <div className="obj__modal-head">
                <span className="obj__header-icon obj__header-icon--small">{OBJECT_ICONS[objectType]}</span>
                <div>
                  <h3 className="obj__modal-title">New field</h3>
                  <p className="obj__modal-sub">on {OBJECT_LABELS[objectType]}</p>
                </div>
              </div>
              {fieldError && <p className="admin__error">{fieldError}</p>}

              <div className="obj__step">
                <label className="obj__step-label" htmlFor="fieldLabel">Name</label>
                <input
                  id="fieldLabel"
                  name="label"
                  className="obj__input"
                  placeholder="e.g. Contract value"
                  value={fieldForm.label}
                  onChange={handleFieldFormChange}
                  autoFocus
                  required
                />
              </div>

              <div className="obj__step">
                <span className="obj__step-label">Type</span>
                <div className="obj__types" role="radiogroup" aria-label="Field type">
                  {FIELD_TYPES.map((t) => (
                    <button
                      key={t.value}
                      type="button"
                      role="radio"
                      aria-checked={fieldForm.type === t.value}
                      className={`obj__type ${fieldForm.type === t.value ? 'obj__type--active' : ''}`}
                      onClick={() => setFieldForm((prev) => ({ ...prev, type: t.value }))}
                    >
                      <span className={`obj__type-icon obj__type-icon--${t.value}`}>{FIELD_TYPE_ICONS[t.value]}</span>
                      <span className="obj__type-label">{t.label}</span>
                      <span className="obj__type-desc">{t.desc}</span>
                    </button>
                  ))}
                </div>
              </div>

              {fieldForm.type === 'dropdown' && (
                <div className="obj__step">
                  <span className="obj__step-label">Options <span className="obj__step-hint">at least 2; press Enter for the next one</span></span>
                  <div className="obj__options">
                    {dropdownOptions.map((opt, index) => (
                      <div className="obj__option" key={index}>
                        <span className="obj__option-num">{index + 1}</span>
                        <input
                          className="obj__input obj__input--option"
                          placeholder={`Option ${index + 1}`}
                          value={opt}
                          autoFocus={index > 0 && index === dropdownOptions.length - 1 && !opt}
                          onChange={(e) => handleOptionChange(index, e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              if (opt.trim() && index === dropdownOptions.length - 1) handleAddOption();
                            }
                          }}
                        />
                        {dropdownOptions.length > 1 && (
                          <button type="button" className="obj__icon-btn" onClick={() => handleRemoveOption(index)} aria-label={`Remove option ${index + 1}`}>
                            <svg viewBox="0 0 24 24" fill="none"><path d="M7 7l10 10M17 7L7 17" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
                          </button>
                        )}
                      </div>
                    ))}
                    <button type="button" className="obj__add-option" onClick={handleAddOption}>+ Add option</button>
                  </div>
                </div>
              )}

              {fieldForm.type === 'lookup' && (
                <div className="obj__step">
                  <span className="obj__step-label">Links to</span>
                  <div className="obj__targets">
                    {OBJECT_TYPES.map((t) => (
                      <button
                        key={t}
                        type="button"
                        className={`obj__target ${fieldForm.lookupTarget === t ? 'obj__target--active' : ''}`}
                        onClick={() => setFieldForm((prev) => ({ ...prev, lookupTarget: t }))}
                      >
                        <span className="obj__nav-icon">{OBJECT_ICONS[t]}</span>
                        {OBJECT_LABELS[t]}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="obj__preview">
                <span className="obj__preview-tag">Preview</span>
                <span className="obj__preview-label">{fieldForm.label.trim() || 'Field name'}</span>
                <div className="obj__preview-input">
                  {fieldForm.type === 'dropdown'
                    ? dropdownOptions.map((o) => o.trim()).filter(Boolean)[0] || 'Choose…'
                    : fieldForm.type === 'lookup'
                      ? `Search ${(OBJECT_LABELS[fieldForm.lookupTarget] || '').toLowerCase()}s…`
                      : FIELD_TYPES.find((t) => t.value === fieldForm.type)?.example}
                  {(fieldForm.type === 'dropdown' || fieldForm.type === 'date' || fieldForm.type === 'lookup') && (
                    <span className="obj__preview-icon">{FIELD_TYPE_ICONS[fieldForm.type]}</span>
                  )}
                </div>
              </div>
            </div>
            <div className="admin__modal-actions">
              <button type="button" className="admin__btn-secondary" onClick={() => setShowFieldForm(false)}>Cancel</button>
              <button type="submit" className="admin__btn-primary" disabled={savingField}>{savingField ? 'Saving…' : 'Add field'}</button>
            </div>
          </form>
        </div>
      )}

      {/* Edit built-in options modal */}
      {editingBuiltIn && (
        <div className="admin__modal-backdrop" onClick={() => setEditingBuiltIn(null)}>
          <div className="admin__modal" onClick={(e) => e.stopPropagation()}>
            <div className="admin__modal-scroll">
              <h3 className="admin__modal-title">Edit options - {editingBuiltIn.label}</h3>
              <p className="admin__hint" style={{ marginBottom: 16 }}>
                These options will appear as dropdown choices when creating or editing an agreement.
              </p>
              <div className="admin__options-builder">
                <label className="admin__label">Options</label>
                {builtInOptions.map((opt, index) => (
                  <div className="admin__option-row" key={index}>
                    <input className="admin__input admin__input--option" placeholder={`Option ${index + 1}`} value={opt} onChange={(e) => handleBuiltInOptionChange(index, e.target.value)} />
                    {builtInOptions.length > 1 && (
                      <button type="button" className="admin__option-remove" onClick={() => handleRemoveBuiltInOption(index)}>✕</button>
                    )}
                  </div>
                ))}
                <button type="button" className="admin__add-option-btn" onClick={handleAddBuiltInOption}>+ Add option</button>
              </div>
            </div>
            <div className="admin__modal-actions">
              <button type="button" className="admin__btn-secondary" onClick={() => setEditingBuiltIn(null)}>Cancel</button>
              <button className="admin__btn-primary" disabled={savingBuiltIn} onClick={handleSaveBuiltIn}>
                {savingBuiltIn ? 'Saving…' : 'Save options'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Type → Subtype mapping modal */}
      {showMapModal && objectType === 'agreement' && (
        <div className="admin__modal-backdrop" onClick={() => setShowMapModal(false)}>
          <div className="admin__modal admin__modal--wide" onClick={(e) => e.stopPropagation()}>
            <div className="admin__modal-scroll">
              <h3 className="admin__modal-title">Type → Subtype mapping</h3>
              <p className="admin__hint" style={{ marginBottom: 20 }}>
                For each agreement type, define which subtypes are available. Configure agreement types first if the list is empty.
              </p>

              {configuredTypes.length === 0 ? (
                <p className="admin__empty">Configure agreement types first before setting up the mapping.</p>
              ) : (
                configuredTypes.map((type) => (
                  <div key={type} className="admin__map-group">
                    <p className="admin__map-type-label">{type}</p>
                    <div className="admin__options-builder">
                      {(typeSubtypeMap[type] || []).map((sub, index) => (
                        <div className="admin__option-row" key={index}>
                          <input
                            className="admin__input admin__input--option"
                            placeholder={`Subtype ${index + 1}`}
                            value={sub}
                            onChange={(e) => handleMapSubtypeChange(type, index, e.target.value)}
                          />
                          <button type="button" className="admin__option-remove" onClick={() => handleRemoveMapSubtype(type, index)}>✕</button>
                        </div>
                      ))}
                      <button type="button" className="admin__add-option-btn" onClick={() => handleAddMapSubtype(type)}>
                        + Add subtype for {type}
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
            <div className="admin__modal-actions">
              <button className="admin__btn-secondary" onClick={() => setShowMapModal(false)}>Cancel</button>
              <button className="admin__btn-primary" disabled={savingMap} onClick={handleSaveMap}>
                {savingMap ? 'Saving…' : 'Save mapping'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default AdminScreen;