import TimesheetSettings from '../models/TimesheetSettings.js';
import { editWindowDays } from './timesheetRules.js';

export const DEFAULTS = { expectedDailyHours: 8, workingDays: [1, 2, 3, 4, 5, 6], editWindowDays: null, reminderEnabled: true, reminderTime: '18:30', trackingFrom: null, exemptRoles: ['executive'], weeklyApproval: false };

// The timesheet rules in force now. Falls back to the server setting for the edit limit until an administrator sets one.
export async function getSettings() {
  const saved = await TimesheetSettings.findOne({ key: 'default' }).lean();
  const settings = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS)) if (saved?.[key] !== undefined && saved[key] !== null) settings[key] = saved[key];
  settings.editWindowDays = settings.editWindowDays ?? editWindowDays();
  return settings;
}
