'use client';

import AuthWrapper from '../components/AuthWrapper';
import EmployeeLeaveDashboard from '../components/EmployeeLeaveDashboard';

// Time off: everybody's own leave and WFH, and the team calendar. Approving other people's leave is under /leave-approvals.
export default function LeaveDashboard() {
  return <AuthWrapper><div className="ui-page"><EmployeeLeaveDashboard /></div></AuthWrapper>;
}
