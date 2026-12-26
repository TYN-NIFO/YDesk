'use client';

import { useState } from 'react';
import { useSelector } from 'react-redux';
import { RootState } from '@/lib/store';
import AuthWrapper from '../components/AuthWrapper';
import PendingLeaveApprovals from '../components/PendingLeaveApprovals';
import LeaveAnalyticsDashboard from '../components/LeaveAnalyticsDashboard';
import HolidayConfiguration from '../components/HolidayConfiguration';
import { hasRole } from '@/lib/roles';

// Leave and WFH are approved in two steps: the Manager of the person's team, then the final approver (HR or an admin).
// This page is the approver's side. A person's own leave is under Time off in My workspace.
export default function LeaveApprovalsPage() {
  const { user } = useSelector((state: RootState) => state.auth);
  const [view, setView] = useState('approvals');
  const isAdmin = hasRole(user, 'admin');
  const isFinal = hasRole(user, 'admin', 'hr');
  const sections = isAdmin ? [['approvals', 'Pending approvals'], ['analytics', 'Organisation analytics'], ['holidays', 'Holidays']] : [];
  return <AuthWrapper allowedRoles={['manager', 'hr', 'admin']}><div className="ui-page">
    {sections.length > 0 && <nav className="ui-toolbar mb-6 flex flex-wrap gap-2" aria-label="Leave sections">
      {sections.map(([key, label]) => <button type="button" key={key} aria-pressed={view === key} className={`ui-button ${view === key ? 'ui-button-primary' : 'ui-button-secondary'}`} onClick={() => setView(key)}>{label}</button>)}
    </nav>}
    {view === 'approvals' && <p className="mb-4 text-sm text-gray-600">{isFinal
      ? 'Managers approve their team\'s leave first. Here you give the final approval: requests a Manager has approved, and requests from people who have no Manager.'
      : 'Leave requests from your team. You approve first, then the final approver decides.'}{hasRole(user, 'manager') && isFinal ? ' You also see your team\'s requests for your approval.' : ''}</p>}
    {view === 'analytics' && isAdmin ? <LeaveAnalyticsDashboard userRole={user!.role} userEmail={user!.email} /> : view === 'holidays' && isAdmin ? <HolidayConfiguration /> : <PendingLeaveApprovals />}
  </div></AuthWrapper>;
}
