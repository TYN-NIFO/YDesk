'use client';

import Link from 'next/link';
import { CalendarDays, Users } from 'lucide-react';
import { useGetPendingLeavesQuery, useGetTeamDsrQuery } from '@/lib/api';
import { istToday } from '@/lib/timesheetDays';
import { availabilityOf } from '@/lib/teamAvailability';

// What a manager (project manager) needs to look at today: their team's leave requests, and who is around.
export default function ManagerAttention() {
  const pending = useGetPendingLeavesQuery({ page: 1, limit: 1 });
  const team = useGetTeamDsrQuery({ date: istToday() });
  const leaveCount = pending.data?.pagination?.total ?? 0;
  const items: any[] = team.data?.items || [];
  const here = items.filter(item => !team.data?.dayOff && availabilityOf(item) === 'available').length;
  const card = 'ui-kpi-card transition hover:shadow-md';
  return (
    <section aria-label="Needs your attention" className="ui-kpi-grid">
      <Link href="/leave-approvals" className={card}>
        <span className="ui-kpi-icon ui-tone-yellow" aria-hidden="true"><CalendarDays size={20} /></span>
        <span className="ui-kpi-body"><span className="ui-kpi-label block">{leaveCount === 1 ? 'Leave request waiting' : 'Leave requests waiting'}</span>
          <span className="ui-kpi-value block">{pending.isLoading ? '…' : leaveCount}</span></span>
      </Link>
      <Link href="/team/reports" className={card}>
        <span className="ui-kpi-icon ui-tone-green" aria-hidden="true"><Users size={20} /></span>
        <span className="ui-kpi-body"><span className="ui-kpi-label block">Available today</span>
          <span className="ui-kpi-value block">{team.isLoading ? '…' : team.data ? `${here} of ${items.length}` : '—'}</span></span>
      </Link>
    </section>
  );
}
