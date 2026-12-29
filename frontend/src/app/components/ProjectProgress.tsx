'use client';

import Pager, { usePaged } from './ui/Pager';
import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useSelector } from 'react-redux';
import { Briefcase, Eye } from 'lucide-react';
import { RootState } from '@/lib/store';
import { useGetProjectProgressListQuery, useGetProjectProgressQuery } from '@/lib/api';
import { PRESETS, daysBetween, hoursText, isDay, istToday, show } from '@/lib/timesheetDays';
import { Dialog, PageHeading } from './ui/WorkspaceUI';
import CategoryChip from './CategoryChip';
import { hasRole } from '@/lib/roles';

// Project progress, built from the timesheets: which projects have hours, who is working on them and what they did.
// Admin and finance manager see every project; anyone else sees the projects they manage.
// It is view only, and never shows what people wrote in their work descriptions.

type ProjectInfo = { _id: string; name: string; code: string | null; active: boolean; client: string | null; manager: { _id: string; name: string | null } | null };
type Row = { project: ProjectInfo; hours: number; people: number; totalHours: number; lastDate: string | null };
type Member = { employee: { _id: string; name: string; email: string | null; active: boolean }; onTeam?: boolean; hours: number; totalHours: number; days: number; lastDate: string | null; activities: { name: string; hours: number }[] };

const MAX_DAYS = 366;
const SEE_ALL = ['admin', 'hr', 'finance_manager'];
const th = 'ui-table-th px-6 py-3 text-left text-xs font-medium uppercase text-gray-500';
const lastText = (day: string | null) => (day ? show(day, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return <div className="rounded-lg border border-gray-200 bg-white px-4 py-3"><p className="text-xs font-medium uppercase text-gray-500">{label}</p><p className="mt-1 text-xl font-semibold text-gray-900">{value}</p>{hint && <p className="text-xs text-gray-500">{hint}</p>}</div>;
}

// Bars that scale to the biggest value. The numbers are always written next to the bar.
function Bars({ rows, empty }: { rows: { label: string; hours: number }[]; empty: string }) {
  const max = Math.max(1, ...rows.map(row => row.hours));
  if (!rows.length) return <p className="text-sm text-gray-500">{empty}</p>;
  return (
    <ul className="space-y-2">{rows.map(row => (
      <li key={row.label} className="flex items-center gap-3 text-sm">
        <span className="w-32 shrink-0 truncate text-gray-700" title={row.label}>{row.label}</span>
        <span className="h-3 flex-1 overflow-hidden rounded-full bg-gray-100"><span className="block h-full rounded-full" style={{ width: `${Math.max(2, (row.hours / max) * 100)}%`, backgroundColor: '#1c365d' }} /></span>
        <span className="w-16 shrink-0 text-right font-medium text-gray-900">{hoursText(row.hours)} h</span>
      </li>))}
    </ul>
  );
}

function ProjectDialog({ row, from, to, onClose }: { row: Row; from: string; to: string; onClose: () => void }) {
  const { data, isLoading, error } = useGetProjectProgressQuery({ id: row.project._id, from, to });
  const members: Member[] = data?.members || [];
  const summary = data?.summary;
  const period = `${show(from, { day: 'numeric', month: 'short' })} – ${show(to, { day: 'numeric', month: 'short', year: 'numeric' })}`;
  return (
    <Dialog extraWide title={row.project.name} description={`${row.project.client ? `${row.project.client} · ` : ''}Manager: ${row.project.manager?.name || 'not assigned'} · View only`} onClose={onClose}>
      {isLoading ? <p className="text-sm text-gray-500">Loading…</p> : error || !data ? <p className="text-sm text-red-600" role="alert">Could not load this project.</p> : (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <Tile label="This week" value={`${hoursText(summary.thisWeek)} h`} />
            <Tile label="This month" value={`${hoursText(summary.thisMonth)} h`} />
            <Tile label="Selected period" value={`${hoursText(summary.hours)} h`} hint={period} />
            <Tile label="Team" value={String(summary.teamSize ?? 0)} hint={`${summary.people} logged hours in this period`} />
            <Tile label="All time" value={`${hoursText(summary.totalHours)} h`} hint={summary.firstDate ? `since ${lastText(summary.firstDate)}` : 'no hours yet'} />
          </div>

          <section>
            <h3 className="mb-2 text-sm font-semibold text-gray-900">Team and who is working on it</h3>
            {members.length === 0 ? <p className="text-sm text-gray-500">Nobody is on this project's team and nobody logged hours in this period.</p> : (
              <div className="overflow-x-auto rounded-lg border border-gray-200">
                <table className="ui-table ui-table-cards min-w-full divide-y divide-gray-200">
                  <thead className="ui-table-head bg-gray-50"><tr>{['Person', 'Hours (period)', 'Share', 'Days', 'Last entry', 'Work done (period)', 'Total on project'].map(head => <th key={head} className={th}>{head}</th>)}</tr></thead>
                  <tbody className="divide-y divide-gray-200 bg-white">{members.map(member => (
                    <tr key={member.employee._id}>
                      <td data-label="Person" className="ui-table-td px-6 py-3 text-sm"><div className="font-medium text-gray-900">{member.employee.name}{!member.employee.active && <span className="ml-2 text-xs font-normal text-gray-500">(inactive)</span>}{member.onTeam === false && <span className="ml-2 text-xs font-normal text-gray-500">(not on the team)</span>}</div>{member.employee.email && <div className="ui-break-anywhere text-xs text-gray-500">{member.employee.email}</div>}</td>
                      <td data-label="Hours (period)" className="ui-table-td px-6 py-3 text-sm font-semibold text-gray-900">{hoursText(member.hours)} h</td>
                      <td data-label="Share" className="ui-table-td px-6 py-3 text-sm text-gray-600">{summary.hours ? `${Math.round((member.hours / summary.hours) * 100)}%` : '—'}</td>
                      <td data-label="Days" className="ui-table-td px-6 py-3 text-sm text-gray-600">{member.days}</td>
                      <td data-label="Last entry" className="ui-table-td px-6 py-3 text-sm text-gray-600">{lastText(member.lastDate)}</td>
                      <td data-label="Work done (period)" className="ui-table-td px-6 py-3 text-sm text-gray-600">{member.activities.map(activity => `${activity.name} ${hoursText(activity.hours)} h`).join(' · ') || '—'}</td>
                      <td data-label="Total on project" className="ui-table-td px-6 py-3 text-sm text-gray-600">{hoursText(member.totalHours)} h</td>
                    </tr>))}</tbody>
                </table>
              </div>)}
          </section>

          <div className="grid gap-6 md:grid-cols-2">
            <section><h3 className="mb-2 text-sm font-semibold text-gray-900">Hours per week</h3>
              <Bars rows={(data.weeks as { start: string; hours: number }[]).map(week => ({ label: `Week of ${show(week.start, { day: 'numeric', month: 'short' })}`, hours: week.hours }))} empty="No hours in this period." /></section>
            <section><h3 className="mb-2 text-sm font-semibold text-gray-900">Kind of work</h3>
              <Bars rows={(data.activities as { name: string; hours: number }[]).map(activity => ({ label: activity.name, hours: activity.hours }))} empty="No hours in this period." /></section>
          </div>
        </div>)}
      <div className="mt-6 flex justify-end"><button className="ui-button ui-button-secondary" onClick={onClose}>Close</button></div>
    </Dialog>
  );
}

export default function ProjectProgress({ embedded = false }: { embedded?: boolean } = {}) {
  const router = useRouter();
  const person = useSelector((state: RootState) => state.auth.user);
  const seeAll = hasRole(person, ...SEE_ALL);
  const isAdmin = hasRole(person, 'admin', 'hr'); // HR assigns project managers too
  const today = istToday();
  const [range, setRange] = useState(() => PRESETS[0].range(today));
  const [search, setSearch] = useState('');
  const [viewing, setViewing] = useState<Row | null>(null);
  const { from, to } = range;
  const problem = !isDay(from) || !isDay(to) ? 'Choose a start and an end date' : from > to ? 'The start date must not be after the end date' : daysBetween(from, to) + 1 > MAX_DAYS ? `Choose at most ${MAX_DAYS} days` : '';
  const { data, isLoading, error } = useGetProjectProgressListQuery({ from, to }, { skip: !!problem });
  const rows: Row[] = useMemo(() => (data?.items || []).filter((row: Row) => !search.trim() || `${row.project.name} ${row.project.code || ''} ${row.project.client || ''} ${row.project.manager?.name || ''}`.toLowerCase().includes(search.trim().toLowerCase())), [data, search]);
  const { visible: pageRows, pager } = usePaged(rows, 20, search);

  return (
    <div className={embedded ? undefined : 'ui-page'}>
      {!embedded && <PageHeading title="Project progress" icon={Briefcase}
        description={seeAll ? 'Hours logged on each project and who is working on it. View only.' : 'The projects you manage: hours logged and who is working on them. View only.'}
        actions={isAdmin && <button className="ui-button ui-button-secondary" onClick={() => router.push('/admin/projects')}>Assign managers</button>} />}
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
        <input aria-label="Search projects" className="ui-control max-w-xs" placeholder="Search projects" value={search} onChange={event => setSearch(event.target.value)} />
      </div>
      {problem && <p className="mb-3 text-sm text-red-600" role="alert">{problem}</p>}

      <div className="ui-panel overflow-x-auto bg-white shadow sm:rounded-md">
        {problem ? null : isLoading ? <p className="p-6 text-sm text-gray-500">Loading…</p> : error ? <p className="p-6 text-sm text-red-600" role="alert">Could not load the projects.</p> : rows.length === 0 ? <p className="p-6 text-sm text-gray-500">{seeAll ? 'No projects found.' : 'You are not managing any project yet. An administrator can assign you one.'}</p> : (
          <table className="ui-table ui-table-cards min-w-full divide-y divide-gray-200">
            <thead className="ui-table-head bg-gray-50"><tr>
              {['Project', 'Client', 'Manager', 'Hours (period)', 'People', 'Total hours', 'Last entry'].map(head => <th key={head} className={th}>{head}</th>)}
              <th className="ui-table-th px-6 py-3 text-right text-xs font-medium uppercase text-gray-500">Progress</th>
            </tr></thead>
            <tbody className="divide-y divide-gray-200 bg-white">{pageRows.map(row => (
              <tr key={row.project._id}>
                <td data-label="Project" className="ui-table-td px-6 py-3 text-sm"><div className="flex flex-wrap items-center gap-2 font-medium text-gray-900"><CategoryChip item={row.project} />{row.project.name}</div>{row.project.code && <div className="text-xs text-gray-500">{row.project.code}</div>}</td>
                <td data-label="Client" className="ui-table-td px-6 py-3 text-sm text-gray-600">{row.project.client || '—'}</td>
                <td data-label="Manager" className="ui-table-td px-6 py-3 text-sm">{row.project.manager ? <span className="text-gray-900">{row.project.manager.name || 'Unknown'}</span> : <span className="text-amber-600">Not assigned</span>}</td>
                <td data-label="Hours (period)" className={`ui-table-td px-6 py-3 text-sm ${row.hours > 0 ? 'font-semibold text-gray-900' : 'text-gray-400'}`}>{row.hours > 0 ? `${hoursText(row.hours)} h` : 'No hours'}</td>
                <td data-label="People" className="ui-table-td px-6 py-3 text-sm text-gray-600">{row.people}</td>
                <td data-label="Total hours" className="ui-table-td px-6 py-3 text-sm text-gray-600">{hoursText(row.totalHours)} h</td>
                <td data-label="Last entry" className="ui-table-td px-6 py-3 text-sm text-gray-600">{lastText(row.lastDate)}</td>
                <td data-label="Actions" className="ui-table-td px-6 py-3 text-right text-sm"><button className="ui-button ui-button-secondary" onClick={() => setViewing(row)} aria-label={`View progress of ${row.project.name}`}><Eye size={16} />View</button></td>
              </tr>))}</tbody>
            <tfoot><tr><td className="px-6 py-3 text-sm font-semibold text-gray-900">Total{search.trim() ? ' (all projects)' : ''}</td><td className="px-6 py-3 text-sm font-semibold text-gray-900" colSpan={7}>{hoursText(data?.totalHours || 0)} h in this period</td></tr></tfoot>
          </table>)}
      </div>
      <Pager {...pager} label="projects" />
      {viewing && <ProjectDialog row={viewing} from={from} to={to} onClose={() => setViewing(null)} />}
    </div>
  );
}
