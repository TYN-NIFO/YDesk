'use client';

import { useState } from 'react';
import { AlertTriangle, BarChart3 } from 'lucide-react';
import { useGetCapacityQuery, useGetInsightsQuery } from '@/lib/worklogApi';
import { addDays, istToday, showDay } from '@/lib/days';
import { Card, Figures, HourBars, PageTop, RangePicker, State, TD, TH, Tabs, WeekTrend } from './shared';
import styles from './worklog.module.css';

function Company() {
  const today = istToday();
  const [range, setRange] = useState({ from: addDays(today, -29), to: today });
  const query = useGetInsightsQuery(range);
  const data = query.currentData;
  const bars = (rows: { name: string; hours: number; people?: number }[]) => (rows.length ? <HourBars rows={rows} /> : <p className="p-6 text-sm text-gray-600">Nothing was logged in this period.</p>);
  return <>
    <div className="mb-6"><RangePicker {...range} today={today} onChange={setRange} /></div>
    <State query={{ isLoading: !data && query.isFetching, isError: query.isError, refetch: query.refetch }}>{data && <>
      <Figures items={[{ label: 'Hours logged', value: data.totalHours.toLocaleString('en-IN') }, { label: 'People logging', value: String(data.peopleLogging) }, { label: 'Expected days filled', value: data.filledPercent === null ? '—' : `${data.filledPercent}%` }, { label: 'Open blockers now', value: String(data.openBlockers) }]} />
      <Card title="Hours per week" note="The last 8 weeks, including this one so far"><WeekTrend rows={data.trend} /></Card>
      <div className="grid gap-x-6 lg:grid-cols-2"><Card title="By client">{bars(data.byClient)}</Card><Card title="By department">{bars(data.byDepartment)}</Card></div>
      <Card title="By project">{bars(data.byProject)}</Card>
    </>}</State>
  </>;
}

function AtRisk() {
  const today = istToday();
  const query = useGetInsightsQuery({ from: addDays(today, -29), to: today });
  const data = query.data;
  return <State query={query}>{data && <>
    <Card title="Projects to look at" note="Two or more open blockers, or no time logged for two weeks">{!data.atRisk.length ? <p className="p-6 text-sm text-gray-600">No project needs attention.</p> : <ul className="divide-y divide-gray-200">{data.atRisk.map(project => <li key={project.projectId} className="px-6 py-4 text-sm"><p className="font-medium text-gray-900">{project.name}{project.client && <span className="font-normal text-gray-600"> · {project.client}</span>}</p><p className="flex items-center gap-2 text-amber-800"><AlertTriangle size={14} aria-hidden="true" />{project.reasons.map(reason => reason.replace(/\d{4}-\d{2}-\d{2}/, day => showDay(day, { day: 'numeric', month: 'short', year: 'numeric' }))).join(', ')}</p></li>)}</ul>}</Card>
    <Card title="Open blockers" note="Oldest first">{!data.blockers.length ? <p className="p-6 text-sm text-gray-600">There are no open blockers.</p> : <ul className="divide-y divide-gray-200">{data.blockers.map(row => <li key={row._id} className="px-6 py-4 text-sm"><p className="font-medium text-gray-900">{row.employee.name}{row.project && <span className="font-normal text-gray-600"> · {row.project.name}</span>} <span className="font-normal text-gray-600">· since {showDay(row.date)}</span></p><p className="whitespace-pre-wrap break-words text-gray-700">{row.blocker}</p></li>)}</ul>}</Card>
  </>}</State>;
}

function CapacityView() {
  const query = useGetCapacityQuery();
  const [search, setSearch] = useState('');
  const data = query.data;
  const people = (data?.people || []).filter(person => `${person.name} ${person.department}`.toLowerCase().includes(search.trim().toLowerCase()));
  return <Card title="Hours available" note="After holidays and approved leave. Recent load compares the last four weeks with expected hours." actions={<input className="ui-control !w-auto" aria-label="Search people or departments" placeholder="Search people" value={search} onChange={event => setSearch(event.target.value)} />}>
    <State query={query} empty={!people.length && 'Nobody matches.'}>{data && <div className="overflow-x-auto rounded-b-[14px]"><table className={`ui-table ui-table-cards ${styles.grid} min-w-full divide-y divide-gray-200`} style={{ '--columns': 4 } as React.CSSProperties}><thead className="ui-table-head bg-gray-50"><tr><th className={TH}>Employee</th><th className={TH}>Department</th><th className={TH}>Recent load</th>{data.weeks.map((week, index) => <th key={week} className={TH}>{index ? `From ${showDay(week)}` : 'Rest of this week'}</th>)}</tr></thead>
      <tbody className="divide-y divide-gray-200 bg-white">{people.map(person => <tr key={person.employeeId}><td data-label="Employee" className={`${TD} font-medium text-gray-900`}>{person.name}</td><td data-label="Department" className={TD}>{person.department || '—'}</td><td data-label="Recent load" className={`${TD} tabular-nums`}>{person.recentLoad === null ? '—' : `${person.recentLoad}%`}</td>
        {person.weeks.map((week, index) => <td key={week.weekStart} data-label={index ? showDay(week.weekStart) : 'Rest of this week'} className={`${TD} tabular-nums`}><span>{week.hours} h{week.leaveDays > 0 && <span className="block text-xs text-blue-700">{week.leaveDays} {week.leaveDays === 1 ? 'day' : 'days'} leave</span>}</span></td>)}</tr>)}</tbody></table></div>}</State>
  </Card>;
}

type TabId = 'company' | 'risk' | 'capacity';
export default function InsightsDashboard() {
  const [tab, setTab] = useState<TabId>('company');
  return <div className={styles.page}><PageTop title="Insights" icon={BarChart3} description="Hours, reporting and workload across the company." />
    <Tabs label="Insight views" value={tab} onChange={setTab} tabs={[{ id: 'company', label: 'Company' }, { id: 'risk', label: 'Projects at risk' }, { id: 'capacity', label: 'Capacity' }]} />
    {tab === 'company' ? <Company /> : tab === 'risk' ? <AtRisk /> : <CapacityView />}
  </div>;
}
