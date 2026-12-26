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
  const card = 'ui-panel flex items-center gap-4 p-4 transition hover:shadow-md';
  return (
    <section aria-label="Needs your attention" className="mb-8 grid gap-4 md:grid-cols-2">
      <Link href="/leave-approvals" className={card}>
        <span className="rounded-full bg-yellow-100 p-3 text-yellow-700"><CalendarDays size={20} /></span>
        <span><span className="block text-2xl font-semibold text-gray-900">{pending.isLoading ? '…' : leaveCount}</span>
          <span className="text-sm text-gray-600">{leaveCount === 1 ? 'leave request from your team is waiting' : 'leave requests from your team are waiting'}</span></span>
      </Link>
      <Link href="/team/reports" className={card}>
        <span className="rounded-full bg-blue-100 p-3 text-blue-700"><ClipboardList size={20} /></span>
        <span><span className="block text-2xl font-semibold text-gray-900">{team.isLoading ? '…' : summary ? `${summary.reported} of ${summary.people}` : '—'}</span>
          <span className="text-sm text-gray-600">{summary ? `team members have reported today${summary.missing ? ` · ${summary.missing} not yet` : ''}` : 'team reports'}</span></span>
      </Link>
    </section>
  );
}
