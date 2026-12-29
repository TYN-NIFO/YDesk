'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useSelector } from 'react-redux';
import toast from 'react-hot-toast';
import { Cog, Pencil, Plus, Trash2 } from 'lucide-react';
import { Dialog, Field } from '../ui/WorkspaceUI';
import CategorySelect from '../CategorySelect';
import { useGetActivitiesQuery, useGetProjectsQuery } from '@/lib/api';
import {
  useAddCorrectionMutation, useCorrectEntryMutation, useGetAssignmentsQuery, useGetComplianceQuery, useGetEmployeeEntriesQuery, useGetHistoryQuery, useGetTimesheetSettingsQuery, useImportHoursMutation, useRemoveEntryMutation,
  useSaveAssignmentMutation, useSaveTimesheetSettingsMutation, type AdminEntry, type HistoryItem, type ImportResult, type Person, type Settings,
} from '@/lib/worklogApi';
import { addDays, istToday, showDay } from '@/lib/days';
import type { RootState } from '@/lib/store';
import { roleConfig } from '@/lib/roles';
import { Card, RangePicker, State, TD, TH, Tabs, Tag, PageTop, serverText } from './shared';
import styles from './worklog.module.css';

type Named = { _id: string; name: string; code?: string | null; active: boolean; projectId?: string | null };
const LISTS = { limit: 1000 };
const WEEKDAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']] as const;
// Everyone holds the employee role, so only the extra roles can be exempted.
const ROLES = ['manager', 'hr', 'finance_manager', 'admin'];
const toggle = <T,>(list: T[], item: T) => (list.includes(item) ? list.filter(other => other !== item) : [...list, item]);

function SettingsForm({ initial }: { initial: Settings }) {
  const [form, setForm] = useState(initial);
  const [save, saving] = useSaveTimesheetSettingsMutation();
  const set = (changes: Partial<Settings>) => setForm({ ...form, ...changes });
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    try { await save(form).unwrap(); toast.success('Settings saved'); } catch (error) { toast.error(serverText(error, 'Could not save the settings')); }
  };
  return <form onSubmit={submit} className="space-y-6 p-6">
    <div className="grid gap-4 sm:grid-cols-3">
      <Field label="Expected hours per day" htmlFor="set-hours"><input id="set-hours" type="number" min={1} max={24} step={0.5} required className="ui-control" value={form.expectedDailyHours} onChange={event => set({ expectedDailyHours: event.target.valueAsNumber })} /></Field>
      <Field label="Days an entry can be changed" htmlFor="set-window" hint="Leave empty for no limit. Older days need an approved request."><input id="set-window" type="number" min={0} max={60} step={1} className="ui-control" placeholder="No limit" value={form.editWindowDays ?? ''} onChange={event => set({ editWindowDays: event.target.value === '' ? null : event.target.valueAsNumber })} /></Field>
      <Field label="Count missing days from" htmlFor="set-from" hint="Usually the day the timesheet went live."><input id="set-from" type="date" className="ui-control" value={form.trackingFrom || ''} onChange={event => set({ trackingFrom: event.target.value || null })} /></Field>
    </div>
    <fieldset><legend className="mb-2 text-sm font-medium text-gray-900">Working days</legend><div className="flex flex-wrap gap-4">{WEEKDAYS.map(([day, name]) => <label key={day} className="flex min-h-10 cursor-pointer items-center gap-2 text-sm text-gray-700"><input type="checkbox" className="ui-check !h-5 !w-5" checked={form.workingDays.includes(day)} onChange={() => set({ workingDays: toggle(form.workingDays, day as number) })} />{name}</label>)}</div></fieldset>
    <fieldset><legend className="mb-2 text-sm font-medium text-gray-900">Roles that do not need to fill in a timesheet</legend><div className="flex flex-wrap gap-4">{ROLES.map(role => <label key={role} className="flex min-h-10 cursor-pointer items-center gap-2 text-sm text-gray-700"><input type="checkbox" className="ui-check !h-5 !w-5" checked={form.exemptRoles.includes(role)} onChange={() => set({ exemptRoles: toggle(form.exemptRoles, role) })} />{roleConfig(role).label}</label>)}</div></fieldset>
    <div className="space-y-3"><label className="flex min-h-10 cursor-pointer items-center gap-2 text-sm text-gray-700"><input type="checkbox" className="ui-check !h-5 !w-5" checked={form.reminderEnabled} onChange={event => set({ reminderEnabled: event.target.checked })} />Email people who have not filled in their day</label>
      <div className="ml-7 w-40"><Field label="Reminder time (India)" htmlFor="set-time"><input id="set-time" type="time" required className="ui-control !w-auto" disabled={!form.reminderEnabled} value={form.reminderTime} onChange={event => set({ reminderTime: event.target.value })} /></Field></div></div>
    <div><label className="flex min-h-10 cursor-pointer items-center gap-2 text-sm text-gray-700"><input type="checkbox" className="ui-check !h-5 !w-5" checked={form.weeklyApproval} onChange={event => set({ weeklyApproval: event.target.checked })} />Weekly approval</label><p className="ml-7 text-sm text-gray-600">People submit each week and a supervisor approves it. Useful once hours are used for billing or pay.</p></div>
    <div className="flex justify-end"><button type="submit" className="ui-button ui-button-primary" disabled={saving.isLoading || !form.workingDays.length}>{saving.isLoading ? 'Saving…' : 'Save settings'}</button></div>
  </form>;
}
function SettingsTab() {
  const query = useGetTimesheetSettingsQuery();
  return <Card title="Timesheet rules"><State query={query}>{query.data && <SettingsForm initial={query.data.settings} />}</State></Card>;
}

function MembersDialog({ project, people, members, onClose }: { project: Named; people: Person[]; members: string[]; onClose: () => void }) {
  const [chosen, setChosen] = useState(members);
  const [search, setSearch] = useState('');
  const [save, saving] = useSaveAssignmentMutation();
  const shown = people.filter(person => `${person.name} ${person.department || ''}`.toLowerCase().includes(search.trim().toLowerCase()));
  const submit = async () => { try { await save({ projectId: project._id, memberIds: chosen }).unwrap(); toast.success('Project access saved'); onClose(); } catch (error) { toast.error(serverText(error, 'Could not save project access')); } };
  return <Dialog title={project.name} description="Only the people you tick can log time here. Tick nobody to open it to everyone." onClose={onClose} busy={saving.isLoading}>
    <input className="ui-control mb-3" aria-label="Search people" placeholder="Search people" value={search} onChange={event => setSearch(event.target.value)} />
    <ul className="max-h-72 divide-y divide-gray-100 overflow-y-auto rounded-md border border-gray-200">{shown.map(person => <li key={person._id}><label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm text-gray-800"><input type="checkbox" className="ui-check" checked={chosen.includes(person._id)} onChange={() => setChosen(toggle(chosen, person._id))} />{person.name}{person.department && <span className="text-gray-600">{person.department}</span>}</label></li>)}</ul>
    <div className="mt-4 flex items-center justify-between gap-3"><span className="text-sm text-gray-700">{chosen.length ? `${chosen.length} chosen` : 'Open to everyone'}</span><div className="flex gap-3"><button type="button" className="ui-button ui-button-secondary" onClick={onClose}>Cancel</button><button type="button" className="ui-button ui-button-primary" disabled={saving.isLoading} onClick={submit}>Save</button></div></div>
  </Dialog>;
}
function AccessTab() {
  const projects = useGetProjectsQuery(LISTS);
  const query = useGetAssignmentsQuery();
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Named | null>(null);
  const members = new Map((query.data?.assignments || []).map(row => [row.projectId, row.memberIds]));
  const rows = ((projects.data?.items || []) as Named[]).filter(project => `${project.name} ${project.code || ''}`.toLowerCase().includes(search.trim().toLowerCase()));
  const both = { isLoading: projects.isLoading || query.isLoading, isError: projects.isError || query.isError, error: projects.error || query.error, refetch: () => { projects.refetch(); query.refetch(); } };
  return <Card title="Who can log time on each project" actions={<input className="ui-control !w-auto" aria-label="Search projects" placeholder="Search projects" value={search} onChange={event => setSearch(event.target.value)} />}>
    <State query={both} empty={!rows.length && 'No projects found.'}><ul className="divide-y divide-gray-200">{rows.map(project => <li key={project._id} className="flex flex-wrap items-center justify-between gap-3 px-6 py-3 text-sm"><span className="font-medium text-gray-900">{project.name}</span><span className="flex items-center gap-3">{members.has(project._id) ? <Tag tone="info">{members.get(project._id)!.length} {members.get(project._id)!.length === 1 ? 'person' : 'people'}</Tag> : <Tag>Everyone</Tag>}<button type="button" className="ui-button ui-button-secondary" aria-label={`Change access to ${project.name}`} onClick={() => setEditing(project)}>Change</button></span></li>)}</ul></State>
    {editing && <MembersDialog project={editing} people={query.data?.people || []} members={members.get(editing._id) || []} onClose={() => setEditing(null)} />}
  </Card>;
}

function ComplianceTab() {
  const today = istToday();
  const [range, setRange] = useState({ from: addDays(today, -29), to: today });
  const query = useGetComplianceQuery(range);
  const data = query.currentData;
  return <Card title="Who misses days or fills in late" note="Late means first logged two or more days after the work." actions={<RangePicker {...range} today={today} onChange={setRange} />}>
    <State query={{ isLoading: !data && query.isFetching, isError: query.isError, error: query.error, refetch: query.refetch }} empty={data && !data.people.length && 'Nobody to show.'}>{data && <div className="overflow-x-auto rounded-b-[14px]"><table className="ui-table ui-table-cards min-w-full divide-y divide-gray-200"><thead className="ui-table-head bg-gray-50"><tr>{['Employee', 'Filled', 'Missing days', 'Late days', 'Hours'].map(name => <th key={name} className={TH}>{name}</th>)}</tr></thead>
      <tbody className="divide-y divide-gray-200 bg-white">{data.people.map(person => <tr key={person.employeeId}><td data-label="Employee" className={`${TD} font-medium text-gray-900`}>{person.name}</td><td data-label="Filled" className={TD}>{person.filledDays} of {person.expectedDays}{person.filledPercent !== null && ` (${person.filledPercent}%)`}</td>
        <td data-label="Missing days" className={TD}>{person.missing.length ? <span>{person.missing.length} ({person.missing.slice(-5).map(day => showDay(day)).join(', ')}{person.missing.length > 5 && ' and earlier'})</span> : '—'}</td><td data-label="Late days" className={TD}>{person.lateDays || '—'}</td><td data-label="Hours" className={`${TD} tabular-nums`}>{person.hours} of {person.expectedHours}</td></tr>)}</tbody></table></div>}</State>
  </Card>;
}

function CorrectionDialog({ employee, entry, removing, onClose }: { employee: Person; entry: AdminEntry | null; removing: boolean; onClose: () => void }) {
  const projects = useGetProjectsQuery(LISTS);
  const activities = useGetActivitiesQuery(LISTS);
  const [form, setForm] = useState({ date: entry?.date || istToday(), projectId: entry?.projectId || '', activityId: entry?.activityId || '', hours: entry ? String(entry.hours) : '', description: entry?.description || '' });
  const [reason, setReason] = useState('');
  const [add, adding] = useAddCorrectionMutation();
  const [correct, correcting] = useCorrectEntryMutation();
  const [remove, deleting] = useRemoveEntryMutation();
  const busy = adding.isLoading || correcting.isLoading || deleting.isLoading;
  const set = (changes: Partial<typeof form>) => setForm({ ...form, ...changes });
  const withCurrent = (list: Named[], id: string | undefined, name: string | undefined): Named[] => (id && !list.some(item => item._id === id) ? [{ _id: id, name: name || 'Unknown', active: false }, ...list] : list);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const body = { ...form, hours: Number(form.hours), reason };
    try {
      if (removing && entry) await remove({ id: entry._id, version: entry.version, reason }).unwrap();
      else if (entry) await correct({ id: entry._id, version: entry.version, ...body }).unwrap();
      else await add({ employeeId: employee._id, ...body }).unwrap();
      toast.success(removing ? 'Entry deleted' : entry ? 'Entry corrected' : 'Entry added');
      onClose();
    } catch (error) { toast.error(serverText(error, 'Could not save the correction')); }
  };
  return <Dialog title={removing ? 'Delete this entry?' : entry ? 'Correct entry' : 'Add entry'} description={`For ${employee.name}`} onClose={onClose} busy={busy}><form onSubmit={submit} className="space-y-4">
    {removing ? <p className="text-sm text-gray-800">{entry?.project?.name} · {entry?.hours} h on {entry && showDay(entry.date)}</p> : <>
      <div className="grid grid-cols-2 gap-4"><Field label="Date" htmlFor="fix-date" required><input id="fix-date" type="date" max={istToday()} required className="ui-control" value={form.date} onChange={event => set({ date: event.target.value })} /></Field><Field label="Hours" htmlFor="fix-hours" required><input id="fix-hours" type="number" min={0.01} max={24} step="any" required className="ui-control" value={form.hours} onChange={event => set({ hours: event.target.value })} /></Field></div>
      <Field label="Project" htmlFor="fix-project" required><CategorySelect id="fix-project" value={form.projectId} items={withCurrent(projects.data?.items || [], entry?.projectId, entry?.project?.name)} placeholder="Choose a project" onChange={projectId => set({ projectId, activityId: '' })} /></Field>
      <Field label="Activity" htmlFor="fix-activity" required><CategorySelect id="fix-activity" value={form.activityId} disabled={!form.projectId} items={withCurrent(((activities.data?.items || []) as Named[]).filter(item => !item.projectId || item.projectId === form.projectId), form.projectId === entry?.projectId ? entry?.activityId : undefined, entry?.activity?.name)} placeholder="Choose an activity" onChange={activityId => set({ activityId })} /></Field>
      <Field label="Work done" htmlFor="fix-work" required><textarea id="fix-work" className="ui-control" rows={3} maxLength={1000} required value={form.description} onChange={event => set({ description: event.target.value })} /></Field></>}
    <Field label="Reason" htmlFor="fix-reason" required hint="Kept in the history with your name."><input id="fix-reason" className="ui-control" minLength={3} maxLength={300} required value={reason} onChange={event => setReason(event.target.value)} /></Field>
    <div className="flex justify-end gap-3"><button type="button" className="ui-button ui-button-secondary" onClick={onClose}>Cancel</button><button type="submit" className={`ui-button ${removing ? 'ui-button-danger' : 'ui-button-primary'}`} disabled={busy || (!removing && (!form.projectId || !form.activityId))}>{busy ? 'Saving…' : removing ? 'Delete' : 'Save'}</button></div>
  </form></Dialog>;
}
function EntriesOf({ employee }: { employee: Person }) {
  const today = istToday();
  const [range, setRange] = useState({ from: addDays(today, -13), to: today });
  const [open, setOpen] = useState<{ entry: AdminEntry | null; removing: boolean } | null>(null);
  const query = useGetEmployeeEntriesQuery({ employeeId: employee._id, ...range });
  const data = query.currentData;
  return <><div className="flex flex-wrap items-end justify-between gap-3 px-6 py-4"><RangePicker {...range} today={today} onChange={setRange} /><button type="button" className="ui-button ui-button-primary" onClick={() => setOpen({ entry: null, removing: false })}><Plus size={16} />Add entry</button></div>
    <State query={{ isLoading: !data && query.isFetching, isError: query.isError, error: query.error, refetch: query.refetch }} empty={data && !data.entries.length && 'Nothing was logged in this period.'}><ul className="divide-y divide-gray-200 border-t border-gray-200">{data?.entries.map(entry => <li key={entry._id} className="flex flex-wrap items-start justify-between gap-3 px-6 py-3 text-sm"><div className="min-w-0 flex-1"><p className="font-medium text-gray-900">{showDay(entry.date)} · {entry.project?.name} · {entry.activity?.name}</p><p className="whitespace-pre-wrap break-words text-gray-700">{entry.description}</p></div><div className="flex items-center gap-2"><strong>{entry.hours} h</strong><button type="button" className="ui-icon-button" aria-label={`Correct ${entry.project?.name} on ${entry.date}`} onClick={() => setOpen({ entry, removing: false })}><Pencil size={16} /></button><button type="button" className="ui-icon-button" aria-label={`Delete ${entry.project?.name} on ${entry.date}`} onClick={() => setOpen({ entry, removing: true })}><Trash2 size={16} /></button></div></li>)}</ul></State>
    {open && <CorrectionDialog employee={employee} {...open} onClose={() => setOpen(null)} />}</>;
}
function PeopleSelect({ id, value, onChange, all, leaveOut }: { id: string; value: string; onChange: (id: string) => void; all: string; leaveOut?: string }) {
  const { data } = useGetAssignmentsQuery();
  return <select id={id} aria-label="Employee" className="ui-control !w-auto max-w-full" value={value} onChange={event => onChange(event.target.value)}><option value="">{all}</option>{(data?.people || []).filter(person => person._id !== leaveOut).map(person => <option key={person._id} value={person._id}>{person.name}</option>)}</select>;
}
function CorrectionsTab() {
  const { data } = useGetAssignmentsQuery();
  // Your own entries are changed on My work, not here (the server refuses them).
  const me = useSelector((state: RootState) => state.auth.user?._id);
  const [id, setId] = useState('');
  const employee = id && id !== me ? data?.people.find(person => person._id === id) : undefined;
  return <Card title="Correct someone's entries" note="Works on old and approved days too. Every change needs a reason and is recorded." actions={<PeopleSelect id="fix-person" value={id} onChange={setId} all="Choose an employee" leaveOut={me} />}>{employee ? <EntriesOf key={id} employee={employee} /> : <p className="p-6 text-sm text-gray-600">Choose an employee to see their entries.</p>}</Card>;
}

function ImportTab() {
  const projects = useGetProjectsQuery(LISTS);
  const activities = useGetActivitiesQuery(LISTS);
  const [file, setFile] = useState<{ name: string; csv: string } | null>(null);
  const [defaults, setDefaults] = useState({ defaultProjectId: '', defaultActivityId: '' });
  const [result, setResult] = useState<ImportResult | null>(null);
  const [run, running] = useImportHoursMutation();
  const go = async (dryRun: boolean) => {
    if (!file) return;
    try { const answer = await run({ csv: file.csv, dryRun, defaultProjectId: defaults.defaultProjectId || null, defaultActivityId: defaults.defaultActivityId || null }).unwrap(); setResult(answer); if (!dryRun) toast.success(`${answer.created} entries imported`); } catch (error) { toast.error(serverText(error, 'Could not read the file')); }
  };
  return <Card title="Import old hours from Jibble" note="Save the Jibble export as CSV. It needs a date, hours, and an email or name; project, activity and notes are used if they are there."><div className="space-y-4 p-6">
    <Field label="CSV file" htmlFor="import-file"><input id="import-file" type="file" accept=".csv,text/csv" className="ui-file-control" onChange={async event => { const chosen = event.target.files?.[0]; setResult(null); setFile(chosen ? { name: chosen.name, csv: await chosen.text() } : null); }} /></Field>
    <div className="grid gap-4 sm:grid-cols-2"><Field label="Project for rows without one" htmlFor="import-project"><CategorySelect id="import-project" value={defaults.defaultProjectId} items={projects.data?.items || []} emptyLabel="Leave these rows out" placeholder="Leave these rows out" onChange={defaultProjectId => { setDefaults({ ...defaults, defaultProjectId }); setResult(null); }} /></Field>
      <Field label="Activity for rows without one" htmlFor="import-activity"><CategorySelect id="import-activity" value={defaults.defaultActivityId} items={((activities.data?.items || []) as Named[]).filter(item => !item.projectId)} emptyLabel="Leave these rows out" placeholder="Leave these rows out" onChange={defaultActivityId => { setDefaults({ ...defaults, defaultActivityId }); setResult(null); }} /></Field></div>
    <div className="flex justify-end gap-3"><button type="button" className="ui-button ui-button-secondary" disabled={!file || running.isLoading} onClick={() => go(true)}>{running.isLoading ? 'Reading…' : 'Check the file'}</button>{result?.dryRun && result.created > 0 && <button type="button" className="ui-button ui-button-primary" disabled={running.isLoading} onClick={() => go(false)}>Import {result.created} entries</button>}</div>
    {result && <div role="status" className="space-y-3 border-t border-gray-200 pt-4 text-sm text-gray-800"><p><strong>{result.dryRun ? `${result.created} entries are ready to import` : `${result.created} entries imported`}</strong>{result.created > 0 && ` (${result.hours} h for ${result.people} ${result.people === 1 ? 'person' : 'people'}, ${showDay(result.from!, { day: 'numeric', month: 'short', year: 'numeric' })} to ${showDay(result.to!, { day: 'numeric', month: 'short', year: 'numeric' })})`}. {result.skipped > 0 && `${result.skipped} already in YDesk. `}{result.problemRows > 0 && `${result.problemRows} rows were left out:`}</p>
      {result.problems.length > 0 && <ul className="list-disc space-y-1 pl-5">{result.problems.map(item => <li key={item.message}>{item.message} <span className="text-gray-600">({item.count} {item.count === 1 ? 'row' : 'rows'}, e.g. line {item.rows.join(', ')})</span></li>)}</ul>}</div>}
  </div></Card>;
}

const ACTIONS: Record<string, string> = {
  CREATE_TIMESHEET_ENTRY: 'Added an entry', UPDATE_TIMESHEET_ENTRY: 'Changed an entry', DELETE_TIMESHEET_ENTRY: 'Deleted an entry', ADMIN_CREATE_TIMESHEET_ENTRY: 'Added an entry for', ADMIN_UPDATE_TIMESHEET_ENTRY: 'Corrected an entry of', ADMIN_DELETE_TIMESHEET_ENTRY: 'Deleted an entry of',
  SUBMIT_TIMESHEET_WEEK: 'Submitted a week', RECALL_TIMESHEET_WEEK: 'Took back a week', APPROVE_TIMESHEET_WEEK: 'Approved a week of', RETURN_TIMESHEET_WEEK: 'Returned a week to', REQUEST_LATE_ENTRY: 'Asked to open a day', APPROVE_LATE_ENTRY: 'Opened a day for', REFUSE_LATE_ENTRY: 'Refused to open a day for',
  SAVE_DAILY_STATUS: 'Saved a daily plan or blocker', RESOLVE_BLOCKER: 'Resolved a blocker', REMIND_TIMESHEET: 'Sent reminders', IMPORT_TIMESHEET_ENTRIES: 'Imported old hours', UPDATE_TIMESHEET_SETTINGS: 'Changed the timesheet settings', UPDATE_PROJECT_ACCESS: 'Changed who can use a project',
};
const words = (action: string) => ACTIONS[action] || action.toLowerCase().replace(/_/g, ' ').replace(/^./, letter => letter.toUpperCase());
type Facts = { date?: string; hours?: number; project?: string; activity?: string };
const facts = (item?: Facts) => (item ? [item.date && showDay(item.date), item.project, item.activity, item.hours !== undefined && `${item.hours} h`].filter(Boolean).join(' · ') : '');
const what = (item: HistoryItem) => (item.before && item.after ? `${facts(item.before)} → ${facts(item.after)}` : facts(item.before || item.after || item) || (item.weekStart ? `Week of ${showDay(item.weekStart)}` : item.name));
// The fields that changed, each with its old and new value (the description is named, never shown).
const VALUE: Record<string, (part: Facts) => string | undefined> = { date: part => part.date && showDay(part.date), hours: part => (part.hours !== undefined ? `${part.hours} h` : undefined), project: part => part.project, activity: part => part.activity };
const changes = (item: HistoryItem) => (item.changed || []).map(field => {
  const show = VALUE[field];
  const from = show && item.before && show(item.before);
  const to = show && item.after && show(item.after);
  return from && to && from !== to ? `${field}: ${from} → ${to}` : field;
}).join(', ');
function HistoryTab() {
  const [page, setPage] = useState(1);
  const [userId, setUserId] = useState('');
  const query = useGetHistoryQuery({ page, userId });
  const data = query.data;
  return <Card title="What changed, and who changed it" actions={<PeopleSelect id="history-person" value={userId} onChange={id => { setUserId(id); setPage(1); }} all="Everyone" />}>
    <State query={query} empty={data && !data.items.length && 'Nothing has been recorded yet.'}>{data && <><ul className="divide-y divide-gray-200">{data.items.map(item => <li key={item._id} className="px-6 py-3 text-sm"><p className="text-gray-900"><strong>{item.by}</strong> · {words(item.action)}{item.employee && ` ${item.employee}`}</p><p className="text-gray-700">{what(item)}{item.reason && ` · Reason: ${item.reason}`}</p>{item.changed && item.changed.length > 0 && <p className="text-gray-700">Changed: {changes(item)}</p>}<p className="text-xs text-gray-600">{new Date(item.createdAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })}</p></li>)}</ul>
      {data.pages > 1 && <div className="flex items-center justify-between border-t border-gray-200 px-6 py-3 text-sm text-gray-700"><button type="button" className="ui-button ui-button-secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Newer</button>Page {data.page} of {data.pages}<button type="button" className="ui-button ui-button-secondary" disabled={page >= data.pages} onClick={() => setPage(page + 1)}>Older</button></div>}</>}</State>
  </Card>;
}

const TABS = [{ id: 'settings', label: 'Settings' }, { id: 'access', label: 'Project access' }, { id: 'compliance', label: 'Compliance' }, { id: 'corrections', label: 'Corrections' }, { id: 'import', label: 'Import' }, { id: 'history', label: 'History' }] as const;
type TabId = typeof TABS[number]['id'];
const VIEWS: Record<TabId, () => JSX.Element> = { settings: SettingsTab, access: AccessTab, compliance: ComplianceTab, corrections: CorrectionsTab, import: ImportTab, history: HistoryTab };
export default function TimesheetAdmin() {
  const router = useRouter();
  const [tab, setTab] = useState<TabId>('settings');
  const View = VIEWS[tab];
  return <div className={styles.page}><PageTop title="Timesheet admin" icon={Cog} description="Weeks, locks and corrections for everyone's timesheets." onBack={() => router.push('/admin')} />
    <Tabs label="Timesheet administration" value={tab} onChange={setTab} tabs={[...TABS]} /><View />
  </div>;
}
