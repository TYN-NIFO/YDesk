'use client';

import AuthWrapper from '../../components/AuthWrapper';
import TimesheetOverview from '../../components/TimesheetOverview';

// The read-only view of other people's timesheets: a Manager's team, or everyone for HR, finance and admin.
export default function TimesheetOverviewPage() {
  return <AuthWrapper allowedRoles={['manager', 'hr', 'finance_manager', 'admin']}><TimesheetOverview /></AuthWrapper>;
}
