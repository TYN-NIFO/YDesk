'use client';

import AuthWrapper from '../components/AuthWrapper';
import TimesheetDashboard from '../components/TimesheetDashboard';

export default function TimesheetPage() {
  return <AuthWrapper><TimesheetDashboard /></AuthWrapper>;
}
