'use client';

import AuthWrapper from '../../components/AuthWrapper';
import TimesheetOverview from '../../components/TimesheetOverview';

// The read-only view of other people's timesheets: a Manager's team, or everyone for finance and admin.
export default function TimesheetOverviewPage() {
  return <AuthWrapper allowedRoles={['manager', 'finance_manager', 'admin']}><TimesheetOverview /></AuthWrapper>;
}
