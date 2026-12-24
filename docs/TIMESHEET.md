# Timesheet

Everything is behind one switch, `TIMESHEET_ENABLED=true`, and each person only ever sees and changes their own time here.

- **Entries:** project, activity, hours and what was done. Days can be changed for `TIMESHEET_EDIT_WINDOW_DAYS` days.
- **Copy last day:** repeats the entries of the last logged day (up to two weeks back). Nothing already there is changed.
- **Pinned projects:** start an entry with the project and activity filled in.
- **Plan and blockers:** what is next and what is in the way, one per day. Work done always comes from the entries.
- **Month:** hours by project, with an Excel download.
- **Leave and holidays:** planned leave, unplanned leave and flexi are time away; working from home, on duty and business trips are working days. Optional (flexi) holidays are normal working days unless the person has leave.

The working week (Monday to Saturday, 8 hours) is set in `backend/services/worklogSettings.js`.

## Claude connector

`list_timesheet_projects`, `get_my_timesheet`, `log_time` (previews first) and `set_daily_status` act only on the signed-in person's own time.

## Try it locally

`npm run dev:timesheet` in `backend` (made-up people in a temporary database), and the frontend with `NEXT_PUBLIC_API_URL=http://127.0.0.1:5000/api`.
