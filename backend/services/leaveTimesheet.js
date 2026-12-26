import TimesheetEntry from '../models/TimesheetEntry.js';

const DAY = 24 * 60 * 60 * 1000;
const IST = 5.5 * 60 * 60 * 1000;
// A date as the India calendar day (YYYY-MM-DD), the same way timesheet entries are dated.
const indiaDay = (date) => new Date(date.getTime() + IST).toISOString().slice(0, 10);
const shift = (day, days) => new Date(new Date(`${day}T00:00:00Z`).getTime() + days * DAY).toISOString().slice(0, 10);

// The hours each person logged in the days just before their leave starts, so a Manager can read the request
// beside the person's recent work. Only runs when the timesheet is switched on.
export const hoursBeforeLeave = async (leaves, days = 7) => {
  if (process.env.TIMESHEET_ENABLED !== 'true' || !leaves.length) return new Map();
  const windows = leaves.map(leave => {
    const start = indiaDay(new Date(leave.startDate));
    return { leave, from: shift(start, -days), to: shift(start, -1) };
  });
  const employeeIds = [...new Set(windows.map(({ leave }) => String(leave.employeeId?._id || leave.employeeId)))];
  const from = windows.map(w => w.from).sort()[0];
  const to = windows.map(w => w.to).sort().at(-1);
  const rows = await TimesheetEntry.aggregate([
    { $match: { employeeId: { $in: employeeIds.map(id => new TimesheetEntry.base.Types.ObjectId(id)) }, date: { $gte: from, $lte: to } } },
    { $group: { _id: { employeeId: '$employeeId', date: '$date' }, hours: { $sum: '$hours' } } }
  ]);
  const byDay = new Map(rows.map(row => [`${row._id.employeeId}|${row._id.date}`, row.hours]));
  const result = new Map();
  for (const { leave, from: start, to: end } of windows) {
    const id = String(leave.employeeId?._id || leave.employeeId);
    const list = [];
    for (let day = start; day <= end; day = shift(day, 1)) list.push({ date: day, hours: byDay.get(`${id}|${day}`) || 0 });
    result.set(String(leave._id), { from: start, to: end, days: list, total: list.reduce((sum, item) => sum + item.hours, 0) });
  }
  return result;
};
