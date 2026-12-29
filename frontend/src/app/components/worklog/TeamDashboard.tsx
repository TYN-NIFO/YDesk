'use client';

import { useState } from 'react';
import toast from 'react-hot-toast';
import { Bell, Check, RotateCcw, Users } from 'lucide-react';
import { Dialog, Field } from '../ui/WorkspaceUI';
import {
  useDecideLateRequestMutation, useDecideWeeksMutation, useGetBlockersQuery, useGetLateRequestsQuery, useGetSubmittedWeeksQuery, useGetTeamDayQuery, useGetWeekEntriesQuery, useGetWorkloadQuery,
  useRemindTeamMutation, useResolveBlockerMutation, type PersonDay, type SubmittedWeek,
} from '@/lib/worklogApi';
import { addDays, errorText, istToday, showDay, showWeek } from '@/lib/days';
import { Card, DoneList, HourBars, PageTop, State, Stepper, TD, TH, Tabs, Tag } from './shared';
import styles from './worklog.module.css';

const STATES: Record<PersonDay['state'], { label: string; tone: 'good' | 'warn' | 'bad' | 'info' | 'plain' }> = {
  updated: { label: 'Updated', tone: 'good' }, partial: { label: 'Partly updated', tone: 'warn' }, missing: { label: 'Not updated', tone: 'bad' }, leave: { label: 'On leave', tone: 'info' }, notExpected: { label: 'Not expected', tone: 'plain' },
};
const ORDER: PersonDay['state'][] = ['missing', 'partial', 'updated', 'leave', 'notExpected'];

function Today() {
  const [date, setDate] = useState(istToday);
  const [state, setState] = useState<PersonDay['state'] | ''>('');
  const query = useGetTeamDayQuery(date);
  const data = query.currentData;
  const [remind, reminding] = useRemindTeamMutation();
  const [resolve] = useResolveBlockerMutation();
  const people = data?.people || [];
  const count = (key: PersonDay['state']) => people.filter(person => person.state === key).length;
  const shown = people.filter(person => !state || person.state === state).sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || a.name.localeCompare(b.name));
  const send = async (employeeIds?: string[]) => {
    try {
      const { sent, skipped, failed } = await remind({ date, employeeIds }).unwrap();
      if (failed) toast.error(`${failed} could not be sent`);
      if (sent) toast.success(`${sent} ${sent === 1 ? 'reminder' : 'reminders'} sent`);
      else if (!failed) toast(skipped ? 'Already reminded about this day' : 'Nobody needs a reminder');
    } catch (error) { toast.error(errorText(error, 'Could not send reminders')); }
  };
  const filters = [{ key: '' as const, label: 'Everyone', total: people.length }, ...ORDER.map(key => ({ key, label: STATES[key].label, total: count(key) })).filter(item => item.total)];
  return <>
    <div className={styles.bar}><Stepper value={date} today={istToday()} step="day" onChange={day => { setDate(day); setState(''); }} />
      {count('missing') > 0 && <button type="button" className="ui-button ui-button-secondary" disabled={!data?.canRemind || reminding.isLoading} title={data && !data.canRemind ? 'Email is not set up on this server' : undefined} onClick={() => send()}><Bell size={16} />Remind {count('missing')} not updated</button>}
      {count('missing') > 0 && data && !data.canRemind && <p className="text-sm text-gray-600">Reminders need email to be set up on the server.</p>}</div>
    {people.length > 0 && <div className={styles.filters} role="group" aria-label="Show">{filters.map(item => <button key={item.key} type="button" aria-pressed={state === item.key} onClick={() => setState(item.key)}>{item.label}<b>{item.total}</b></button>)}</div>}
    <section className={styles.panel} aria-label="Everyone's day">
      <State query={{ isLoading: !data && query.isFetching, isError: query.isError, refetch: query.refetch }} empty={!people.length ? 'No one is assigned to you yet. An administrator sets this on the People page.' : !shown.length && 'Nobody matches.'}>
        <ul className={styles.people}>{shown.map(person => <li key={person.employeeId} className={styles.person}>
          <div className={styles.who}><h3>{person.name}</h3><Tag tone={STATES[person.state].tone}>{STATES[person.state].label}</Tag>{person.hours > 0 && <span>{person.hours} h logged</span>}{person.note && person.state !== 'leave' && <span>{person.note}</span>}
            {person.state === 'missing' && data?.canRemind && <button type="button" className={styles.link} style={{ marginLeft: -10 }} disabled={reminding.isLoading} onClick={() => send([person.employeeId])}><Bell size={15} aria-hidden="true" />Remind</button>}</div>
          <div>{person.done.length ? <DoneList done={person.done} /> : person.state !== 'leave' && person.state !== 'notExpected' && <p className={styles.quiet}>No time logged</p>}</div>
          <div className={styles.plan}>
            {person.next ? <p><b>Next</b>{person.next}</p> : person.state === 'partial' && <p className={styles.quiet}>No plan written</p>}
            {person.blocker && (person.blockerResolved ? <p><b>Blocker, now resolved</b>{person.blocker}</p> : <div className={styles.blocked}><p><b>Blocked{person.blockerProject ? ` on ${person.blockerProject}` : ''}</b>{person.blocker}</p>
              <button type="button" className={styles.link} onClick={async () => { try { await resolve(person.statusId!).unwrap(); toast.success('Blocker resolved'); } catch (error) { toast.error(errorText(error, 'Could not resolve it')); } }}><Check size={15} aria-hidden="true" />Mark as resolved</button></div>)}
          </div>
        </li>)}</ul>
      </State>
    </section>
  </>;
}

function WeekDialog({ week, onClose, onDecide, busy }: { week: SubmittedWeek; onClose: () => void; onDecide: (decision: 'approved' | 'returned', comment: string) => void; busy: boolean }) {
  const query = useGetWeekEntriesQuery(week._id);
  const [comment, setComment] = useState('');
  const entries = query.data?.entries || [];
  const days = [...new Set(entries.map(entry => entry.date))];
  return <Dialog wide title={`${week.employee.name}: ${showWeek(week.weekStart)}`} description={`${week.hours} h logged, ${week.expectedHours} h expected`} onClose={onClose} busy={busy}>
    {week.missing.length > 0 && <p className="ui-note mb-4">Nothing logged on {week.missing.map(day => showDay(day, { weekday: 'short', day: 'numeric', month: 'short' })).join(', ')}.</p>}
    <State query={query} empty={!entries.length && 'No entries in this week.'}><div className="space-y-4">{days.map(day => <div key={day}><h3 className="mb-1 text-sm font-medium text-gray-900">{showDay(day, { weekday: 'long', day: 'numeric', month: 'short' })} · {week.days[day]} h</h3><DoneList done={entries.filter(entry => entry.date === day)} /></div>)}</div></State>
    <div className="mt-6 space-y-4 border-t border-gray-200 pt-4">
      <Field label="Comment" htmlFor="week-comment" hint="Needed when you return a week."><textarea id="week-comment" className="ui-control" rows={2} maxLength={500} value={comment} onChange={event => setComment(event.target.value)} /></Field>
      <div className="flex flex-wrap justify-end gap-3"><button type="button" className="ui-button ui-button-secondary" disabled={busy || !comment.trim()} onClick={() => onDecide('returned', comment)}><RotateCcw size={16} />Return to correct</button>
        {week.status === 'submitted' && <button type="button" className="ui-button ui-button-primary" disabled={busy} onClick={() => onDecide('approved', comment)}><Check size={16} />Approve</button>}</div>
    </div>
  </Dialog>;
}

function Approvals() {
  const [status, setStatus] = useState('submitted');
  const query = useGetSubmittedWeeksQuery(status);
  const late = useGetLateRequestsQuery();
  const [decide, deciding] = useDecideWeeksMutation();
  const [decideLate, decidingLate] = useDecideLateRequestMutation();
  const [chosen, setChosen] = useState<string[]>([]);
  const [open, setOpen] = useState<SubmittedWeek | null>(null);
  const weeks = query.currentData?.weeks || [];
  const picked = chosen.filter(id => weeks.some(week => week._id === id));
  const requests = late.data?.requests || [];
  const approval = !!query.data?.enabled;
  const save = async (ids: string[], decision: 'approved' | 'returned', comment = '') => {
    try { const { done } = await decide({ ids, decision, comment }).unwrap(); toast.success(`${done} ${done === 1 ? 'week' : 'weeks'} ${decision}`); setChosen([]); setOpen(null); } catch (error) { toast.error(errorText(error, 'Could not save the decision')); }
  };
  return <>
    {!query.isLoading && !approval && !requests.length && <Card title="Requests to open an old day"><State query={late} empty="Nobody is asking to open an old day.">{null}</State></Card>}
    {requests.length > 0 && <Card title="Requests to open an old day" note="An approved day stays open for 3 days."><ul className="divide-y divide-gray-200">{requests.map(request => <li key={request._id} className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 text-sm"><div className="min-w-0"><p className="font-medium text-gray-900">{request.employee.name} · {showDay(request.date, { weekday: 'short', day: 'numeric', month: 'short' })}</p><p className="break-words text-gray-700">{request.reason}</p></div>
      <div className="flex gap-2">{(['refused', 'approved'] as const).map(decision => <button key={decision} type="button" className={`ui-button ${decision === 'approved' ? 'ui-button-primary' : 'ui-button-secondary'}`} disabled={decidingLate.isLoading} onClick={async () => { try { await decideLate({ id: request._id, decision }).unwrap(); toast.success(`Request ${decision}`); } catch (error) { toast.error(errorText(error, 'Could not save the decision')); } }}>{decision === 'approved' ? 'Open the day' : 'Refuse'}</button>)}</div></li>)}</ul></Card>}
    {approval && <Card title="Weeks" actions={<div className="flex flex-wrap items-center gap-2"><select aria-label="Show weeks" className="ui-control !w-auto" value={status} onChange={event => { setStatus(event.target.value); setChosen([]); }}><option value="submitted">Waiting for approval</option><option value="approved">Approved</option><option value="returned">Returned</option></select>
      {status === 'submitted' && <button type="button" className="ui-button ui-button-primary" disabled={!picked.length || deciding.isLoading} onClick={() => save(picked, 'approved')}>Approve {picked.length || ''} selected</button>}</div>}>
      <State query={{ isLoading: !query.currentData && query.isFetching, isError: query.isError, refetch: query.refetch }} empty={!weeks.length && (status === 'submitted' ? 'Nothing is waiting for you.' : 'No weeks here.')}>
        <div className="overflow-x-auto rounded-b-[14px]"><table className="ui-table ui-table-cards min-w-full divide-y divide-gray-200"><thead className="ui-table-head bg-gray-50"><tr>{status === 'submitted' && <th className={TH}><input type="checkbox" className="ui-check" aria-label="Select all" checked={picked.length === weeks.length} onChange={event => setChosen(event.target.checked ? weeks.map(week => week._id) : [])} /></th>}<th className={TH}>Employee</th><th className={TH}>Week</th><th className={TH}>Hours</th><th className={TH}>Missing days</th>{status !== 'submitted' && <th className={TH}>Decided by</th>}<th className={TH}>Actions</th></tr></thead>
          <tbody className="divide-y divide-gray-200 bg-white">{weeks.map(week => <tr key={week._id}>
            {status === 'submitted' && <td data-label="Select" className={TD}><input type="checkbox" className="ui-check" aria-label={`Select ${week.employee.name}, ${showWeek(week.weekStart)}`} checked={chosen.includes(week._id)} onChange={event => setChosen(event.target.checked ? [...chosen, week._id] : chosen.filter(id => id !== week._id))} /></td>}
            <td data-label="Employee" className={`${TD} font-medium text-gray-900`}>{week.employee.name}</td><td data-label="Week" className={TD}>{showWeek(week.weekStart)}</td><td data-label="Hours" className={TD}>{week.hours} of {week.expectedHours} h</td><td data-label="Missing days" className={TD}>{week.missing.length ? <Tag tone="warn">{week.missing.length}</Tag> : '—'}</td>{status !== 'submitted' && <td data-label="Decided by" className={TD}>{week.decidedBy || '—'}</td>}
            <td data-label="Actions" className={TD}><button type="button" className="ui-button ui-button-secondary" onClick={() => setOpen(week)}>Open</button></td></tr>)}</tbody></table></div>
      </State>
    </Card>}
    {open && <WeekDialog week={open} busy={deciding.isLoading} onClose={() => setOpen(null)} onDecide={(decision, comment) => save([open._id], decision, comment)} />}
  </>;
}

function Blockers() {
  const query = useGetBlockersQuery();
  const [resolve, resolving] = useResolveBlockerMutation();
  const rows = query.data?.blockers || [];
  return <Card title="Open blockers" note="Oldest first"><State query={query} empty={!rows.length && 'Nothing is blocking your team.'}><ul className="divide-y divide-gray-200">{rows.map(row => <li key={row._id} className="flex flex-wrap items-start justify-between gap-3 px-6 py-4 text-sm"><div className="min-w-[200px] flex-1"><p className="font-medium text-gray-900">{row.employee.name}{row.project && <span className="font-normal text-gray-600"> · {row.project.name}</span>}</p><p className="whitespace-pre-wrap break-words text-gray-700">{row.blocker}</p><p className="mt-1 text-xs text-gray-600">Since {showDay(row.date)}</p></div>
    <button type="button" className="ui-button ui-button-secondary" disabled={resolving.isLoading} onClick={async () => { try { await resolve(row._id).unwrap(); toast.success('Blocker resolved'); } catch (error) { toast.error(errorText(error, 'Could not resolve it')); } }}><Check size={16} />Mark as resolved</button></li>)}</ul></State></Card>;
}

const LOADS = { high: { label: 'High', tone: 'bad' }, low: { label: 'Low', tone: 'warn' }, ok: { label: 'Normal', tone: 'good' }, none: { label: 'Not expected', tone: 'plain' } } as const;
function Workload() {
  const [date, setDate] = useState(istToday);
  const query = useGetWorkloadQuery(date);
  const data = query.currentData;
  const days = data ? Array.from({ length: 7 }, (_, index) => addDays(data.weekStart, index)) : [];
  return <>
    <div className={styles.bar}><Stepper value={date} today={istToday()} step="week" onChange={setDate} /></div>
    <State query={{ isLoading: !data && query.isFetching, isError: query.isError, refetch: query.refetch }}>{data && <>
      <Card title="Hours per person" note="High is over 120% of the hours expected so far, low is under 60%.">{!data.people.length ? <p className="p-6 text-sm text-gray-600">No one is assigned to you yet.</p> : <div className="overflow-x-auto rounded-b-[14px]"><table className={`ui-table ui-table-cards ${styles.grid} min-w-full divide-y divide-gray-200`} style={{ '--columns': 7 } as React.CSSProperties}><thead className="ui-table-head bg-gray-50"><tr><th className={TH}>Employee</th>{days.map(day => <th key={day} className={`${TH} min-[761px]:!px-3`}>{showDay(day, { weekday: 'short', day: 'numeric' })}</th>)}<th className={TH}>Total</th><th className={TH}>Load</th></tr></thead>
        <tbody className="divide-y divide-gray-200 bg-white">{data.people.map(person => <tr key={person.employeeId}><td data-label="Employee" className={`${TD} font-medium text-gray-900`}>{person.name}</td>{days.map(day => <td key={day} data-label={showDay(day, { weekday: 'short' })} className={`${TD} min-[761px]:!px-3 tabular-nums`}>{person.missing.includes(day) ? <span className="text-red-700">0</span> : person.days[day] || '—'}</td>)}<td data-label="Total" className={`${TD} tabular-nums`}>{person.hoursSoFar ?? person.hours} of {person.expectedHours} h{person.todayPending ? <span className="block text-xs text-gray-500">+{person.todayPending} h today so far</span> : null}</td><td data-label="Load" className={TD}><Tag tone={LOADS[person.load].tone}>{LOADS[person.load].label}</Tag></td></tr>)}</tbody></table></div>}</Card>
      <Card title="Hours by project">{data.projects.length ? <HourBars rows={data.projects} /> : <p className="p-6 text-sm text-gray-600">Nothing was logged in this week.</p>}</Card>
    </>}</State>
  </>;
}

type TabId = 'today' | 'approvals' | 'blockers' | 'workload';
export default function TeamDashboard() {
  const [tab, setTab] = useState<TabId>('today');
  const weeks = useGetSubmittedWeeksQuery('submitted');
  const late = useGetLateRequestsQuery();
  const blockers = useGetBlockersQuery();
  if ((weeks.error as any)?.status === 404) return <div className={styles.page}><PageTop title="Team" icon={Users} description="Daily updates, requests, blockers and workload for your team." /><p className="text-gray-600">The timesheet is not switched on yet.</p></div>;
  return <div className={styles.page}><PageTop title="Team" icon={Users} description="Daily updates, requests, blockers and workload for your team." />
    <Tabs label="Team views" value={tab} onChange={setTab} tabs={[{ id: 'today', label: 'Daily updates' }, { id: 'approvals', label: weeks.data?.enabled ? 'Approvals' : 'Requests', count: (weeks.data?.weeks.length || 0) + (late.data?.requests.length || 0) }, { id: 'blockers', label: 'Blockers', count: blockers.data?.blockers.length }, { id: 'workload', label: 'Workload' }]} />
    {tab === 'today' ? <Today /> : tab === 'approvals' ? <Approvals /> : tab === 'blockers' ? <Blockers /> : <Workload />}
  </div>;
}
