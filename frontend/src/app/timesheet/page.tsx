'use client';

import AuthWrapper from '../components/AuthWrapper';
import TimesheetDashboard from '../components/TimesheetDashboard';

// Everyone logs their own time here: every account holds the employee role. Other people's timesheets
// (a Manager's team, or everyone for finance and admin) are under /timesheet/overview.
export default function TimesheetPage() {
  return <AuthWrapper><TimesheetDashboard /></AuthWrapper>;
}
