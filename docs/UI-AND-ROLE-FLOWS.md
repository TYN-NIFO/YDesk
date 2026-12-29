# Workspace UI and role flows

YDesk retains navy #0f2347, yellow #ffcc00, white surfaces and pale grey backgrounds. Shared controls, headings, dialogs and responsive calendar use the same design tokens. Mobile calendar days show request counts; selecting a day moves to the complete list. Desktop previews show two names, with the complete count and list always available. Search/status/owner filters never cap results.

## One account, several roles

Every person has one account with a list of roles (`roles`). **Employee is always one of them**: everybody logs their own time, leave, expenses and feedback. Extra roles add duties on top, and nobody needs a second login.

| Role | Extra workspace | What it adds |
| --- | --- | --- |
| Employee | My workspace (`/employee`) | Own expenses, time off, feedback, timesheet |
| Manager | Manager (`/manager`) | Step 1 of leave for their team, with the hours of the 7 days before each request beside it; team daily reports, team timesheets, team claims (view only), projects they manage |
| HR | HR | Final approval of leave. HR screens (people, timesheet extract) are a follow-up task; HR is not yet a timesheet viewer |
| Finance manager | Finance (`/finance`) | Claim review and payment, timesheet view and export, all projects |
| Administrator | Admin (`/admin`) | People and roles, projects, analytics; final approval of leave |

A person with extra roles sees a workspace switcher under the header ("My workspace" and one button per extra role); a person with only the Employee role sees no switcher. The menu changes with the workspace. Opening a page of another workspace (a link or bookmark) switches the menu to it.

Rules that follow from one account holding several roles:

- Nobody approves or pays their own request: leave (Manager or final), claims (finance approve and mark as paid) and so on are refused for the owner, and someone else must decide.
- A Manager's own leave goes to their own Manager (their assigned manager or the manager of a project they are on), then to the final approver. Being a member of a project you manage yourself does not count as having a Manager.
- An admin's own leave goes to HR or another admin.
- A Manager's "team" is the same for leave, timesheets, daily reports and claims: the members of projects they manage, plus people whose assigned manager they are, never themselves.
- The server loads the roles from the database on every request. Removing a role takes effect at once and the next refresh of the session; an account with no current role (such as the removed `executive`) is refused at sign-in until an administrator gives it one. An admin cannot remove their own admin role.
- Because everyone is an employee, lists of "all employees" (the timesheet summary, the project team picker, the admin team view) now include every active account.

Roles are edited on the People page (a checkbox for each role). Existing accounts were converted on start-up: `employee` stays employee, `supervisor` and `manager` become employee + manager, `hr`, `finance_manager` and `admin` become employee + that role. The old single `role` field is kept in the database but is no longer read.

### Merging old role accounts

If a person has a separate role account (for example a manager login next to their employee login), merge them with the CLI. It moves leave, claims, feedback, timesheets, project assignments, manager assignments and audit entries onto the employee account, adds the roles to it, switches the role account off (`isActive: false`, `mergedInto` set) and signs it out. It does a dry run unless `--apply` is given.

```
# pairs.csv: one line per person, employeeEmail,roleEmail
node backend/scripts/merge-accounts.js pairs.csv            # dry run: shows what would move
node backend/scripts/merge-accounts.js pairs.csv --apply    # does it
```

Run it per account first, check the result, then continue with the rest.

### Session

The access token is kept in memory only; nothing is written to `localStorage`. The httpOnly refresh cookie restores the session after a reload, and the app shows nothing until that check has finished, so a signed-in person never sees the login page flash up.

The server enforces access independently of navigation. `/leave-approvals` is the approvers' queue and analytics (admin); `/admin/holidays` is the holiday list (HR and admin); `/leave-dashboard` is each person's own time off. Feedback handler/summary capabilities remain explicit account grants, independent of role.

Google SSO binds to an existing active account; it preserves the existing roles and capabilities. Additional Google login addresses require explicit alias mapping. Never create a second user just to attach another login email. `frontend/src/lib/roles.ts` is the shared navigation/capability mapping; backend middleware remains authoritative.

## HR screens

HR has its own workspace (the HR button next to My workspace). Everything below is also open to Admin, apart from the limits listed.

- **People** (`/admin/users`): HR onboards a person (name, work email, department, roles, first password), edits their roles, department and team, and deactivates or activates them. A deactivated person cannot sign in and their sessions end; their entries, leave and claims stay. The list can be searched and filtered by status and role.
- **Limits for HR:** only an Admin gives or removes the Admin role or changes an administrator's account (HR does not see the Admin tick box or those rows' actions). Nobody changes their own roles, and nobody deactivates their own account. Resetting a password and deleting a person permanently stay with Admin.
- **Clients and projects** (`/admin/projects`): HR creates and changes clients, projects and activities, assigns each project's Manager and team, and sees retired items. **Projects** (`/projects`) shows the progress of every project.
- **Timesheets** (`/timesheet/overview`) and **Team reports** (`/team/reports`): HR sees every team member (a Manager sees only their team, even when also HR) and can export to Excel. Nobody but the team member changes an entry.
- **Audit:** every onboarding, change, activation and deactivation records who did it and when. A role change keeps the roles before and after.
- **Not HR's:** timesheet settings and corrections (`/admin/timesheet`), policies stay with Admin.
- **Menu:** Leave approvals, People, Holidays, Clients & projects, Projects, Timesheets and Team reports. Insights is Admin only: HR has no menu link, is refused if it types the address, and the server refuses HR too. There is no separate Team screen for anyone: a Manager follows their team on Team reports and Team timesheets.
- **Holidays:** HR (and Admin) add, change or remove holidays on the Holidays screen. There is one holiday list: the time off and team calendars and the timesheet week all read it, so a change shows everywhere, and open screens refresh when the person returns to the tab.
- **Local test account:** `hr@example.test`, added to `.dev-local/seed-local.mjs`.

## Error codes

Every refusal a person sees under `/api` that matches a known case carries an error code and a plain message, for example `TS-001: A day cannot have more than 24 hours.` The response keeps its old fields and adds `errorCode`, the managed `error` wording, `help` (if HR wrote some) and `reason` (the specific detail, such as "this day already has 24"). Server faults (5xx) and cases with no code are left as they were.

- **Starting list:** AUTH-001, 002, 004 (AUTH-003 is retired), TS-001 to TS-007, LV-001, LV-002, CLM-001, USR-001, and the four queue codes Q-001 to Q-004 (the bot queue is not built yet). TS-006 (same entry twice), TS-007 (day closed for changes) and CLM-001 (own claim) were added during the build and are to be confirmed in the BRD.
- **No screen:** there is no Error codes screen for any role. The wording is managed in the `ErrorCode` collection through the `/api/error-codes` endpoints (Admin only), which no screen uses now.
- **Where the wording lives:** the `ErrorCode` collection, seeded on start-up from `backend/services/errorCodes.js` without overwriting anything HR changed. Which refusal is which code is the rules table in the same file; a call site can also name its code (`errorCode`, as TS-005 and LV-002 do).
- **Privacy:** events hold the code, person, time and route only. Work descriptions never appear in a message, an event or the audit trail. The assistant tools (MCP) read the raw wording and are not touched.
- **Not built yet:** retry, close and note on queue items (BRD FR-102) wait for the bot queue.

## Attendance dates

The organisation calendar uses Asia/Kolkata. Personal and calendar lists include overlapping requests across month/year boundaries. Queries use an exclusive upper boundary at the following day's/month's midnight. Calendar responses preserve timestamp offsets via full ISO timestamps. Only the owner, an admin and the employee's manager receive a request's reason; the team calendar exposes availability. Paginated personal requests and pending approvals provide Previous/Next controls.

## Verification

Run `npm run type-check`, `npm run lint`, and `npm run build` in frontend; `npm test` and `npm run build` in backend. Backend regression coverage includes all five role permissions, SSO account binding, month-spanning attendance, invalid dates and reason visibility. Browser verification uses isolated fixtures, including a 24-request day, and never writes attendance records or sends email.

Verified on 10 November 2026: 72 fixture-based page/viewport/access checks across guest and all roles at the time; busy-day filtering and complete visibility; approvals; production login at 1280×720, 375×667 and 320×640 without document overflow; SVG favicon served. Screenshots and JSON reports are in `.local/verification/ui-revamp/` (ignored local artifacts). Frontend lint, type checking and production build passed. Backend syntax validation, the 96-test suite, and the additional integrated date/privacy regression passed. No production deployment was performed as part of this change.

## Leave and WFH approval (two steps)

1. The employee submits a request. It goes to the Manager of their team.
2. The Manager approves or rejects. A rejection ends the request. An approval keeps it open and marks it **Approved by Manager** (name and date); the employee can no longer edit or delete it.
3. The final approver (an admin or HR) approves or rejects. Only this approval makes the leave approved. HR and admins see every open request from the day it is sent: until the Manager decides it is marked "Waiting for the Manager" and cannot be decided; afterwards it is marked "Approved by Manager" and can.
4. A person with no Manager skips step 1 and goes straight to the final approver. Nobody decides their own request, and a request already decided cannot be decided again.
