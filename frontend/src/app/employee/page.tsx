'use client';

import AuthWrapper from '../components/AuthWrapper';
import EmployeeDashboard from '../components/EmployeeDashboard';

export default function EmployeePage() {
  return (
    <AuthWrapper allowedRoles={['employee']}>
      <EmployeeDashboard />
    </AuthWrapper>
  );
}
