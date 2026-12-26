import { editWindowDays } from './timesheetRules.js';

// The timesheet rules in force: an 8 hour day, Monday to Saturday (0 is Sunday). Executives are not expected to fill one in.
// Days before trackingFrom never count as missing; null counts from the day someone joined.
const RULES = { expectedDailyHours: 8, workingDays: [1, 2, 3, 4, 5, 6], trackingFrom: null, exemptRoles: ['executive'] };

export const getSettings = () => ({ ...RULES, editWindowDays: editWindowDays() });
