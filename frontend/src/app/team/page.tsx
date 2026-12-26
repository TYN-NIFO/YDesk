'use client';

import AuthWrapper from '../components/AuthWrapper';
import TeamDashboard from '../components/worklog/TeamDashboard';

// Who has updated today, reminders, blockers and workload. Managers see the people assigned to them; HR and admin see everyone.
export default function TeamPage() {
  return <AuthWrapper allowedRoles={['manager', 'hr', 'admin']}><TeamDashboard /></AuthWrapper>;
}
