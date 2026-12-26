'use client';

import { useState } from 'react';
import toast from 'react-hot-toast';
import { ChevronLeft, ChevronRight, Copy, Download, Pin as PinIcon, X } from 'lucide-react';
import CategorySelect from '../CategorySelect';
import { useGetProjectsQuery } from '@/lib/api';
import {
  downloadMonth, useCopyEntriesMutation, useGetMyStatusQuery, useGetMySummaryQuery, useGetPinsQuery,
  useSaveMyStatusMutation, useSavePinsMutation, type MyStatus,
} from '@/lib/worklogApi';
import { errorText, istToday, showDay } from '@/lib/days';
import { categoryOf } from '@/lib/listCategories';
import styles from './worklog.module.css';

// Copy earlier work, or start an entry from a pinned project.
export function QuickFill({ day, onPick }: { day: string; onPick: (pin: { projectId: string; activityId: string }) => void }) {
  const { data } = useGetPinsQuery();
  const [savePins] = useSavePinsMutation();
  const [copy, copying] = useCopyEntriesMutation();
  const pins = data?.pins || [];
  const run = async () => {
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
    <button type="button" className={styles.link} disabled={copying.isLoading} onClick={run}><Copy size={15} aria-hidden="true" />Copy last day</button>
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

function StatusForm({ data }: { data: MyStatus }) {
  const [next, setNext] = useState(data.status?.next || '');
  const [blocker, setBlocker] = useState(data.status?.blocker || '');
  const [project, setProject] = useState(data.status?.blockerProjectId || '');
  const [save, saving] = useSaveMyStatusMutation();
  const projects = useGetProjectsQuery({ limit: 1000 });
  const changed = next !== (data.status?.next || '') || blocker !== (data.status?.blocker || '') || project !== (data.status?.blockerProjectId || '');
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    try { await save({ date: data.date, next, blocker, blockerProjectId: blocker.trim() && project ? project : null }).unwrap(); toast.success('Plan saved'); } catch (error) { toast.error(errorText(error, 'Could not save your plan')); }
  };
  if (!data.editable) return <dl className={styles.read}><div><dt>Next</dt><dd>{next || 'Nothing written'}</dd></div><div><dt>Blocked by</dt><dd>{blocker || 'Nothing'}</dd></div></dl>;
  return <form onSubmit={submit} className={styles.form}>
    {data.previous && <p className={styles.planned} style={{ margin: 0 }}><b>Your plan from {showDay(data.previous.date, { weekday: 'long' })}</b>{data.previous.next}</p>}
    <div><label htmlFor="status-next">What is next?</label><textarea id="status-next" className="ui-control" rows={2} maxLength={1000} value={next} onChange={event => setNext(event.target.value)} /></div>
    <div><label htmlFor="status-blocker">Is anything blocking you?</label><textarea id="status-blocker" className="ui-control" rows={2} maxLength={1000} placeholder="Leave empty if not" value={blocker} onChange={event => setBlocker(event.target.value)} /></div>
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
