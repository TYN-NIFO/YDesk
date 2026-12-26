'use client';

import AuthWrapper from '../components/AuthWrapper';
import InsightsDashboard from '../components/worklog/InsightsDashboard';

const ROLES = ['hr', 'admin'];
export default function InsightsPage() {
  return <AuthWrapper allowedRoles={ROLES}><InsightsDashboard /></AuthWrapper>;
}
