'use client';

import AuthWrapper from '../components/AuthWrapper';
import PendingLeaveApprovals from '../components/PendingLeaveApprovals';

export default function ApprovalsPage() {
  return (
    <AuthWrapper allowedRoles={['manager', 'hr', 'admin']}>
      <div className="ui-page">
        <PendingLeaveApprovals asPage />
      </div>
    </AuthWrapper>
  );
}


