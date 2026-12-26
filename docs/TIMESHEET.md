# Timesheet: plans, blockers, team and insights

Built on top of the timesheet entries. Everything is behind the same switch, `TIMESHEET_ENABLED=true`.

| Who | Where | What |
| --- | --- | --- |
| Everyone | `/timesheet` | Plan and blockers (work done comes from the entries), copy last day, pinned projects, ask to open an old day, monthly summary with Excel |
| Supervisor (assigned people), executive and administrator (everyone) | `/team` | Who has updated today, reminders, late entry requests, blockers, workload |
| Executive, administrator | `/insights` | Hours by client, project and department, projects at risk, capacity for four weeks |
| Administrator | `/admin/timesheet` | Rules, project access, compliance, corrections, import of old hours, history |

## Rules worth knowing

- Hours count as soon as they are logged. Weekly approval is off; an administrator can turn it on in Settings. While it is on, people submit each week, a submitted or approved week is locked, and an approver can return it, which opens the whole week however old it is.
- An approved late request opens that one day for 3 days.
- Nobody can approve their own week or correct their own entries as an administrator.
- A project with nobody chosen under Project access is open to everyone.
- Planned leave, unplanned leave and flexi count as time away; working from home, on duty and business trips are working days. Optional (flexi) holidays are normal working days unless the person has leave.
- Work descriptions, plans and blockers are never written to the audit log.
- Set "Count missing days from" to the go-live day, or days before it count as missing.

## Emails

Off by default. The manual Remind button only needs the existing email setup. For automatic emails:

1. Backend: `TIMESHEET_EMAILS_ENABLED=true` and `TIMESHEET_JOB_TOKEN` (32 or more random characters).
2. GitHub: secret `TIMESHEET_JOB_TOKEN` (the same value), variables `TIMESHEET_EMAILS_ENABLED=true` and `TIMESHEET_EMAILS_API_URL=https://<backend>/api/jobs/timesheet-emails`.

Run the workflow by hand first: without "send" it only counts who would get an email.

## Importing old hours

In Timesheet admin, Import. Save the export as CSV with a header row. It needs a date, hours, and an email or name. Dates with slashes are read day first. Always check the file first; importing the same file twice adds nothing. Your own rows are left out (another administrator can import them), and so are submitted or approved weeks.

## Claude connector

`list_timesheet_projects`, `get_my_timesheet`, `log_time` (previews first) and `set_daily_status` act only on the signed-in person's own time.

## Try it locally

`npm run dev:timesheet` in `backend` (made-up people in a temporary database), and the frontend with `NEXT_PUBLIC_API_URL=http://127.0.0.1:5000/api`.
