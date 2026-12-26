'use client';

import AuthWrapper from '../components/AuthWrapper';
import ManagerOverview from '../components/ManagerOverview';

export default function ManagerPage() {
  return <AuthWrapper allowedRoles={['manager']}><ManagerOverview /></AuthWrapper>;
}
