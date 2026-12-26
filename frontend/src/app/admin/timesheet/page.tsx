'use client';

import AuthWrapper from '../../components/AuthWrapper';
import TimesheetAdmin from '../../components/worklog/TimesheetAdmin';

const ROLES = ['admin'];
export default function TimesheetAdminPage() {
  return <AuthWrapper allowedRoles={ROLES}><TimesheetAdmin /></AuthWrapper>;
}
