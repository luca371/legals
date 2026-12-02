import { useState } from 'react';
import CreateAccountModal from './CreateAccountModal';
import './CreateAccountLink.css';

// "Can't find the account? Create one here" under an account picker. Opens the
// create-account popup on top of the current form, so nothing typed is lost;
// onCreated(account) lets the form reload its list and pick the new account.
export function CreateAccountLink({ onCreated }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="cal__link" onClick={() => setOpen(true)}>
        Can't find the account? Create one here
      </button>
      {open && <CreateAccountModal onClose={() => setOpen(false)} onCreated={onCreated} />}
    </>
  );
}
