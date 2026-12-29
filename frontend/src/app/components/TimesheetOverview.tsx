'use client';

import Pager, { usePaged } from './ui/Pager';
import { useMemo, useState } from 'react';
import { useSelector } from 'react-redux';
import toast from 'react-hot-toast';
import { ChevronLeft, ChevronRight, Clock, Download, Eye } from 'lucide-react';
import { RootState } from '@/lib/store';
import { useGetTimesheetSummaryQuery, useGetEmployeeTimesheetQuery } from '@/lib/api';
import { PRESETS, addDays, daysBetween, hoursText, isDay, istToday, show, weekStart } from '@/lib/timesheetDays';
import { Dialog, PageHeading } from './ui/WorkspaceUI';
import CategoryChip from './CategoryChip';
import { hasRole } from '@/lib/roles';

// Everyone except employees sees timesheets here: a summary of each employee's hours, and each employee's
// sheet to read. Nothing on this screen changes an entry. Only employees log time.

type Person = { _id: string; name: string; email: string };
type Row = { employee: Person; hours: number; entries: number; days: number; lastDate: string | null };
type Entry = { _id: string; date: string; taskRef: string; hours: number; description: string; source: 'web' | 'bot'; project: { name: string } | null; activity: { name: string } | null };

const MAX_DAYS = 366;
const EXPORT_ROLES = ['admin', 'hr', 'finance_manager'];

// One week at a time (Monday to Sunday). Previous and Next move between weeks; Next stops at the current week.
function SheetDialog({ person, startAt, onClose }: { person: Person; startAt: string; onClose: () => void }) {
  const today = istToday();
  const thisWeek = weekStart(today);
  const [week, setWeek] = useState(() => weekStart(startAt > today ? today : startAt));
  const weekEnd = addDays(week, 6);
  const { data, isLoading, isFetching, error } = useGetEmployeeTimesheetQuery({ id: person._id, from: week, to: weekEnd });
  const items: Entry[] = data?.items || [];
  const totals: Record<string, number> = data?.totals || {};
  const dayList = Array.from({ length: 7 }, (_, index) => addDays(week, index));
  const loggedDays = dayList.filter(day => totals[day] > 0).length;
  const label = `${show(week, { day: 'numeric', month: 'short' })} – ${show(weekEnd, { day: 'numeric', month: 'short', year: 'numeric' })}`;
  const arrow = 'ui-button ui-button-secondary disabled:cursor-not-allowed disabled:opacity-40';
  return (
    <Dialog wide title={`${person.name}'s timesheet`} description="Week by week · view only" onClose={onClose}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-gray-200 bg-gray-50 px-4 py-3">
        <button className={arrow} onClick={() => setWeek(addDays(week, -7))} aria-label="Previous week"><ChevronLeft size={16} />Previous</button>
        <div className="text-center">
          <p className="text-sm font-semibold text-gray-900" aria-live="polite">{label}{week === thisWeek && <span className="ml-2 rounded-full bg-blue-100 px-2 py-0.5 text-xs font-medium text-blue-700">This week</span>}</p>
          <p className="text-xs text-gray-600">{isLoading ? 'Loading…' : error ? 'Could not load' : <><strong>{hoursText(data?.totalHours || 0)} h</strong> · {loggedDays} {loggedDays === 1 ? 'day' : 'days'} logged</>}</p>
        </div>
        <div className="flex gap-2">
          {week !== thisWeek && <button className="ui-button ui-button-secondary" onClick={() => setWeek(thisWeek)}>This week</button>}
          <button className={arrow} onClick={() => setWeek(addDays(week, 7))} disabled={week >= thisWeek} aria-label="Next week">Next<ChevronRight size={16} /></button>
        </div>
      </div>
      {error ? <p className="text-sm text-red-600" role="alert">Could not load this timesheet.</p> : (
        <div className={`space-y-3 ${isFetching && !isLoading ? 'opacity-60' : ''}`}>
          {dayList.map(day => {
            const dayEntries = items.filter(entry => entry.date === day);
            const weekend = [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());
            return (
              <section key={day} className={`rounded-lg border px-4 py-3 ${dayEntries.length ? 'border-gray-200 bg-white' : 'border-gray-100 bg-gray-50'}`}>
                <h3 className="flex justify-between text-sm font-semibold text-gray-900">
                  <span>{show(day, { weekday: 'long', day: 'numeric', month: 'short' })}{day === today && <span className="ml-2 text-xs font-medium text-blue-700">Today</span>}</span>
                  <span className={dayEntries.length ? '' : 'font-normal text-gray-400'}>{dayEntries.length ? `${hoursText(totals[day] || 0)} h` : day > today ? '' : weekend ? 'Weekend' : 'No hours'}</span>
                </h3>
                {dayEntries.length > 0 && (
                  <ul className="mt-1 divide-y divide-gray-100">
                    {dayEntries.map(entry => (
                      <li key={entry._id} className="flex flex-wrap items-start justify-between gap-3 py-2">
                        <div className="min-w-0 flex-1">
                          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium text-gray-900"><CategoryChip item={entry.project} />{entry.project?.name || '—'} <span className="text-gray-400">·</span> {entry.activity?.name || '—'}{entry.taskRef && <span className="text-xs text-gray-500">Task {entry.taskRef}</span>}</p>
                          <p className="mt-1 whitespace-pre-wrap break-words text-sm text-gray-600">{entry.description}</p>
                          {entry.source === 'bot' && <p className="mt-1 text-xs text-gray-500">Added from Chat</p>}
                        </div>
                        <span className="text-sm font-semibold text-gray-900">{hoursText(entry.hours)} h</span>
                      </li>))}
                  </ul>)}
              </section>);
          })}
        </div>)}
      <div className="mt-6 flex justify-end"><button className="ui-button ui-button-secondary" onClick={onClose}>Close</button></div>
    </Dialog>
  );
}

export default function TimesheetOverview({ above }: { above?: React.ReactNode } = {}) {
  const { user, accessToken } = useSelector((state: RootState) => state.auth);
  const today = istToday();
  const [range, setRange] = useState(() => PRESETS[0].range(today));
  const [search, setSearch] = useState('');
  const [viewing, setViewing] = useState<Person | null>(null);
  const [exporting, setExporting] = useState(false);
  const { from, to } = range;
  const problem = !isDay(from) || !isDay(to) ? 'Choose a start and an end date' : from > to ? 'The start date must not be after the end date' : daysBetween(from, to) + 1 > MAX_DAYS ? `Choose at most ${MAX_DAYS} days` : '';
  const { data, isLoading, isFetching, error } = useGetTimesheetSummaryQuery({ from, to }, { skip: !!problem });
  const rows: Row[] = useMemo(() => (data?.items || []).filter((row: Row) => !search.trim() || `${row.employee.name} ${row.employee.email}`.toLowerCase().includes(search.trim().toLowerCase())), [data, search]);
  const { visible: pageRows, pager } = usePaged(rows, 20, search);
  const canExport = hasRole(user, ...EXPORT_ROLES);
  // A Manager who is not also finance or admin sees only their own team.
  const team = hasRole(user, 'manager') && !hasRole(user, 'admin', 'hr', 'finance_manager');

  const exportFile = async () => {
    setExporting(true);
    try {
      const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000/api';
      const response = await fetch(`${base}/timesheets/export?from=${from}&to=${to}`, { headers: { authorization: `Bearer ${accessToken}` }, credentials: 'include' });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'Export failed');
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = `YDesk-timesheet_${from}_to_${to}.xlsx`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (failure: any) {
      toast.error(failure?.message || 'Export failed');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="ui-page">
      <PageHeading title="Timesheets" icon={Clock}
        description={team ? "Your team's logged hours. View only: employees log their own time." : "Each employee's logged hours. View only: employees log their own time."}
        actions={canExport && <button className="ui-button ui-button-primary" onClick={exportFile} disabled={exporting || !!problem}><Download size={16} />{exporting ? 'Preparing…' : 'Export to Excel'}</button>} />
      {above}

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Period">
          {PRESETS.map(preset => {
            const value = preset.range(today);
            const active = value.from === from && value.to === to;
            return <button key={preset.id} className={`ui-button ${active ? 'ui-button-primary' : 'ui-button-secondary'}`} aria-pressed={active} onClick={() => setRange(value)}>{preset.label}</button>;
          })}
        </div>
        <label className="text-sm text-gray-700">From<input type="date" className="ui-control ml-2 inline-block w-auto" value={from} max={to || undefined} onChange={event => setRange({ from: event.target.value, to })} /></label>
        <label className="text-sm text-gray-700">To<input type="date" className="ui-control ml-2 inline-block w-auto" value={to} min={from || undefined} onChange={event => setRange({ from, to: event.target.value })} /></label>
        <input aria-label="Search employees" className="ui-control max-w-xs" placeholder="Search employees" value={search} onChange={event => setSearch(event.target.value)} />
      </div>
      {problem && <p className="mb-3 text-sm text-red-600" role="alert">{problem}</p>}

      <div className="ui-panel overflow-x-auto bg-white shadow sm:rounded-md">
        {problem ? null : isLoading ? <p className="p-6 text-sm text-gray-500">Loading…</p> : error ? <p className="p-6 text-sm text-red-600" role="alert">Could not load the timesheets.</p> : rows.length === 0 ? <p className="p-6 text-sm text-gray-500">{team ? 'No employees are assigned to you yet.' : 'No employees found.'}</p> : (
          <table className="ui-table ui-table-cards min-w-full divide-y divide-gray-200">
            <thead className="ui-table-head bg-gray-50"><tr>
              {['Employee', 'Hours', 'Days logged', 'Entries', 'Last entry'].map(head => <th key={head} className="ui-table-th px-6 py-3 text-left text-xs font-medium uppercase text-gray-500">{head}</th>)}
              <th className="ui-table-th px-6 py-3 text-right text-xs font-medium uppercase text-gray-500">Sheet</th>
            </tr></thead>
            <tbody className="divide-y divide-gray-200 bg-white">
              {pageRows.map(row => (
                <tr key={row.employee._id}>
                  <td data-label="Employee" className="ui-table-td px-6 py-3 text-sm"><div className="font-medium text-gray-900">{row.employee.name}</div><div className="ui-break-anywhere text-xs text-gray-500">{row.employee.email}</div></td>
                  <td data-label="Hours" className={`ui-table-td px-6 py-3 text-sm ${row.hours > 0 ? 'font-semibold text-gray-900' : 'text-amber-600'}`}>{row.hours > 0 ? `${hoursText(row.hours)} h` : 'No hours'}</td>
                  <td data-label="Days logged" className="ui-table-td px-6 py-3 text-sm text-gray-600">{row.days}</td>
                  <td data-label="Entries" className="ui-table-td px-6 py-3 text-sm text-gray-600">{row.entries}</td>
                  <td data-label="Last entry" className="ui-table-td px-6 py-3 text-sm text-gray-600">{row.lastDate ? show(row.lastDate, { day: 'numeric', month: 'short' }) : '—'}</td>
                  <td data-label="Actions" className="ui-table-td px-6 py-3 text-right text-sm"><button className="ui-button ui-button-secondary" onClick={() => setViewing(row.employee)} aria-label={`View ${row.employee.name}'s timesheet`}><Eye size={16} />View</button></td>
                </tr>))}
            </tbody>
            <tfoot><tr><td className="px-6 py-3 text-sm font-semibold text-gray-900">Total{search.trim() ? ' (all employees)' : ''}</td><td className="px-6 py-3 text-sm font-semibold text-gray-900" colSpan={5}>{hoursText(data?.totalHours || 0)} h</td></tr></tfoot>
          </table>)}
      </div>
      <Pager {...pager} label="people" />
      {isFetching && !isLoading && <p className="sr-only" role="status">Updating…</p>}
      {viewing && <SheetDialog person={viewing} startAt={to} onClose={() => setViewing(null)} />}
    </div>
  );
}
