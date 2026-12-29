'use client';

import AuthWrapper from '../../components/AuthWrapper';
import TeamAvailability from '../../components/TeamAvailability';

// Who on the team is available today. A Manager sees the people on their projects; Admin, HR and Finance see everyone.
export default function TeamAvailabilityPage() {
  return <AuthWrapper allowedRoles={['manager', 'hr', 'admin', 'finance_manager']}><TeamAvailability /></AuthWrapper>;
}
