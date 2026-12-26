'use client';

// The hours a person logged in the seven days before their leave starts, shown beside the request.
type Day = { date: string; hours: number };
type Props = { timesheet?: { from: string; to: string; days: Day[]; total: number } | null };

const dayLabel = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' });
const hoursText = (hours: number) => (Number.isInteger(hours) ? String(hours) : hours.toFixed(1));

export default function LeaveHours({ timesheet }: Props) {
  if (!timesheet) return null;
  return (
    <div className="mt-2" aria-label="Hours logged in the week before this leave">
      <p className="text-xs font-medium text-gray-500">Hours logged in the 7 days before ({hoursText(timesheet.total)} h)</p>
      <ul className="mt-1 flex flex-wrap gap-1.5">
        {timesheet.days.map(day => (
          <li key={day.date} className={`min-w-[3rem] rounded-md border px-2 py-1 text-center text-xs ${day.hours > 0 ? 'border-gray-200 bg-gray-50 text-gray-900' : 'border-dashed border-gray-200 text-gray-400'}`}>
            <span className="block text-[11px] text-gray-500">{dayLabel(day.date)} {day.date.slice(8)}</span>
            <span className="font-semibold">{day.hours > 0 ? `${hoursText(day.hours)} h` : '—'}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
