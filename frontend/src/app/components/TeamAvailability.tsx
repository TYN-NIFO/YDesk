'use client';

import { useState } from 'react';
import { CalendarDays, CheckCircle, ChevronLeft, ChevronRight, Home, Plane, Users, type LucideIcon } from 'lucide-react';
import { useGetTeamDsrQuery } from '@/lib/api';
import { addDays, isDay, istToday, show } from '@/lib/timesheetDays';
import { AVAILABILITY_LABEL, availabilityNote, availabilityOf, type Availability } from '@/lib/teamAvailability';
import { PageHeading } from './ui/WorkspaceUI';
import Pager, { usePaged } from './ui/Pager';

// Who on the team is available on a day: at work, working from home, away on leave or a trip, or off. View only.
// A Manager sees the people on their projects; Admin (and HR and Finance) see everybody.

type Item = { employee: { _id: string; name: string; email: string }; status: 'reported' | 'missing' | 'leave' | 'off' | 'other'; leave: { type: string; fullDay: boolean } | null };

const BADGE: Record<Availability, string> = {
  available: 'bg-green-100 text-green-800',
  wfh: 'bg-blue-100 text-blue-800',
  away: 'bg-amber-100 text-amber-800',
  off: 'bg-gray-100 text-gray-700'
};
// How far from today a person can look: planned leave is worth seeing ahead of time.
const WINDOW_DAYS = 60;

function Tile({ label, value, icon: Icon, tone }: { label: string; value: number; icon: LucideIcon; tone: string }) {
  return <div className="ui-kpi-card"><span className={`ui-kpi-icon ui-tone-${tone}`} aria-hidden="true"><Icon size={18} /></span><div className="ui-kpi-body"><p className="ui-kpi-label">{label}</p><p className="ui-kpi-value">{value}</p></div></div>;
}

export default function TeamAvailability() {
  const today = istToday();
  const [date, setDate] = useState(today);
  const [filter, setFilter] = useState<'all' | Availability>('all');
  const { data, isLoading, error } = useGetTeamDsrQuery({ date });
  const all: Item[] = data?.items || [];
  const kindOf = (item: Item) => (data?.dayOff ? 'off' : availabilityOf(item));
  const counts = { available: 0, wfh: 0, away: 0, off: 0 } as Record<Availability, number>;
  all.forEach(item => { counts[kindOf(item)] += 1; });
  const filtered = all.filter(item => filter === 'all' || kindOf(item) === filter);
  const { visible: items, pager } = usePaged(filtered, 20, `${date}|${filter}`);
  const earliest = addDays(today, -WINDOW_DAYS), latest = addDays(today, WINDOW_DAYS);
  const go = (next: string) => { if (isDay(next) && next >= earliest && next <= latest) setDate(next); };

  return (
    <div className="ui-page">
      <PageHeading title="Team availability" description="Who on your team is available, working from home or away. View only." icon={Users} />
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <button type="button" className="ui-button ui-button-secondary" aria-label="Previous day" disabled={date <= earliest} onClick={() => go(addDays(date, -1))}><ChevronLeft size={16} /></button>
        <input type="date" aria-label="Day" className="ui-control" style={{ width: '11rem' }} value={date} min={earliest} max={latest} onChange={event => go(event.target.value)} />
        <button type="button" className="ui-button ui-button-secondary" aria-label="Next day" disabled={date >= latest} onClick={() => go(addDays(date, 1))}><ChevronRight size={16} /></button>
        {date !== today && <button type="button" className="ui-button ui-button-secondary" onClick={() => setDate(today)}>Today</button>}
        <span className="text-sm font-medium text-gray-700">{show(date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}{data?.dayOff ? ` · ${data.dayOff}` : ''}</span>
        <select aria-label="Show" className="ui-control ml-auto" style={{ width: '12rem' }} value={filter} onChange={event => setFilter(event.target.value as 'all' | Availability)}>
          <option value="all">Everyone</option>
          <option value="available">Available</option>
          <option value="wfh">Working from home</option>
          <option value="away">Away</option>
          <option value="off">Day off</option>
        </select>
      </div>

      {isLoading ? <p className="text-sm text-gray-500">Loading…</p> : error || !data ? <p className="text-sm text-red-600" role="alert">Could not load the team.</p> : (<>
        <div className="ui-kpi-grid mb-6">
          <Tile label="Team" value={all.length} icon={Users} tone="slate" />
          <Tile label="Available" value={counts.available} icon={CheckCircle} tone="green" />
          <Tile label="Working from home" value={counts.wfh} icon={Home} tone="blue" />
          <Tile label="Away" value={counts.away} icon={Plane} tone="yellow" />
        </div>
        {all.length === 0 ? <p className="ui-panel p-6 text-sm text-gray-600">Nobody is on your team yet. An administrator adds people to the projects you manage.</p>
          : filtered.length === 0 ? <p className="ui-panel p-6 text-sm text-gray-600">Nobody matches this filter on this day.</p> : (
          <ul className="space-y-3">{items.map(item => {
            const kind = kindOf(item);
            const note = data.dayOff ? '' : availabilityNote(item);
            return <li key={item.employee._id} className="ui-panel flex flex-wrap items-center gap-3 p-4">
              <span className="account-avatar" aria-hidden="true">{item.employee.name.split(/\s+/).filter(Boolean).map(part => part[0]).slice(0, 2).join('').toUpperCase()}</span>
              <h2 className="text-base font-semibold text-gray-900">{item.employee.name}</h2>
              <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${BADGE[kind]}`}>{AVAILABILITY_LABEL[kind]}</span>
              {note && <span className="inline-flex items-center gap-1 text-xs text-gray-600"><CalendarDays size={14} aria-hidden="true" />{note}</span>}
            </li>;
          })}</ul>)}
        <Pager {...pager} label="people" />
      </>)}
    </div>
  );
}
