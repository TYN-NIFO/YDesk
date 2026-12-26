import TimesheetSettings from '../models/TimesheetSettings.js';
import { EARLIEST_DAY, addDays, editWindowDays, istToday } from './timesheetRules.js';

export const DEFAULTS = { expectedDailyHours: 8, workingDays: [1, 2, 3, 4, 5, 6], editWindowDays: null, reminderEnabled: true, reminderTime: '18:30', trackingFrom: null, exemptRoles: ['hr'], weeklyApproval: false };

// The timesheet rules in force now. Falls back to the server setting for the edit limit until an administrator sets one.
export async function getSettings() {
  const saved = await TimesheetSettings.findOne({ key: 'default' }).lean();
  const settings = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS)) if (saved?.[key] !== undefined && saved[key] !== null) settings[key] = saved[key];
  settings.editWindowDays = settings.editWindowDays ?? editWindowDays();
  return settings;
}

// The oldest day that can still be changed. No limit set (null) means any day from EARLIEST_DAY on.
export const earliestOpenDay = (settings, today = istToday()) => {
  if (settings.editWindowDays == null) return EARLIEST_DAY;
  const limit = addDays(today, -settings.editWindowDays);
  return limit < EARLIEST_DAY ? EARLIEST_DAY : limit;
};
export const windowText = (settings) => settings.editWindowDays == null ? `Entries cannot be dated before ${EARLIEST_DAY}` : `Entries can only be added or changed for the last ${settings.editWindowDays} days`;
