'use client';

import AuthWrapper from '../components/AuthWrapper';
import TeamDashboard from '../components/worklog/TeamDashboard';

const ROLES = ['supervisor', 'executive', 'admin'];
export default function TeamPage() {
  return <AuthWrapper allowedRoles={ROLES}><TeamDashboard /></AuthWrapper>;
}
