'use client';

import { useState } from 'react';
import toast from 'react-hot-toast';
import { Check, ChevronLeft, ChevronRight, Clock, Copy, Download, Pin as PinIcon, X } from 'lucide-react';
import { Dialog, Field } from '../ui/WorkspaceUI';
import CategorySelect from '../CategorySelect';
import { useGetProjectsQuery } from '@/lib/api';
import {
  downloadMonth, useCopyEntriesMutation, useGetMyStatusQuery, useGetMySummaryQuery, useGetPinsQuery, useRecallWeekMutation, useRequestLateEntryMutation,
  useSaveMyStatusMutation, useSavePinsMutation, useSubmitWeekMutation, type Day, type MyStatus, type MyWeek,
} from '@/lib/worklogApi';
import { addDays, errorText, istToday, showDay } from '@/lib/days';
import { categoryOf } from '@/lib/listCategories';
import styles from './worklog.module.css';

// Where this week stands: open, waiting, approved or returned.
export function WeekBar({ data, weekHours }: { data: MyWeek; weekHours: number }) {
  const [submit, submitting] = useSubmitWeekMutation();
  const [recall, recalling] = useRecallWeekMutation();
  const [asking, setAsking] = useState(false);
  const status = data.week?.status;
  const missing = data.days.filter(day => day.missing);
  const ahead = addDays(data.weekStart, 6) > data.today;
  const send = async () => {
    try { await submit(data.weekStart).unwrap(); toast.success('Week sent for approval'); } catch (error) { toast.error(errorText(error, 'Could not submit the week')); }
    setAsking(false);
  };
  const takeBack = async () => { try { await recall(data.weekStart).unwrap(); toast.success('You can change this week again'); } catch (error) { toast.error(errorText(error, 'Could not take the week back')); } };
  return <div className={styles.approval}>
    {status === 'approved' && <span className={styles.ok}><Check size={16} aria-hidden="true" />Approved{data.week?.decidedBy ? ` by ${data.week.decidedBy}` : ''}</span>}
    {status === 'submitted' && <><span><Clock size={16} aria-hidden="true" />Waiting for approval</span><button type="button" className="ui-button ui-button-secondary" disabled={recalling.isLoading} onClick={takeBack}>Take back</button></>}
    {status !== 'approved' && status !== 'submitted' && <button type="button" className="ui-button ui-button-secondary" disabled={!weekHours || submitting.isLoading} onClick={() => setAsking(true)}>{status === 'returned' ? 'Submit again' : 'Submit week'}</button>}
    {asking && <Dialog title="Submit this week?" description={`${weekHours} h logged. You cannot change it while it waits, unless you take it back.`} onClose={() => setAsking(false)} busy={submitting.isLoading}>
      {missing.length > 0 && <p className="ui-note mb-4">Nothing is logged on {missing.map(day => showDay(day.date, { weekday: 'long' })).join(', ')}.</p>}
      {ahead && <p className="ui-note mb-4">This week is not over. You will not be able to add the remaining days unless you take it back.</p>}
      <div className="flex justify-end gap-3"><button type="button" className="ui-button ui-button-secondary" onClick={() => setAsking(false)}>Not yet</button><button type="button" className="ui-button ui-button-primary" disabled={submitting.isLoading} onClick={send}>Submit week</button></div>
    </Dialog>}
  </div>;
}

// Copy earlier work, or start an entry from a pinned project.
export function QuickFill({ day, onPick }: { day: string; onPick: (pin: { projectId: string; activityId: string }) => void }) {
  const { data } = useGetPinsQuery();
  const [savePins] = useSavePinsMutation();
  const [copy, copying] = useCopyEntriesMutation();
  const pins = data?.pins || [];
  const run = async () => {
    if (copying.isLoading) return;
    try {
      const { created, skipped } = await copy({ to: day }).unwrap();
      const why = skipped.slice(0, 3).map(item => `${showDay(item.date)}: ${item.reason}`).join('\n');
      if (created) toast.success(`${created} ${created === 1 ? 'entry' : 'entries'} copied. Check the descriptions.${why ? `\nSkipped:\n${why}` : ''}`, { duration: 6000 });
      else toast(why ? `Nothing was copied.\n${why}` : 'Nothing to copy', { duration: 6000 });
    } catch (error) { toast.error(errorText(error, 'Could not copy')); }
  };
  const unpin = async (projectId: string, activityId: string) => {
    try { await savePins(pins.filter(pin => pin.projectId !== projectId || pin.activityId !== activityId).map(pin => ({ projectId: pin.projectId, activityId: pin.activityId }))).unwrap(); } catch (error) { toast.error(errorText(error, 'Could not remove the pin')); }
  };
  return <div className={styles.quick} role="group" aria-label="Quick fill">
    <button type="button" className={styles.link} aria-disabled={copying.isLoading || undefined} onClick={run}><Copy size={15} aria-hidden="true" />{copying.isLoading ? 'Copying…' : 'Copy last day'}</button>
    {pins.map(pin => <span key={`${pin.projectId}${pin.activityId}`} className={styles.pin}>
      <button type="button" className={styles.link} aria-label={`Add ${pin.project.name}, ${pin.activity.name}`} onClick={() => onPick(pin)}><i className={styles.dot} style={{ background: categoryOf(pin.project).solid }} aria-hidden="true" />{pin.project.name}, {pin.activity.name}</button>
      <button type="button" className={styles.unpin} aria-label={`Unpin ${pin.project.name}, ${pin.activity.name}`} onClick={() => unpin(pin.projectId, pin.activityId)}><X size={14} /></button>
    </span>)}
  </div>;
}

export function PinButton({ projectId, activityId, name }: { projectId: string; activityId: string; name: string }) {
  const { data } = useGetPinsQuery();
  const [savePins, saving] = useSavePinsMutation();
  const pins = (data?.pins || []).map(pin => ({ projectId: pin.projectId, activityId: pin.activityId }));
  if (!data || pins.some(pin => pin.projectId === projectId && pin.activityId === activityId)) return null;
  return <button type="button" className="ui-icon-button" aria-label={`Pin ${name}`} title="Pin for quick entry" disabled={saving.isLoading} onClick={async () => {
    try { await savePins([...pins, { projectId, activityId }]).unwrap(); toast.success('Pinned'); } catch (error) { toast.error(errorText(error, 'Could not pin this')); }
  }}><PinIcon size={16} /></button>;
}

export function LateRequest({ day }: { day: Day }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [send, sending] = useRequestLateEntryMutation();
  if (day.lateRequest?.status === 'pending') return <span>Your request to open this day is waiting for approval.</span>;
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    try { await send({ date: day.date, reason }).unwrap(); toast.success('Request sent'); setOpen(false); setReason(''); } catch (error) { toast.error(errorText(error, 'Could not send the request')); }
  };
  return <>
    {day.lateRequest?.status === 'refused' && <span>Your last request was refused{day.lateRequest.comment ? `: ${day.lateRequest.comment}` : '.'}</span>}
    <button type="button" className="ui-button ui-button-secondary" onClick={() => setOpen(true)}>Ask to open this day</button>
    {open && <Dialog title="Ask to open this day" description={showDay(day.date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} onClose={() => setOpen(false)} busy={sending.isLoading}>
      <form onSubmit={submit} className="space-y-4"><Field label="Why is it late?" htmlFor="late-reason" required hint="If approved, the day opens for 3 days."><textarea id="late-reason" className="ui-control" rows={3} maxLength={500} required value={reason} onChange={event => setReason(event.target.value)} /></Field>
        <div className="flex justify-end gap-3"><button type="button" className="ui-button ui-button-secondary" onClick={() => setOpen(false)}>Cancel</button><button type="submit" className="ui-button ui-button-primary" disabled={sending.isLoading || !reason.trim()}>Send request</button></div></form>
    </Dialog>}
  </>;
}

function StatusForm({ data }: { data: MyStatus }) {
  const [next, setNext] = useState(data.status?.next || '');
  const [blocker, setBlocker] = useState(data.status?.blocker || '');
  const [project, setProject] = useState(data.status?.blockerProjectId || '');
  const [save, saving] = useSaveMyStatusMutation();
  const projects = useGetProjectsQuery({ limit: 1000, mine: true });
  const changed = next !== (data.status?.next || '') || blocker !== (data.status?.blocker || '') || project !== (data.status?.blockerProjectId || '');
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    try { await save({ date: data.date, next, blocker, blockerProjectId: blocker.trim() && project ? project : null }).unwrap(); toast.success('Plan saved'); } catch (error) { toast.error(errorText(error, 'Could not save your plan')); }
  };
  if (!data.editable) return <dl className={styles.read}><div><dt>Next</dt><dd>{next || 'Nothing written'}</dd></div><div><dt>Blocked by</dt><dd>{blocker || 'Nothing'}</dd></div></dl>;
  return <form onSubmit={submit} className={styles.form}>
    {data.previous && <p className={styles.planned} style={{ margin: 0 }}><b>Your plan from {showDay(data.previous.date, { weekday: 'long' })}</b>{data.previous.next}</p>}
    <div><label htmlFor="status-next">What is next?</label><textarea id="status-next" className="ui-control" rows={2} maxLength={1000} value={next} onChange={event => setNext(event.target.value)} /></div>
    <div><label htmlFor="status-blocker">Is anything blocking you?</label><textarea id="status-blocker" className="ui-control" rows={2} maxLength={1000} placeholder="Leave empty if not" value={blocker} onChange={event => setBlocker(event.target.value)} />{data.status?.blockerResolvedAt && blocker === data.status.blocker && <p className={styles.source}>Marked as resolved</p>}</div>
    {blocker.trim() && <div><label htmlFor="status-project">Which project?</label><CategorySelect id="status-project" value={project} items={projects.data?.items || []} placeholder="Choose a project" emptyLabel="No particular project" onChange={setProject} /></div>}
    <div className={styles.save}><span role="status">{!changed && data.status ? 'Saved' : ''}</span>{(changed || !data.status) && <button type="submit" className="ui-button ui-button-primary" disabled={!changed || saving.isLoading}>{saving.isLoading ? 'Saving…' : 'Save'}</button>}</div>
  </form>;
}
export function DailyStatusCard({ day }: { day: string }) {
  const query = useGetMyStatusQuery(day);
  const data = query.currentData;
  return <section className={styles.note}><h2>Plan and blockers</h2>
    {data ? <StatusForm key={`${data.date}${data.status?._id || ''}`} data={data} /> : query.isError ? <p className={styles.read} role="alert">Could not load your plan. <button type="button" className="underline" onClick={() => query.refetch()}>Try again</button></p> : <p className={styles.read}>Loading…</p>}
  </section>;
}

const moveMonth = (month: string, by: number) => { const [year, number] = month.split('-').map(Number); return new Date(Date.UTC(year, number - 1 + by, 1)).toISOString().slice(0, 7); };
export function MonthCard() {
  const thisMonth = istToday().slice(0, 7);
  const [month, setMonth] = useState(thisMonth);
  const [all, setAll] = useState(false);
  const query = useGetMySummaryQuery(month);
  const data = query.currentData;
  const projects = data?.projects || [];
  return <section className={styles.month}>
    <div className={styles.monthTop}><h2>{showDay(`${month}-01`, { month: 'long', year: 'numeric' })}</h2><div>
      <button type="button" aria-label="Previous month" onClick={() => setMonth(moveMonth(month, -1))}><ChevronLeft size={18} /></button>
      <button type="button" aria-label="Next month" disabled={month >= thisMonth} onClick={() => setMonth(moveMonth(month, 1))}><ChevronRight size={18} /></button></div></div>
    {query.isError ? <p role="alert" className={styles.big}>Could not load this month. <button type="button" className="underline" onClick={() => query.refetch()}>Try again</button></p> : !data ? <p className={styles.big}>Loading…</p> : !projects.length ? <p className={styles.big}>Nothing logged this month.</p> : <>
      <p className={styles.big}><strong>{data.totalHours.toLocaleString('en-IN')} h</strong>over {data.daysLogged} {data.daysLogged === 1 ? 'day' : 'days'}</p>
      <ul className={styles.projects}>{(all ? projects : projects.slice(0, 5)).map(row => <li key={row.name}><i className={styles.dot} style={{ background: categoryOf(row).solid }} aria-hidden="true" /><span title={row.name}>{row.name}</span><b>{row.hours} h</b></li>)}</ul>
      {projects.length > 5 && <button type="button" className={styles.link} style={{ marginLeft: -10 }} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${projects.length}`}</button>}
      <button type="button" className={styles.link} style={{ marginLeft: -10 }} onClick={() => downloadMonth(month).catch(() => toast.error('Could not download the file'))}><Download size={15} aria-hidden="true" />Download Excel</button></>}
  </section>;
}
