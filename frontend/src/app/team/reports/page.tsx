'use client';

import AuthWrapper from '../../components/AuthWrapper';
import TeamDsr from '../../components/TeamDsr';

// Managers (project managers) see their team's daily reports. Admin and finance see every employee.
export default function TeamReportsPage() {
  return <AuthWrapper allowedRoles={['manager', 'hr', 'admin', 'finance_manager']}><TeamDsr /></AuthWrapper>;
}
