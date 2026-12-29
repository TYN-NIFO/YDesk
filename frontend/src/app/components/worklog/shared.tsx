'use client';

import type { ReactNode } from 'react';
import { AlertTriangle, ArrowLeft, CheckCircle, ChevronLeft, ChevronRight, Clock, Users, type LucideIcon } from 'lucide-react';
import KpiRow, { type KpiTone } from '../ui/KpiRow';
import { PageHeading } from '../ui/WorkspaceUI';
import { addDays, errorText, showDay, showWeek, weekStartOf } from '@/lib/days';
import { categoryOf } from '@/lib/listCategories';
import type { NamedHours } from '@/lib/worklogApi';
import styles from './worklog.module.css';

const TONES = { good: '#1b7a45', warn: '#9a5b00', bad: '#b42318', info: '#2f5b9c', plain: '#5a6a82' };
export function Tag({ tone = 'plain', children }: { tone?: keyof typeof TONES; children: ReactNode }) {
  return <span className={styles.tag} style={{ color: TONES[tone] }}>{children}</span>;
}

export function PageTop({ title, description, icon, onBack, children }: { title: string; description?: string; icon?: LucideIcon; onBack?: () => void; children?: ReactNode }) {
  return <PageHeading title={title} description={description} icon={icon} onBack={onBack} actions={children} />;
}

export function Tabs<Id extends string>({ label, tabs, value, onChange }: { label: string; tabs: { id: Id; label: string; count?: number }[]; value: Id; onChange: (id: Id) => void }) {
  return <div className="border-b border-gray-200 mb-6"><nav className="ui-tabs -mb-px flex gap-6 overflow-x-auto whitespace-nowrap" aria-label={label}>
    {tabs.map(tab => <button key={tab.id} type="button" onClick={() => onChange(tab.id)} aria-current={value === tab.id ? 'page' : undefined}
      className={`ui-tab border-b-2 ${value === tab.id ? 'border-blue-600' : 'border-transparent'}`}>{tab.label}{!!tab.count && <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-900">{tab.count}</span>}</button>)}
  </nav></div>;
}

// The server's own message (error, plus details when they say more), or the fallback.
export const serverText = (error: any, fallback: string): string => {
  const main = errorText(error, fallback);
  const raw = error?.data?.details;
  const details = typeof raw === 'string' ? raw : Array.isArray(raw) ? raw.map((item: any) => (typeof item === 'string' ? item : item?.message || item?.msg)).filter(Boolean).join('; ') : '';
  return details && details !== main && !main.includes(details) ? `${main}: ${details}` : main;
};

// Shows loading, failure and nothing-here the same way everywhere.
export function State({ query, empty, children }: { query: { isLoading: boolean; isError: boolean; error?: unknown; refetch: () => unknown }; empty?: string | false; children: ReactNode }) {
  if (query.isLoading) return <p className="px-6 pb-6 pt-2 text-sm text-gray-600" role="status">Loading…</p>;
  if (query.isError) {
    const text = serverText(query.error, 'Could not load this');
    return <p className="px-6 pb-6 pt-2 text-sm text-red-700" role="alert">{/[.!?]$/.test(text) ? text : `${text}.`} <button type="button" className="underline" onClick={() => query.refetch()}>Try again</button></p>;
  }
  if (empty) return <p className="px-6 pb-6 pt-2 text-sm text-gray-600">{empty}</p>;
  return <>{children}</>;
}

export function Card({ title, note, actions, children }: { title: string; note?: string; actions?: ReactNode; children: ReactNode }) {
  return <section className={styles.panel}><div className={styles.panelTop}><div><h2>{title}</h2>{note && <p>{note}</p>}</div>{actions}</div>{children}</section>;
}

const FIGURE_LOOK: { icon: LucideIcon; tone: KpiTone }[] = [
  { icon: Clock, tone: 'slate' }, { icon: Users, tone: 'blue' }, { icon: CheckCircle, tone: 'green' }, { icon: AlertTriangle, tone: 'yellow' },
];
export function Figures({ items }: { items: { label: string; value: string }[] }) {
  return <KpiRow kpis={items.map((item, index) => ({ label: item.label, value: item.value, ...FIGURE_LOOK[index % FIGURE_LOOK.length] }))} />;
}

export function Stepper({ value, today, step, onChange }: { value: string; today: string; step: 'day' | 'week'; onChange: (day: string) => void }) {
  const size = step === 'day' ? 1 : 7;
  const next = addDays(value, size);
  const blocked = step === 'day' ? next > today : weekStartOf(next) > today;
  return <div className={styles.nav}>
    <button type="button" aria-label={`Previous ${step}`} onClick={() => onChange(addDays(value, -size))}><ChevronLeft size={20} /></button>
    <span aria-live="polite">{step === 'day' ? showDay(value, { weekday: 'long', day: 'numeric', month: 'long' }) : showWeek(weekStartOf(value))}</span>
    <button type="button" aria-label={`Next ${step}`} disabled={blocked} onClick={() => onChange(next > today ? today : next)}><ChevronRight size={20} /></button>
  </div>;
}

export function RangePicker({ from, to, today, onChange }: { from: string; to: string; today: string; onChange: (range: { from: string; to: string }) => void }) {
  return <div className="flex flex-wrap items-end gap-3">
    <label className="text-sm text-gray-700">From<input type="date" className="ui-control mt-1" value={from} max={to} onChange={event => event.target.value && onChange({ from: event.target.value, to })} /></label>
    <label className="text-sm text-gray-700">To<input type="date" className="ui-control mt-1" value={to} min={from} max={today} onChange={event => event.target.value && onChange({ from, to: event.target.value })} /></label>
  </div>;
}

const BAR = '#3b6cb7'; // one measure, one colour
// Hours as bars, longest first. The number is always written, so the bar is never the only way to read it.
export function HourBars({ rows, limit = 10 }: { rows: NamedHours[]; limit?: number }) {
  const shown = rows.slice(0, limit);
  const rest = rows.slice(limit);
  const list = rest.length ? [...shown, { name: `${rest.length} more`, hours: Math.round(rest.reduce((sum, row) => sum + row.hours, 0) * 100) / 100 }] : shown;
  const most = Math.max(...list.map(row => row.hours), 1);
  const total = rows.reduce((sum, row) => sum + row.hours, 0) || 1;
  return <ul className="space-y-3 px-6 pb-6 pt-2">{list.map(row => <li key={row.name} title={`${row.name}: ${row.hours} h, ${Math.round(row.hours / total * 100)}% of the total`}>
    <div className="mb-1 flex justify-between gap-4 text-sm"><span className="min-w-0 truncate text-gray-800">{row.name}</span><span className="whitespace-nowrap tabular-nums text-gray-700"><strong>{row.hours.toLocaleString('en-IN')} h</strong>{row.people ? ` · ${row.people} ${row.people === 1 ? 'person' : 'people'}` : ''}</span></div>
    <div className="h-2" aria-hidden="true"><div className="h-2" style={{ width: `${Math.max(row.hours / most * 100, 0.5)}%`, background: BAR, borderRadius: '0 4px 4px 0' }} /></div>
  </li>)}</ul>;
}

export function WeekTrend({ rows }: { rows: { weekStart: string; hours: number }[] }) {
  const most = Math.max(...rows.map(row => row.hours), 1);
  return <ol className="flex items-end gap-2 px-6 pb-6 pt-2" aria-label="Hours per week">{rows.map((row, index) => <li key={row.weekStart} className="group flex min-w-0 flex-1 flex-col items-center" title={`Week of ${showDay(row.weekStart)}: ${row.hours} h`}>
    <div className="flex h-36 w-full flex-col items-center justify-end border-b border-gray-300"><span className={`mb-1 text-xs tabular-nums text-gray-700 ${index === rows.length - 1 || row.hours === most ? '' : 'opacity-0 group-hover:opacity-100'}`}>{Math.round(row.hours).toLocaleString('en-IN')}</span><div aria-hidden="true" className="w-full max-w-[36px] group-hover:opacity-80" style={{ height: `${row.hours / most * 120}px`, background: BAR, borderRadius: '4px 4px 0 0' }} /></div>
    <span className="mt-2 text-center text-xs text-gray-600">{showDay(row.weekStart)}</span>
  </li>)}</ol>;
}

export function DoneList({ done }: { done: { _id: string; project: string; activity: string; hours: number; description: string }[] }) {
  return <ul className={styles.done}>{done.map(item => <li key={item._id}><i style={{ borderColor: categoryOf({ name: item.project }).solid }}>{item.hours} h</i><div><strong>{item.project}</strong> <span>{item.activity}</span><p>{item.description}</p></div></li>)}</ul>;
}
export const TH = 'ui-table-th px-6 py-3 text-left text-xs font-medium text-gray-600 uppercase';
export const TD = 'ui-table-td px-6 py-3 text-sm text-gray-700';
