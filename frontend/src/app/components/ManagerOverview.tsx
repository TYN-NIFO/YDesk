'use client';

import { useState } from 'react';
import Link from 'next/link';
import toast from 'react-hot-toast';
import { Bell, CalendarDays, Clock, Users } from 'lucide-react';
import { useGetPendingLeavesQuery } from '@/lib/api';
import { useRemindTeamMutation } from '@/lib/worklogApi';
import { useGetTeamChaseQuery } from '@/lib/teamChase';
import { addDays, istToday, show } from '@/lib/timesheetDays';
import { isApprovedByManager } from '@/lib/leaveStage';
import { PageHeading } from './ui/WorkspaceUI';
import ManagerAttention from './ManagerAttention';
import LeaveApprovalModal from './LeaveApprovalModal';

// The Manager workspace home. A Manager's job is to approve their team's leave, so that comes first;
// then the people to chase for missing timesheets. A Manager's own expenses, leave and time are in My workspace.
const WINDOW = 7;
const range = (from: string, to: string) => (from === to ? show(from, { day: 'numeric', month: 'short' }) : `${show(from, { day: 'numeric', month: 'short' })} – ${show(to, { day: 'numeric', month: 'short' })}`);

function Waiting() {
  const { data, isLoading, refetch } = useGetPendingLeavesQuery({ page: 1, limit: 5 });
  const [selected, setSelected] = useState<any>(null);
  const leaves: any[] = data?.leaves || [];
  const total = data?.pagination?.total ?? leaves.length;
  return (
    <section className="ui-panel p-5" aria-labelledby="mgr-waiting">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 id="mgr-waiting" className="flex items-center gap-2 text-base font-semibold text-gray-900"><CalendarDays size={16} aria-hidden="true" />Waiting for your approval</h2>
        {total > leaves.length && <Link href="/leave-approvals" className="text-sm font-medium text-blue-700 hover:underline">See all {total}</Link>}
      </div>
      {isLoading ? <p className="text-sm text-gray-500" role="status">Loading…</p> : leaves.length === 0 ? <p className="text-sm text-gray-600">Nothing is waiting for you.</p> : (
        <ul className="divide-y divide-gray-100">{leaves.map(leave => (
          <li key={leave._id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-gray-900">{leave.employeeId?.name} <span className="ml-1 rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-700">{leave.type}</span></p>
              <p className="text-sm text-gray-600">{range(String(leave.startDate).slice(0, 10), String(leave.endDate).slice(0, 10))}{leave.type === 'Permission' && leave.hours ? ` · ${leave.hours} hours` : ''}{isApprovedByManager(leave) ? ' · Approved by Manager' : ''}</p>
            </div>
            {leave.step && <button type="button" className="ui-button ui-button-primary" onClick={() => setSelected(leave)}>Review</button>}
          </li>))}</ul>)}
      <LeaveApprovalModal leave={selected} isOpen={!!selected} onClose={() => setSelected(null)} onSuccess={() => { setSelected(null); refetch(); }} />
    </section>
  );
}

function Chase() {
  const today = istToday();
  const { data, isLoading, isError } = useGetTeamChaseQuery({ from: addDays(today, -(WINDOW - 1)), to: today });
  const [remind, reminding] = useRemindTeamMutation();
  const people = data?.people || [];
  // One reminder per person, for the latest day they have not filled in.
  const send = async (list: typeof people) => {
    const byDay = new Map<string, string[]>();
    list.forEach(person => { const day = person.missing[person.missing.length - 1]; byDay.set(day, [...(byDay.get(day) || []), person.employeeId]); });
    try {
      let sent = 0;
      for (const [date, employeeIds] of byDay) sent += (await remind({ date, employeeIds }).unwrap()).sent;
      toast.success(sent ? `Reminder sent to ${sent} ${sent === 1 ? 'person' : 'people'}` : 'No reminder was sent');
    } catch (error: any) {
      toast.error(error?.data?.error || 'Could not send the reminder');
    }
  };
  return (
    <section className="ui-panel p-5" aria-labelledby="mgr-chase">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 id="mgr-chase" className="flex items-center gap-2 text-base font-semibold text-gray-900"><Clock size={16} aria-hidden="true" />Timesheets to chase</h2>
        <div className="flex items-center gap-3">
          <span className="text-sm text-gray-500">Last {WINDOW} days</span>
          {people.length > 1 && <button type="button" className="ui-button ui-button-secondary" disabled={reminding.isLoading} onClick={() => send(people)}><Bell size={16} />Remind everyone</button>}
        </div>
      </div>
      {isLoading ? <p className="text-sm text-gray-500" role="status">Loading…</p> : isError ? <p className="text-sm text-red-600" role="alert">Could not load the team.</p> : people.length === 0
        ? <p className="flex items-center gap-2 text-sm text-gray-600"><Users size={16} aria-hidden="true" />Everyone has filled in their timesheet.</p> : (
        <ul className="divide-y divide-gray-100">{people.map(person => (
          <li key={person.employeeId} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-gray-900">{person.name}</p>
              <p className="text-sm text-gray-600">{person.missing.length} {person.missing.length === 1 ? 'day' : 'days'} missing: {person.missing.slice(-4).map(day => show(day, { day: 'numeric', month: 'short' })).join(', ')}{person.missing.length > 4 ? ' and earlier' : ''}</p>
            </div>
            <button type="button" className="ui-button ui-button-secondary" disabled={reminding.isLoading} onClick={() => send([person])} aria-label={`Remind ${person.name}`}><Bell size={16} />Remind</button>
          </li>))}</ul>)}
    </section>
  );
}

export default function ManagerOverview() {
  return (
    <div className="ui-page">
      <PageHeading title="Manager workspace" description="Your team's leave requests, and who still owes a timesheet. Your own requests are in My workspace." icon={Users} />
      <ManagerAttention />
      <div className="mt-6 grid gap-6 lg:grid-cols-2"><Waiting /><Chase /></div>
    </div>
  );
}
