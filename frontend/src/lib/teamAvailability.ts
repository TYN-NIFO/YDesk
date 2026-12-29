// Who is available on a day, worked out from the team day report. Only availability is shown: no hours, no entries.
export type AvailabilityItem = {
  status: 'reported' | 'missing' | 'leave' | 'off' | 'other';
  leave: { type: string; fullDay: boolean } | null;
};
export type Availability = 'available' | 'wfh' | 'away' | 'off';

// Approved leave decides first (working from home, a trip, time off); then a day off; otherwise the person is available.
export const availabilityOf = (item: AvailabilityItem): Availability => {
  if (item.leave) {
    if (item.leave.type === 'WFH') return 'wfh';
    // Permission is a few hours: the person is still around for the day.
    if (item.leave.type === 'Permission' || !item.leave.fullDay) return 'available';
    return 'away';
  }
  return item.status === 'off' ? 'off' : item.status === 'leave' ? 'away' : 'available';
};

export const AVAILABILITY_LABEL: Record<Availability, string> = {
  available: 'Available',
  wfh: 'Working from home',
  away: 'Away',
  off: 'Day off'
};

// A short reason beside the badge, for example "Planned Leave", "Business Trip" or "Permission (part of the day)".
export const availabilityNote = (item: AvailabilityItem): string => {
  if (!item.leave) return '';
  if (item.leave.type === 'WFH') return item.leave.fullDay ? '' : 'part of the day';
  return item.leave.fullDay && item.leave.type !== 'Permission' ? item.leave.type : `${item.leave.type} (part of the day)`;
};
