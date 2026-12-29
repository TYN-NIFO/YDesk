'use client';

import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { ChevronDown, ChevronLeft, ChevronRight, ClipboardList, Clock, Pencil, Plus, Trash2, Upload } from 'lucide-react';
import { Dialog, Field, PageHeading } from './ui/WorkspaceUI';
import CategorySelect from './CategorySelect';
import { DailyStatusCard, LateRequest, MonthCard, PinButton, QuickFill, WeekBar } from './worklog/MyWork';
import { CATEGORIES, categoryOf } from '@/lib/listCategories';
import { useGetMyWeekQuery } from '@/lib/worklogApi';
import styles from './worklog/worklog.module.css';
import TimesheetUpload from './TimesheetUpload';
import TimesheetSheet from './TimesheetSheet';
import { addDays, durationText, hoursText, istToday, parseHours, roundHours, show, weekStart } from '@/lib/timesheetDays';
import {
  useGetTimesheetQuery, useSaveTimesheetEntryMutation, useUpdateTimesheetEntryMutation, useDeleteTimesheetEntryMutation,
  useGetProjectsQuery, useGetActivitiesQuery,
} from '@/lib/api';

type Named = { _id: string; name: string; code?: string | null; active: boolean; projectId?: string | null };
type Entry = {
  _id: string; date: string; projectId: string; activityId: string; taskRef: string; hours: number;
  description: string; source: 'web' | 'bot' | 'import'; version: number; employeeId: string; updatedBy: string; project: Named | null; activity: Named | null;
};

const MAX_DAY_HOURS = 24;
const MAX_DESCRIPTION = 1000;
const LIST_LIMIT = 1000; // the server's maximum page, so the pickers hold the whole list

const label = (item: Named | null | undefined) => (item ? item.name : '—');
const message = (error: any, fallback: string) => error?.data?.error || fallback;

type Preset = { projectId: string; activityId: string };

function EntryDialog({ day, entry, preset, dayHours, onClose, onConflict }: { day: string; entry: Entry | null; preset: Preset | null; dayHours: number; onClose: () => void; onConflict: () => void }) {
  const [target, setTarget] = useState<Entry | null>(entry); // the entry being edited, as last seen on the server
  const [clash, setClash] = useState<Entry | null>(null); // an entry that already exists for what is being added
  const [projectId, setProjectId] = useState(entry?.projectId || preset?.projectId || '');
  const [activityId, setActivityId] = useState(entry?.activityId || preset?.activityId || '');
  const [taskRef, setTaskRef] = useState(entry?.taskRef || '');
  const [hours, setHours] = useState(entry ? durationText(entry.hours) : '');
  const [description, setDescription] = useState(entry?.description || '');
  const [problem, setProblem] = useState('');
  const projects = useGetProjectsQuery({ limit: LIST_LIMIT, mine: true });
  const activities = useGetActivitiesQuery({ limit: LIST_LIMIT });
  const [save, saving] = useSaveTimesheetEntryMutation();
  const [update, updating] = useUpdateTimesheetEntryMutation();
  const busy = saving.isLoading || updating.isLoading;

  // An entry keeps its project and activity even after they are deactivated or moved, so always offer them.
  const withCurrent = (list: Named[], current: Named | null | undefined) => (current && !list.some(item => item._id === current._id) ? [current, ...list] : list);
  const projectOptions = withCurrent(projects.data?.items || [], entry?.project);
  const forProject = ((activities.data?.items || []) as Named[]).filter(activity => !activity.projectId || activity.projectId === projectId);
  const activityOptions = withCurrent(forProject, entry && entry.projectId === projectId ? entry.activity : null);
  const others = roundHours(dayHours - (target?.hours || 0));
  const typed = { hours: parseHours(hours) ?? NaN, description: description.trim() };

  const handleFailure = (error: any) => {
    const { code, current } = error?.data || {};
    if (code === 'ENTRY_EXISTS') setClash(current);
    else if (code === 'VERSION_CONFLICT') {
      if (clash) { setClash(current); setProblem('That entry was just changed elsewhere. Check it and choose again.'); }
      else { setTarget(current); setProblem(`This entry was changed elsewhere. It now says ${hoursText(current.hours)} h: "${current.description}". Save again to replace that with what you have here.`); }
    } else if (code === 'ENTRY_DELETED') { setTarget(null); setClash(null); setProblem('This entry was deleted elsewhere. Save again to add it back.'); }
    else setProblem(message(error, 'Could not save the entry. Check your connection and try again.'));
    if (error?.status === 409 || error?.status === 404) onConflict();
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!projectId) return setProblem('Choose a project');
    if (!activityId) return setProblem('Choose an activity');
    if (!hours.trim()) return setProblem('Enter the hours, for example 2:34, 2h 30m or 1.5');
    if (!Number.isFinite(typed.hours)) return setProblem('Hours not understood. Try 2:34, 2h 30m, 90m or 1.5');
    if (typed.hours <= 0) return setProblem('Hours must be greater than 0');
    // The same wording as the server, so the add and edit forms say the same thing as the API.
    if (roundHours(typed.hours) > MAX_DAY_HOURS) return setProblem(`Hours cannot be more than ${MAX_DAY_HOURS}`);
    if (roundHours(others + typed.hours) > MAX_DAY_HOURS) return setProblem(`A day cannot have more than ${MAX_DAY_HOURS} hours (this day already has ${hoursText(others)})`);
    if (!typed.description) return setProblem('A work description is required');
    setProblem('');
    const body = { projectId, activityId, taskRef: taskRef.trim(), ...typed };
    try {
      if (target) await update({ id: target._id, version: target.version, ...body }).unwrap();
      else await save({ date: day, ...body }).unwrap();
      toast.success(target ? 'Entry updated' : 'Entry added');
      onClose();
    } catch (error) {
      handleFailure(error);
    }
  };

  const combined = clash && { hours: roundHours(clash.hours + typed.hours), description: `${clash.description}\n${typed.description}` };
  const resolveClash = async (changes: { hours: number; description: string }, done: string) => {
    if (!clash) return;
    if (changes.description.length > MAX_DESCRIPTION) return setProblem(`Together the descriptions are longer than ${MAX_DESCRIPTION} characters. Go back and shorten yours.`);
    setProblem('');
    try {
      await update({ id: clash._id, version: clash.version, ...changes }).unwrap();
      toast.success(done);
      onClose();
    } catch (error) {
      handleFailure(error);
    }
  };

  if (clash && combined) {
    return (
      <Dialog key="clash" title="You already logged this work" description={`${label(clash.project)} · ${label(clash.activity)}${clash.taskRef ? ` · Task ${clash.taskRef}` : ''}`} onClose={onClose} busy={busy}>
        <div className="space-y-4">
          <dl className="space-y-3 text-sm">
            <div className="rounded-md border border-gray-200 p-3"><dt className="font-medium text-gray-900">Already logged: {hoursText(clash.hours)} h</dt><dd className="mt-1 text-gray-600 whitespace-pre-wrap break-words">{clash.description}</dd></div>
            <div className="rounded-md border border-gray-200 p-3"><dt className="font-medium text-gray-900">You are adding: {hoursText(typed.hours)} h</dt><dd className="mt-1 text-gray-600 whitespace-pre-wrap break-words">{typed.description}</dd></div>
          </dl>
          {problem && <p className="ui-field-error" role="alert">{problem}</p>}
          <div className="flex flex-wrap justify-end gap-3">
            <button type="button" className="ui-button ui-button-secondary" disabled={busy} onClick={() => { setClash(null); setProblem(''); }}>Go back</button>
            <button type="button" className="ui-button ui-button-secondary" disabled={busy} onClick={() => resolveClash(typed, 'Entry replaced')}>Replace it</button>
            <button type="button" className="ui-button ui-button-primary" disabled={busy} onClick={() => resolveClash(combined, 'Added to your entry')}>{busy ? 'Saving…' : `Combine (${hoursText(combined.hours)} h)`}</button>
          </div>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog title={entry ? 'Edit entry' : 'Add entry'} description={show(day, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} onClose={onClose} busy={busy}>
      <form onSubmit={submit} className="space-y-4" noValidate>
        <Field label="Project" htmlFor="ts-project" required>
          <CategorySelect id="ts-project" value={projectId} items={projectOptions} placeholder={projects.isLoading ? 'Loading…' : 'Choose a project'}
            onChange={next => { setProjectId(next); setActivityId(''); }} />
        </Field>
        <Field label="Activity" htmlFor="ts-activity" required>
          <CategorySelect id="ts-activity" value={activityId} items={activityOptions} disabled={!projectId} onChange={setActivityId}
            placeholder={!projectId ? 'Choose a project first' : activities.isLoading ? 'Loading…' : 'Choose an activity'} />
        </Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Hours" htmlFor="ts-hours" required hint={`Type 2:34, 2h 30m, 90m or 1.5 · ${durationText(Math.max(MAX_DAY_HOURS - others, 0))} left today`}>
            <input id="ts-hours" className="ui-control" type="text" inputMode="text" autoComplete="off" placeholder="e.g. 2:34" value={hours} onChange={event => setHours(event.target.value)} />
          </Field>
          <Field label="Task number" htmlFor="ts-task" hint="Optional, e.g. an OpenProject task">
            <input id="ts-task" className="ui-control" value={taskRef} maxLength={40} onChange={event => setTaskRef(event.target.value)} />
          </Field>
        </div>
        <Field label="What did you work on?" htmlFor="ts-description" required>
          <textarea id="ts-description" className="ui-control" rows={4} maxLength={MAX_DESCRIPTION} value={description} onChange={event => setDescription(event.target.value)} />
        </Field>
        {(projects.isError || activities.isError) && <p className="ui-field-error" role="alert">Could not load the projects and activities. <button type="button" className="underline" onClick={() => { projects.refetch(); activities.refetch(); }}>Try again</button></p>}
        {problem && <p className="ui-field-error" role="alert">{problem}</p>}
        <div className="flex justify-end gap-3 pt-2">
          <button type="button" className="ui-button ui-button-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="ui-button ui-button-primary" disabled={busy}>{busy ? 'Saving…' : 'Save entry'}</button>
        </div>
      </form>
    </Dialog>
  );
}

const hm = durationText;

export default function TimesheetDashboard() {
  const [selected, setSelected] = useState(istToday);
  const [editing, setEditing] = useState<Entry | null>(null);
  const [adding, setAdding] = useState(false);
  const [preset, setPreset] = useState<Preset | null>(null);
  const [uploading, setUploading] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [monthOpen, setMonthOpen] = useState(false);
  const [removing, setRemoving] = useState<Entry | null>(null);
  const start = weekStart(selected);
  const end = addDays(start, 6);
  // currentData is only this week's data, so last week's numbers never show under the new dates while loading.
  const { data, currentData, isFetching, error, refetch } = useGetTimesheetQuery({ from: start, to: end });
  const { currentData: work } = useGetMyWeekQuery(start);
  const dayInfo = work?.days.find(item => item.date === selected);
  const [remove, removal] = useDeleteTimesheetEntryMutation();

  const today: string = data?.today || istToday();
  const editableFrom: string = data?.editableFrom || '2020-01-01';
  const isLoading = !currentData && isFetching;
  const items: Entry[] = currentData?.items || [];
  const totals: Record<string, number> = currentData?.totals || {};
  const days = useMemo(() => Array.from({ length: 7 }, (_, index) => addDays(start, index)), [start]);
  const dayEntries = items.filter(entry => entry.date === selected);
  const dayHours = totals[selected] || 0;
  const weekHours = days.reduce((sum, day) => sum + (totals[day] || 0), 0);
  // Hours per project category, for the week summary.
  const weekCategories = new Map<string, number>();
  for (const entry of items) { const key = categoryOf(entry.project).key; weekCategories.set(key, (weekCategories.get(key) || 0) + entry.hours); }
  const isFuture = selected > today;
  // The server also knows about approved weeks and days that were opened again.
  // Upcoming days can be looked at (holidays, approved leave) but not filled in yet.
  const canChange = !isFuture && (dayInfo ? dayInfo.editable : selected >= editableFrom);

  useEffect(() => { setAdding(false); setEditing(null); }, [selected]);

  const confirmRemove = async () => {
    if (!removing) return;
    try { await remove(removing._id).unwrap(); toast.success('Entry deleted'); setRemoving(null); }
    catch (failure) { toast.error(message(failure, 'Could not delete the entry')); setRemoving(null); refetch(); }
  };

  if ((error as any)?.status === 404) {
    return <div className="ui-page"><PageHeading title="Timesheet" icon={Clock} /><p className="text-gray-600">The timesheet is not switched on yet. Please check back soon.</p></div>;
  }

  const openAdd = (from: Preset | null) => { setPreset(from); setAdding(true); };
  const expected = work ? work.days.reduce((sum, day) => sum + day.expected, 0) : 0;
  const badgeText = { leave: 'Leave', holiday: 'Public Holiday', off: 'Rest day', part: 'Part leave' } as Record<string, string>;

  return (
    <div className={styles.page}>
      <header className={styles.tsHead}>
        <div><h1>Timesheet</h1><p>Detailed list of the work you logged each day</p></div>
        <div className={styles.tsActions}>
          {selected !== today && <button type="button" className="ui-button ui-button-secondary" onClick={() => setSelected(today)}>Today</button>}
          <button type="button" className="ui-button ui-button-secondary" onClick={() => setSheetOpen(true)} disabled={!currentData}><ClipboardList size={16} />Quick entry sheet</button>
          <button type="button" className="ui-button ui-button-secondary" onClick={() => setUploading(true)}><Upload size={16} />Upload from Excel</button>
          {canChange && <button type="button" className="ui-button ui-button-primary" onClick={() => openAdd(null)} disabled={!currentData}><Plus size={16} />Add entry</button>}
        </div>
      </header>

      <section className={styles.tsCard} aria-label="Your week">
        <div className={styles.strip}>
          <button type="button" className={styles.stripNav} aria-label="Previous week" onClick={() => setSelected(addDays(selected, -7))}><ChevronLeft size={20} /></button>
          <div className={styles.tiles} role="group" aria-label="Days of the week">
            {days.map(day => {
              const total = totals[day] || 0;
              const future = day > today;
              const info = work?.days.find(item => item.date === day);
              const missing = !!currentData && (info ? info.missing : !future && new Date(`${day}T00:00:00Z`).getUTCDay() !== 0) && total === 0;
              const badge = info ? badgeText[info.kind] : '';
              return (
                <button type="button" key={day} onClick={() => setSelected(day)} aria-pressed={day === selected} title={info?.label || undefined}
                  aria-label={`${show(day, { weekday: 'long', day: 'numeric', month: 'long' })}, ${hoursText(total)} hours${info?.label ? `, ${info.label}` : ''}`}
                  className={`${styles.tile} ${day === selected ? styles.tileOn : ''} ${future ? styles.future : ''} ${info?.kind === 'holiday' ? styles.holiday : ''}`}>
                  <span className={styles.badge}>{badge && <b title={info?.label || undefined}>{badge}</b>}</span>
                  <strong><span>{show(day, { weekday: 'short' })}</span><span className={styles.comma}>, </span><span>{show(day, { day: 'numeric' })}</span></strong>
                  <span className={missing ? styles.gap : undefined}>{hm(total)}</span>
                </button>
              );
            })}
          </div>
          <button type="button" className={styles.stripNav} aria-label="Next week" disabled={addDays(start, 7) > addDays(today, 7)} onClick={() => setSelected(addDays(selected, 7))}><ChevronRight size={20} /></button>
        </div>
      </section>

      {work?.week?.status === 'returned' && <p className={styles.returned}><strong>{work.week.decidedBy || 'Your approver'} returned this week:</strong> {work.week.comment}</p>}

      <section className={styles.tsCard} aria-live="polite" aria-label={show(selected, { weekday: 'long', day: 'numeric', month: 'long' })}>
        <div className={styles.listHead}>
          <h2>{show(selected, { weekday: 'long', day: 'numeric', month: 'long' })}</h2>
          {currentData && <span>{dayHours ? `${hm(dayHours)} logged` : 'Nothing logged yet'}{dayInfo?.label && ` · ${dayInfo.label}`}</span>}
        </div>
        {isLoading ? <p className={styles.tsEmpty}>Loading…</p> : error ? (
          <p className={styles.tsEmpty} role="alert">Could not load your timesheet. <button type="button" className={styles.link} onClick={() => refetch()}>Try again</button></p>
        ) : dayEntries.length === 0 ? (
          <p className={styles.tsEmpty}>{canChange ? 'What did you work on? Add it here, or start from an earlier day.' : 'There are no entries for this day.'}</p>
        ) : (
          <ul className={styles.rows}>
            {dayEntries.map(entry => { const category = categoryOf(entry.project); return (
              <li key={entry._id} className={styles.row}>
                <div className={styles.chips}>
                  <span className={styles.chip} style={{ background: category.bg, color: category.fg }}>{label(entry.project)}</span>
                  <span className={styles.chipGrey}>{label(entry.activity)}{entry.taskRef && ` · ${entry.taskRef}`}</span>
                </div>
                <p className={styles.desc} title={entry.description}>{entry.description}
                  {(entry.source !== 'web' || entry.updatedBy !== entry.employeeId) && <em> · {entry.source === 'import' ? 'Imported' : entry.source === 'bot' && entry.updatedBy === entry.employeeId ? 'Added from Chat' : 'Corrected by an administrator'}</em>}</p>
                <strong className={styles.rowHours}>{hm(entry.hours)}</strong>
                <div className={styles.tools}>
                  {canChange && <>
                    <PinButton projectId={entry.projectId} activityId={entry.activityId} name={entry.project?.name || 'project'} />
                    <button type="button" className="ui-icon-button" aria-label={`Edit entry for ${entry.project?.name || 'project'}`} onClick={() => setEditing(entry)}><Pencil size={15} /></button>
                    <button type="button" className="ui-icon-button" aria-label={`Delete entry for ${entry.project?.name || 'project'}`} onClick={() => setRemoving(entry)}><Trash2 size={15} /></button>
                  </>}
                </div>
              </li>); })}
          </ul>)}
        {canChange && currentData && <QuickFill day={selected} onPick={openAdd} />}
        {isFuture && <p className={styles.locked}>This day is still to come. You can add time from that day on.</p>}
        {!canChange && !isFuture && (
          <div className={styles.locked}><span>{dayInfo?.problem ? `${dayInfo.problem.replace(/[.]$/, '')}.` : 'This day can no longer be changed.'}</span>
            {dayInfo && work?.week?.status !== 'submitted' && work?.week?.status !== 'approved' && <LateRequest day={dayInfo} />}</div>)}
      </section>

      {!isFuture && <DailyStatusCard day={selected} />}

      <section className={styles.sumCard} aria-label="Totals">
        <div className={styles.sumRow}>
          <div><h3>Day total</h3><p>{show(selected, { weekday: 'long', day: 'numeric', month: 'long' })}</p></div>
          <strong>{hm(dayHours)}</strong>
        </div>
        <div className={styles.sumRow}>
          <div><h3>Week total</h3>
            <p>{expected > 0 ? `of ${hm(expected)} expected` : 'Hours logged this week'}
              {CATEGORIES.filter(category => weekCategories.has(category.key)).map(category => <span key={category.key} className={styles.key}><i className={styles.dot} style={{ background: category.solid }} aria-hidden="true" />{category.label} {hm(weekCategories.get(category.key)!)}</span>)}</p>
            {work?.weeklyApproval && <WeekBar data={work} weekHours={roundHours(weekHours)} />}
          </div>
          <strong>{hm(weekHours)}</strong>
        </div>
        <button type="button" className={`${styles.sumRow} ${styles.sumToggle}`} aria-expanded={monthOpen} onClick={() => setMonthOpen(open => !open)}>
          <div><h3>This month</h3><p>Hours by project, with a download</p></div>
          <ChevronDown size={20} className={monthOpen ? styles.flip : undefined} aria-hidden="true" />
        </button>
        {monthOpen && <div className={styles.monthWrap}><MonthCard /></div>}
      </section>
      {isFetching && !isLoading && <p className="sr-only" role="status">Updating…</p>}

      {(adding || editing) && <EntryDialog key={editing?._id || 'new'} day={selected} entry={editing} preset={preset} dayHours={dayHours} onClose={() => { setAdding(false); setEditing(null); }} onConflict={refetch} />}
      {sheetOpen && data && <TimesheetSheet today={data.today} editableFrom={data.editableFrom} onClose={() => setSheetOpen(false)} />}
      {uploading && <TimesheetUpload onClose={() => setUploading(false)} />}
      {removing && (
        <Dialog title="Delete this entry?" description={`${label(removing.project)} · ${hoursText(removing.hours)} h on ${show(removing.date, { day: 'numeric', month: 'short' })}`} onClose={() => setRemoving(null)} busy={removal.isLoading}>
          <div className="flex justify-end gap-3">
            <button className="ui-button ui-button-secondary" onClick={() => setRemoving(null)} disabled={removal.isLoading}>Keep it</button>
            <button className="ui-button ui-button-primary" onClick={confirmRemove} disabled={removal.isLoading}>{removal.isLoading ? 'Deleting…' : 'Delete'}</button>
          </div>
        </Dialog>)}
    </div>
  );
}
