'use client';

import { useState } from 'react';
import { useSelector } from 'react-redux';
import { RootState } from '@/lib/store';
import AuthWrapper from '../components/AuthWrapper';
import PendingLeaveApprovals from '../components/PendingLeaveApprovals';
import LeaveAnalyticsDashboard from '../components/LeaveAnalyticsDashboard';
import { hasRole } from '@/lib/roles';
import { CalendarDays } from 'lucide-react';
import { PageHeading } from '../components/ui/WorkspaceUI';

// Leave and WFH are approved in two steps: the Manager of the person's team, then the final approver (HR or an admin).
// This page is the approver's side. A person's own leave is under Time off in My workspace.
export default function LeaveApprovalsPage() {
  const { user } = useSelector((state: RootState) => state.auth);
  const [view, setView] = useState('approvals');
  const isAdmin = hasRole(user, 'admin');
  const isFinal = hasRole(user, 'admin', 'hr');
  const sections = isAdmin ? [['approvals', 'Pending approvals'], ['analytics', 'Organisation analytics']] : [];
  return <AuthWrapper allowedRoles={['manager', 'hr', 'admin']}><div className="ui-page">
    <PageHeading
      title="Leave approvals"
      icon={CalendarDays}
      description={view === 'approvals'
        ? `${isFinal
          ? 'Every open request shows here from the day it is sent. A Manager approves first and the request is then marked "Approved by Manager"; you give the final approval after that, or at once for people who have no Manager.'
          : 'Leave requests from your team. You approve first, then the final approver decides.'}${hasRole(user, 'manager') && isFinal ? ' You also see your team\'s requests for your approval.' : ''}`
        : 'Organisation-wide leave figures and the holiday calendar.'} />
    {sections.length > 0 && <nav className="ui-tabs flex flex-wrap gap-7 border-b border-[var(--ui-line)]" aria-label="Leave sections">
      {sections.map(([key, label]) => <button type="button" key={key} aria-current={view === key ? 'page' : undefined} className={`ui-tab whitespace-nowrap border-b-[3px] ${view === key ? 'border-blue-500' : 'border-transparent hover:text-[var(--ui-ink)]'}`} onClick={() => setView(key)}>{label}</button>)}
    </nav>}
    {view === 'analytics' && isAdmin ? <LeaveAnalyticsDashboard userRole="admin" userEmail={user!.email} /> : <PendingLeaveApprovals />}
  </div></AuthWrapper>;
}
