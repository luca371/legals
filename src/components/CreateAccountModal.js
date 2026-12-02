import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { createAccount, getObjectSchema } from '../supabase';
import { indexObject } from '../embeddingsApi';
import './CreateAccountModal.css';

const STATUS_OPTIONS = ['Active', 'Inactive'];

const EMPTY_FORM = {
  name: '',
  country: '',
  city: '',
  address: '',
  taxRegistrationNumber: '',
  abbreviation: '',
  registeredOffice: '',
  status: 'Active',
};

// Stops events from bubbling (through the React tree) to a form or modal that
// this popup is opened from, e.g. the agreement form behind it.
const stop = (e) => e.stopPropagation();

// The "Create account" popup. Used on Accounts, and on agreement forms so a
// missing account can be added without leaving the page. onCreated(account)
// receives the saved row.
function CreateAccountModal({ onClose, onCreated }) {
  const [form, setForm] = useState(EMPTY_FORM);
  const [customFieldDefs, setCustomFieldDefs] = useState([]);
  const [customValues, setCustomValues] = useState({});
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    getObjectSchema('account')
      .then(setCustomFieldDefs)
      .catch((err) => console.error('Failed to load account schema:', err));
  }, []);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, saving]);

  const handleChange = (e) => {
    const { name, value } = e.target;
    setForm((prev) => ({ ...prev, [name]: value }));
  };

  const handleCustomChange = (fieldId, value) => {
    setCustomValues((prev) => ({ ...prev, [fieldId]: value }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    setError('');
    if (!form.name.trim() || !form.country.trim() || !form.city.trim() || !form.address.trim() || !form.taxRegistrationNumber.trim()) {
      setError('Please fill in all required fields.');
      return;
    }
    setSaving(true);
    try {
      const created = await createAccount({ ...form, customFields: customValues });
      indexObject('account', created.id).catch((err) => console.warn('Background indexing failed:', err));
      await onCreated(created);
      onClose();
    } catch (err) {
      console.error('Failed to save account:', err);
      setError('Something went wrong while saving the account.');
    } finally {
      setSaving(false);
    }
  };

  const renderCustomFieldInput = (field) => {
    const value = customValues[field.id] ?? '';
    const onChange = (e) => handleCustomChange(field.id, e.target.value);
    if (field.type === 'dropdown') {
      return (
        <select className="cam__input" value={value} onChange={onChange}>
          <option value="">- Select -</option>
          {(field.options || []).map((opt) => <option key={opt} value={opt}>{opt}</option>)}
        </select>
      );
    }
    if (field.type === 'number') return <input type="number" className="cam__input" value={value} onChange={onChange} />;
    if (field.type === 'date') return <input type="date" className="cam__input" value={value} onChange={onChange} />;
    return <input type="text" className="cam__input" value={value} onChange={onChange} />;
  };

  return createPortal(
    <div className="cam__backdrop" onClick={(e) => { stop(e); if (!saving) onClose(); }} onSubmit={stop} onKeyDown={stop} onMouseDown={stop}>
      <form className="cam__modal" onClick={stop} onSubmit={handleSubmit}>
        <div className="cam__scroll">
          <h3 className="cam__title">Create account</h3>
          {error && <p className="cam__error">{error}</p>}

          <div className="cam__grid">
            <div className="cam__field cam__field--full">
              <label className="cam__label" htmlFor="cam-name">Account name</label>
              <input id="cam-name" name="name" className="cam__input" value={form.name} onChange={handleChange} required autoFocus />
            </div>
            <div className="cam__field">
              <label className="cam__label" htmlFor="cam-country">Country</label>
              <input id="cam-country" name="country" className="cam__input" value={form.country} onChange={handleChange} required />
            </div>
            <div className="cam__field">
              <label className="cam__label" htmlFor="cam-city">City</label>
              <input id="cam-city" name="city" className="cam__input" value={form.city} onChange={handleChange} required />
            </div>
            <div className="cam__field cam__field--full">
              <label className="cam__label" htmlFor="cam-address">Address</label>
              <input id="cam-address" name="address" className="cam__input" value={form.address} onChange={handleChange} required />
            </div>
            <div className="cam__field">
              <label className="cam__label" htmlFor="cam-tax">Tax registration number</label>
              <input id="cam-tax" name="taxRegistrationNumber" className="cam__input" value={form.taxRegistrationNumber} onChange={handleChange} required />
            </div>
            <div className="cam__field">
              <label className="cam__label" htmlFor="cam-status">Status</label>
              <select id="cam-status" name="status" className="cam__input" value={form.status} onChange={handleChange}>
                {STATUS_OPTIONS.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
            <div className="cam__field">
              <label className="cam__label" htmlFor="cam-abbr">
                Abbreviation <span className="cam__hint">(optional)</span>
              </label>
              <input id="cam-abbr" name="abbreviation" className="cam__input" value={form.abbreviation} onChange={handleChange} />
            </div>
            <div className="cam__field">
              <label className="cam__label" htmlFor="cam-office">
                Registered office <span className="cam__hint">(optional)</span>
              </label>
              <input id="cam-office" name="registeredOffice" className="cam__input" value={form.registeredOffice} onChange={handleChange} />
            </div>
            {customFieldDefs.map((field) => (
              <div key={field.id} className="cam__field">
                <label className="cam__label">{field.label}</label>
                {renderCustomFieldInput(field)}
              </div>
            ))}
          </div>
        </div>

        <div className="cam__actions">
          <button type="button" className="cam__btn-secondary" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="submit" className="cam__btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Create account'}</button>
        </div>
      </form>
    </div>,
    document.body
  );
}

export default CreateAccountModal;
