'use client';

import Pager, { usePaged } from './ui/Pager';
import { useState } from 'react';
import { AlertCircle, CalendarDays, CheckCircle, ClipboardList, ChevronLeft, ChevronRight, Users, type LucideIcon } from 'lucide-react';
import { useGetTeamDsrQuery } from '@/lib/api';
import { addDays, hoursText, isDay, istToday, show } from '@/lib/timesheetDays';
import { PageHeading } from './ui/WorkspaceUI';

// The team's daily status report (DSR) for one day. A manager (project manager) sees the people on their projects;
// it is view only. People on approved leave, holidays and weekends are not listed as missing.

type Entry = { _id: string; hours: number; description: string; taskRef?: string | null; project: { name: string } | null; activity: { name: string } | null };
type Item = { employee: { _id: string; name: string; email: string }; status: 'reported' | 'missing' | 'leave' | 'off'; hours: number; entries: Entry[]; leave: { type: string; fullDay: boolean } | null };

const BADGE: Record<Item['status'], { label: string; className: string }> = {
  reported: { label: 'Reported', className: 'bg-green-100 text-green-800' },
  missing: { label: 'Not reported', className: 'bg-red-100 text-red-800' },
  leave: { label: 'On leave', className: 'bg-blue-100 text-blue-800' },
  off: { label: 'Day off', className: 'bg-gray-100 text-gray-700' }
};

function Tile({ label, value, icon: Icon, tone }: { label: string; value: string; icon: LucideIcon; tone: string }) {
  return <div className="ui-kpi-card"><span className={`ui-kpi-icon ui-tone-${tone}`} aria-hidden="true"><Icon size={18} /></span><div className="ui-kpi-body"><p className="ui-kpi-label">{label}</p><p className="ui-kpi-value">{value}</p></div></div>;
}

export default function TeamDsr() {
  const today = istToday();
  const [date, setDate] = useState(today);
  const [onlyMissing, setOnlyMissing] = useState(false);
  const { data, isLoading, error } = useGetTeamDsrQuery({ date });
  const filtered: Item[] = (data?.items || []).filter((item: Item) => !onlyMissing || item.status === 'missing');
  const { visible: items, pager } = usePaged(filtered, 20, `${date}|${onlyMissing}`);
  const summary = data?.summary;
  const go = (next: string) => { if (isDay(next) && next <= today) setDate(next); };

  return (
    <div className="ui-page">
      <PageHeading title="Team reports" description="What your team reported for the day. View only." icon={ClipboardList} />
      <div className="mb-6 flex flex-wrap items-center gap-3">
        {/* The arrows stay on the same line as the date, even on a narrow phone. */}
        <div className="flex min-w-0 items-center gap-2">
          <button type="button" className="ui-button ui-button-secondary shrink-0" aria-label="Previous day" onClick={() => go(addDays(date, -1))}><ChevronLeft size={16} /></button>
          <input type="date" aria-label="Day" className="ui-control min-w-0" style={{ width: '11rem' }} value={date} max={today} onChange={event => go(event.target.value)} />
          <button type="button" className="ui-button ui-button-secondary shrink-0" aria-label="Next day" disabled={date >= today} onClick={() => go(addDays(date, 1))}><ChevronRight size={16} /></button>
        </div>
        {date !== today && <button type="button" className="ui-button ui-button-secondary" onClick={() => setDate(today)}>Today</button>}
        <span className="text-sm font-medium text-gray-700">{show(date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}{data?.dayOff ? ` · ${data.dayOff}` : ''}</span>
        <label className="ml-auto flex min-h-10 cursor-pointer items-center gap-2 text-sm text-gray-700"><input type="checkbox" className="h-5 w-5" checked={onlyMissing} onChange={event => setOnlyMissing(event.target.checked)} />Only people who have not reported</label>
      </div>

      {isLoading ? <p className="text-sm text-gray-500">Loading…</p> : error || !data ? <p className="text-sm text-red-600" role="alert">Could not load the team reports.</p> : (<>
        <div className="ui-kpi-grid mb-6">
          <Tile label="Team" value={String(summary.people)} icon={Users} tone="slate" />
          <Tile label="Reported" value={String(summary.reported)} icon={CheckCircle} tone="green" />
          <Tile label="Not reported" value={String(summary.missing)} icon={AlertCircle} tone="red" />
          <Tile label="On leave" value={String(summary.onLeave)} icon={CalendarDays} tone="yellow" />
        </div>
        {summary.people === 0 ? <p className="ui-panel p-6 text-sm text-gray-600">Nobody is on your team yet. An administrator adds people to the projects you manage.</p>
          : filtered.length === 0 ? <p className="ui-panel p-6 text-sm text-gray-600">Everyone has reported.</p> : (
          <ul className="space-y-4">{items.map(item => (
            <li key={item.employee._id} className="ui-panel p-4">
              <div className="flex flex-wrap items-center gap-3">
                <h2 className="text-base font-semibold text-gray-900">{item.employee.name}</h2>
                <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${BADGE[item.status].className}`}>{BADGE[item.status].label}</span>
                {item.leave && <span className="text-xs text-gray-600">{item.leave.type}{item.leave.fullDay ? '' : ' (part of the day)'}</span>}
                {item.status === 'reported' && <span className="ml-auto text-sm font-semibold text-gray-900">{hoursText(item.hours)} h</span>}
              </div>
              {item.entries.length > 0 && <ul className="mt-3 divide-y divide-gray-100">{item.entries.map(entry => (
                // On a phone the note takes its own full-width line under project, activity and hours.
                <li key={entry._id} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 py-2 text-sm">
                  <span className="min-w-0 break-words font-medium text-gray-900 sm:w-48 sm:shrink-0">{entry.project?.name || 'Project'}</span>
                  <span className="min-w-0 break-words text-gray-600 sm:w-40 sm:shrink-0">{entry.activity?.name || 'Activity'}</span>
                  <span className="shrink-0 font-semibold text-gray-900 sm:w-14">{hoursText(entry.hours)} h</span>
                  <span className="min-w-0 basis-full break-words text-gray-700 sm:basis-48 sm:grow">{entry.description}{entry.taskRef ? <span className="ml-2 text-xs text-gray-500">#{entry.taskRef}</span> : null}</span>
                </li>))}</ul>}
            </li>))}
          </ul>)}
        <Pager {...pager} label="people" />
      </>)}
    </div>
  );
}
