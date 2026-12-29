'use client';

import Link from 'next/link';
import { CalendarDays, ClipboardList } from 'lucide-react';
import { useGetPendingLeavesQuery, useGetTeamDsrQuery } from '@/lib/api';
import { istToday } from '@/lib/timesheetDays';

// What a manager (project manager) needs to look at today: their team's leave requests and the reports still missing.
export default function ManagerAttention() {
  const pending = useGetPendingLeavesQuery({ page: 1, limit: 1 });
  const team = useGetTeamDsrQuery({ date: istToday() });
  const leaveCount = pending.data?.pagination?.total ?? 0;
  const summary = team.data?.summary;
  const card = 'ui-kpi-card transition hover:shadow-md';
  return (
    <section aria-label="Needs your attention" className="ui-kpi-grid">
      <Link href="/leave-approvals" className={card}>
        <span className="ui-kpi-icon ui-tone-yellow" aria-hidden="true"><CalendarDays size={20} /></span>
        <span className="ui-kpi-body"><span className="ui-kpi-label block">{leaveCount === 1 ? 'Leave request waiting' : 'Leave requests waiting'}</span>
          <span className="ui-kpi-value block">{pending.isLoading ? '…' : leaveCount}</span></span>
      </Link>
      <Link href="/team/reports" className={card}>
        <span className="ui-kpi-icon ui-tone-blue" aria-hidden="true"><ClipboardList size={20} /></span>
        <span className="ui-kpi-body"><span className="ui-kpi-label block">Reported today{summary?.missing ? ` · ${summary.missing} not yet` : ''}</span>
          <span className="ui-kpi-value block">{team.isLoading ? '…' : summary ? `${summary.reported} of ${summary.people}` : '—'}</span></span>
      </Link>
    </section>
  );
}
