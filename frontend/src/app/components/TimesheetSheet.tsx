'use client';

import { useEffect, useMemo, useState } from 'react';
import { useSelector } from 'react-redux';
import toast from 'react-hot-toast';
import { Plus, Trash2 } from 'lucide-react';
import { RootState } from '@/lib/store';
import { useGetActivitiesQuery, useGetProjectsQuery, useSubmitTimesheetSheetMutation } from '@/lib/api';
import { hoursText, parseHours, show } from '@/lib/timesheetDays';
import { Dialog } from './ui/WorkspaceUI';
import CategorySelect from './CategorySelect';

// A quick entry sheet: several days' work typed in one go, saved with one Submit. Nothing is stored for the sheet
// itself. Saved rows become normal timesheet entries and the sheet opens empty the next time. An unfinished sheet
// is kept in this browser tab until it is submitted or cleared.

type Row = { key: string; date: string; projectId: string; activityId: string; taskRef: string; hours: string; description: string };
type Named = { _id: string; name: string; code?: string | null; active: boolean; projectId?: string | null };
type Result = {
  ok: boolean; error?: string; errors: { row: number; message: string }[];
  counts: { rows: number; created: number; updated: number; unchanged: number };
  rows: { row: number; date: string | null; project: string; activity: string; taskRef: string; hours: number | null; action: 'create' | 'update' | 'unchanged' | null; savedHours: number | null }[];
};

const START_ROWS = 10;
let counter = 0;
const newKey = () => `row-${Date.now()}-${(counter += 1)}`;
const blankRow = (date: string): Row => ({ key: newKey(), date, projectId: '', activityId: '', taskRef: '', hours: '', description: '' });
// A row counts as filled in once anything except its date is chosen or typed (the date is always pre-set).
const isEmpty = (row: Row) => !row.projectId && !row.activityId && !row.taskRef.trim() && !row.hours.trim() && !row.description.trim();
const autosize = (element: HTMLTextAreaElement | null) => { if (element) { element.style.height = 'auto'; element.style.height = `${element.scrollHeight}px`; } };
const norm = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();

// Splits text copied from Excel (tab separated, quotes around cells that contain line breaks) into rows of cells.
export const parseTable = (text: string) => {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') { cell += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === '\t') { row.push(cell); cell = ''; }
    else if (char === '\n' || char === '\r') { if (char === '\r' && text[index + 1] === '\n') index += 1; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += char;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(cells => cells.some(value => value.trim() !== ''));
};

const toDay = (text: string) => {
  const value = text.trim();
  let match = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (match) return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
  match = value.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  return match ? `${match[3]}-${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')}` : '';
};

export default function TimesheetSheet({ today, editableFrom, onClose }: { today: string; editableFrom: string; onClose: () => void }) {
  const user = useSelector((state: RootState) => state.auth.user) as any;
  const storageKey = `ydesk-timesheet-sheet:${user?._id || user?.id || user?.email || 'me'}`;
  const projects = useGetProjectsQuery({ limit: 200 });
  const activities = useGetActivitiesQuery({ limit: 200 });
  const [send, { isLoading }] = useSubmitTimesheetSheetMutation();

  const blank = () => Array.from({ length: START_ROWS }, () => blankRow(today));
  const [rows, setRows] = useState<Row[]>(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) || 'null');
      if (Array.isArray(saved) && saved.length) return saved.map((row: Row) => ({ ...blankRow(today), ...row, key: newKey() }));
    } catch { /* an unreadable draft is ignored */ }
    return blank();
  });
  const [result, setResult] = useState<Result | null>(null);
  const [sent, setSent] = useState<{ keys: string[]; rows: any[] } | null>(null);
  const [stage, setStage] = useState<'edit' | 'confirm'>('edit');
  const [message, setMessage] = useState('');

  const projectList: Named[] = projects.data?.items || [];
  const activityList: Named[] = activities.data?.items || [];
  const activitiesFor = (projectId: string) => (projectId ? activityList.filter(item => !item.projectId || item.projectId === projectId) : []);

  // Keep the unfinished sheet for this browser tab.
  useEffect(() => {
    try {
      if (rows.every(isEmpty)) sessionStorage.removeItem(storageKey);
      else sessionStorage.setItem(storageKey, JSON.stringify(rows));
    } catch { /* storage may be unavailable; the sheet still works */ }
  }, [rows, storageKey]);

  // Like Excel: typing into the last row adds a fresh empty row below it.
  const change = (key: string, patch: Partial<Row>) => {
    setRows(list => {
      const next = list.map(row => (row.key === key ? { ...row, ...patch } : row));
      const last = next[next.length - 1];
      return last && !isEmpty(last) && next.length < 500 ? [...next, blankRow(last.date)] : next;
    });
    setResult(null); setStage('edit'); setMessage('');
  };
  const addRow = () => setRows(list => { const last = list[list.length - 1]; return [...list, blankRow(last?.date || today)]; });
  const removeRow = (key: string) => { setRows(list => (list.length > 1 ? list.filter(row => row.key !== key) : [blankRow(today)])); setResult(null); setStage('edit'); };
  const clear = () => { setRows(blank()); setResult(null); setSent(null); setStage('edit'); setMessage(''); try { sessionStorage.removeItem(storageKey); } catch { /* ignore */ } };

  const filled = rows.filter(row => !isEmpty(row));
  const typedHours = useMemo(() => Math.round(filled.reduce((sum, row) => sum + (parseHours(row.hours) || 0), 0) * 100) / 100, [filled]);
  const errorsByKey = useMemo(() => {
    const map = new Map<string, string[]>();
    if (result && !result.ok && sent) for (const error of result.errors) { const key = sent.keys[error.row - 1]; if (key) map.set(key, [...(map.get(key) || []), error.message]); }
    return map;
  }, [result, sent]);

  // Several cells copied from Excel in the order Date, Project, Activity, Task Ref, Hours, Description fill rows in one go.
  const onPaste = (event: React.ClipboardEvent) => {
    const text = event.clipboardData.getData('text');
    if (!/[\t\n]/.test(text.replace(/\n$/, ''))) return; // a single value pastes normally
    event.preventDefault();
    let table = parseTable(text);
    if (table[0] && norm(table[0][0] || '') === 'date') table = table.slice(1);
    let unmatched = 0;
    const added: Row[] = table.slice(0, 500).map(cells => {
      const project = projectList.find(item => norm(item.name) === norm(cells[1] || ''));
      const activity = project ? activitiesFor(project._id).find(item => norm(item.name) === norm(cells[2] || '')) : undefined;
      if ((cells[1] || cells[2]) && (!project || !activity)) unmatched += 1;
      return { key: newKey(), date: toDay(cells[0] || '') || today, projectId: project?._id || '', activityId: activity?._id || '', taskRef: (cells[3] || '').trim(), hours: (cells[4] || '').trim(), description: (cells[5] || '').trim() };
    });
    setRows(list => [...list.filter(row => !isEmpty(row)), ...added]);
    setResult(null); setStage('edit'); setMessage('');
    toast.success(`${added.length} ${added.length === 1 ? 'row' : 'rows'} pasted`);
    if (unmatched) toast.error(`${unmatched} ${unmatched === 1 ? 'row has' : 'rows have'} a project or activity that is not in the lists. Pick ${unmatched === 1 ? 'it' : 'them'} yourself.`);
  };

  const failed = (body: any) => setMessage(body?.error || 'Something went wrong. Please try again.');

  const save = async (payload: { keys: string[]; rows: any[] }) => {
    const reply: any = await send({ rows: payload.rows, dryRun: false });
    const body = reply.data || reply.error?.data;
    if (reply.data?.ok) {
      toast.success(`Timesheet updated: ${body.counts.created} added, ${body.counts.updated} replaced`);
      try { sessionStorage.removeItem(storageKey); } catch { /* ignore */ }
      onClose();
    } else if (body?.counts) { setResult(body); setStage('edit'); }
    else failed(body);
  };

  const submit = async () => {
    setMessage('');
    if (!filled.length) return setMessage('Fill in at least one row first.');
    const payload = { keys: filled.map(row => row.key), rows: filled.map(({ date, projectId, activityId, taskRef, hours, description }) => ({ date, projectId, activityId, taskRef: taskRef.trim(), hours: hours.trim(), description: description.trim() })) };
    setSent(payload);
    const reply: any = await send({ rows: payload.rows, dryRun: true });
    const body = reply.data || reply.error?.data;
    if (!body?.counts) return failed(body);
    setResult(body);
    if (!body.ok) return;
    if (body.counts.updated > 0) return setStage('confirm'); // some rows would replace saved entries: ask first
    await save(payload);
  };

  const replaced = result?.rows.filter(row => row.action === 'update') || [];

  return (
    <Dialog extraWide title="Quick entry sheet" description="Type your work like in Excel, one row per piece of work, then submit. Every row is checked first; nothing is saved unless all rows are correct." onClose={onClose} busy={isLoading}>
      {stage === 'confirm' && result ? (
        <div className="space-y-4">
          <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900" role="status">
            {replaced.length === 1 ? '1 row matches' : `${replaced.length} rows match`} an entry you already saved (same day, project, activity and task). Saving will <strong>replace</strong> the saved hours and description:
          </p>
          <ul className="space-y-1 text-sm text-gray-800">
            {replaced.map(row => <li key={row.row}>{row.date && show(row.date, { day: 'numeric', month: 'short' })} · {row.project} · {row.activity}{row.taskRef && ` (${row.taskRef})`}: <strong>{hoursText(row.savedHours ?? 0)} h → {hoursText(row.hours ?? 0)} h</strong></li>)}
          </ul>
          <p className="text-sm text-gray-600">{result.counts.created} new {result.counts.created === 1 ? 'entry' : 'entries'} will also be added.</p>
          {message && <p className="text-sm text-red-700" role="alert">{message}</p>}
          <div className="flex justify-end gap-3">
            <button className="ui-button ui-button-secondary" onClick={() => setStage('edit')} disabled={isLoading}>Back to the sheet</button>
            <button className="ui-button ui-button-primary" onClick={() => sent && save(sent)} disabled={isLoading}>{isLoading ? 'Saving…' : 'Replace and save'}</button>
          </div>
        </div>
      ) : (
        <div onPaste={onPaste}>
          <div className="overflow-x-auto rounded-md border border-gray-300">
            <table className="w-full min-w-[1020px] table-fixed border-collapse text-sm">
              <colgroup><col style={{ width: 40 }} /><col style={{ width: 138 }} /><col style={{ width: 230 }} /><col style={{ width: 215 }} /><col style={{ width: 96 }} /><col style={{ width: 78 }} /><col /><col style={{ width: 44 }} /></colgroup>
              <thead>
                <tr className="bg-gray-100 text-left text-xs font-semibold uppercase text-gray-600">
                  <th className="border border-gray-300 px-2 py-2 text-center">#</th>
                  <th className="border border-gray-300 px-2 py-2">Date</th>
                  <th className="border border-gray-300 px-2 py-2">Project</th>
                  <th className="border border-gray-300 px-2 py-2">Activity</th>
                  <th className="border border-gray-300 px-2 py-2">Task no.</th>
                  <th className="border border-gray-300 px-2 py-2 text-right">Hours</th>
                  <th className="border border-gray-300 px-2 py-2">What did you work on?</th>
                  <th className="border border-gray-300 px-2 py-2"><span className="sr-only">Remove</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => {
                  const problems = errorsByKey.get(row.key) || [];
                  const options = activitiesFor(row.projectId);
                  const cell = `border ${problems.length ? 'border-red-300 bg-red-50' : 'border-gray-300 bg-white'} p-0 align-top`;
                  const bare = 'block w-full bg-transparent px-2 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-inset focus:ring-blue-500';
                  return [
                    <tr key={row.key}>
                      <td className={`${cell} bg-gray-50 px-1 py-2 text-center text-xs text-gray-500`}>{index + 1}</td>
                      <td className={cell}><input aria-label={`Row ${index + 1} date`} type="date" className={bare} value={row.date} min={editableFrom} max={today} onChange={event => change(row.key, { date: event.target.value })} /></td>
                      <td className={cell}>
                        <CategorySelect grid id={`p-${row.key}`} label={`Row ${index + 1} project`} value={row.projectId} items={projectList} placeholder={projects.isLoading ? 'Loading…' : 'Choose project'}
                          onChange={next => change(row.key, { projectId: next, activityId: activitiesFor(next).some(item => item._id === row.activityId) ? row.activityId : '' })} />
                      </td>
                      <td className={cell}>
                        <CategorySelect grid id={`a-${row.key}`} label={`Row ${index + 1} activity`} value={row.activityId} items={options} disabled={!row.projectId} onChange={next => change(row.key, { activityId: next })}
                          placeholder={!row.projectId ? 'Project first' : activities.isLoading ? 'Loading…' : 'Choose activity'} />
                      </td>
                      <td className={cell}><input aria-label={`Row ${index + 1} task number`} className={bare} maxLength={40} value={row.taskRef} onChange={event => change(row.key, { taskRef: event.target.value })} /></td>
                      <td className={cell}><input aria-label={`Row ${index + 1} hours`} className={`${bare} text-right`} inputMode="text" placeholder="2:34" value={row.hours} onChange={event => change(row.key, { hours: event.target.value })} /></td>
                      <td className={cell}><textarea aria-label={`Row ${index + 1} description`} ref={autosize} rows={1} className={`${bare} resize-none overflow-hidden`} maxLength={1000} value={row.description} onChange={event => { autosize(event.target); change(row.key, { description: event.target.value }); }} /></td>
                      <td className={`${cell} text-center`}><button type="button" className="px-2 py-2 text-gray-400 hover:text-red-600 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-blue-500" onClick={() => removeRow(row.key)} aria-label={`Remove row ${index + 1}`} title="Remove this row"><Trash2 size={15} /></button></td>
                    </tr>,
                    problems.length > 0 && (
                      <tr key={`${row.key}-problems`}><td colSpan={8} className="border border-red-300 bg-red-50 px-3 py-1.5 text-xs text-red-700" role="alert">Row {index + 1}: {problems.join(' · ')}</td></tr>)
                  ];
                })}
              </tbody>
            </table>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <button className="ui-button ui-button-secondary" onClick={addRow}><Plus size={16} />Add row</button>
              <button className="ui-button ui-button-secondary" onClick={clear} disabled={isLoading || rows.every(isEmpty)}>Clear sheet</button>
              <span className="text-xs text-gray-500">Tip: you can paste rows copied from Excel (Date, Project, Activity, Task Ref, Hours, Description).</span>
            </div>
            <p className="text-sm text-gray-700">{filled.length} {filled.length === 1 ? 'row' : 'rows'} · <strong>{hoursText(typedHours)} h</strong></p>
          </div>

          {message && <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{message}</p>}
          {result && !result.ok && <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800" role="alert">Nothing was saved. Fix the {result.errors.length === 1 ? 'problem' : `${result.errors.length} problems`} marked above and submit again.</p>}

          <div className="mt-5 flex justify-end gap-3">
            <button className="ui-button ui-button-secondary" onClick={onClose} disabled={isLoading}>Close</button>
            <button className="ui-button ui-button-primary" onClick={submit} disabled={isLoading || filled.length === 0}>{isLoading ? 'Checking…' : 'Submit'}</button>
          </div>
        </div>)}
    </Dialog>
  );
}
