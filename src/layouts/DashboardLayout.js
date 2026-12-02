import { useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import Sidebar from '../components/Sidebar';
import GuidedTour from '../components/GuidedTour';
import NotificationBell from '../components/NotificationBell';
import AskELabel from '../components/AskELabel';
import { logout } from '../supabase';
import { useAuth } from '../AuthContext';
import './DashboardLayout.css';

const SECTION_LABELS = {
  agreements: 'Agreements',
  accounts: 'Accounts',
  dashboards: 'Dashboards',
  tasks: 'Tasks',
  draft: 'Draft with AI',
  templates: 'Template build',
  'ask-ai': <AskELabel />,
  settings: 'Settings',
  admin: 'Admin',
};

function DashboardLayout({ user, isAdmin }) {
  const { canWrite } = useAuth();
  const location = useLocation();
  const [collapsed, setCollapsed] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const currentKey = location.pathname.split('/dashboard/')[1] || 'agreements';
  const sectionTitle = SECTION_LABELS[currentKey] || 'Dashboard';

  const handleLogout = async () => {
    try {
      await logout();
      // onAuthStateChange in App.js picks this up and redirects to /
    } catch (err) {
      console.error('Logout failed:', err);
    }
  };

  // Supabase users don't have `displayName` like Firebase did — the name
  // comes from user_metadata (populated by whichever provider was used,
  // e.g. Google's "full_name"). Falls back to email if metadata is missing
  // (e.g. plain email/password signups with no name set).
  const displayName = user?.user_metadata?.full_name || user?.email || 'User';

  return (
    <div className="dashboard">
      <Sidebar
        collapsed={collapsed}
        onToggle={() => setCollapsed((prev) => !prev)}
        isAdmin={isAdmin}
      />

      <div className="dashboard__main">
        <header className="dashboard__topbar">
          <h1 className="dashboard__section-title">{sectionTitle}</h1>

          <div className="dashboard__user">
            <button
              type="button"
              className="dashboard__tour"
              data-tour="tour-button"
              onClick={() => setTourOpen(true)}
            >
              Take the tour
            </button>
            {canWrite && <span data-tour="notifications" className="dashboard__bell-anchor"><NotificationBell /></span>}
            <span className="dashboard__user-name">{displayName}</span>
            <button className="dashboard__logout" onClick={handleLogout}>
              Log out
            </button>
          </div>
        </header>

        <main className="dashboard__content">
          <Outlet context={{ isAdmin }} />
        </main>
      </div>

      <GuidedTour
        open={tourOpen}
        onClose={() => setTourOpen(false)}
      />
    </div>
  );
}

export default DashboardLayout;