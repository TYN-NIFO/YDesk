# YDesk system test results — 29 Dec 2026

**Test cases:** `TYN_YDesk_System_Test_Cases_V1.0.xlsx` (53 cases) · **Build:** master `a9754d9` · **Where:** local copy (in-memory database, made-up data; no S3, email or Google sign-in) · **How:** 9 automated testers driving real Chrome with Playwright, desktop and phone sizes · **Evidence:** `.local/browser-qa/sit/evidence/<test case id>/` (720 files: screenshots, downloaded files, API responses)

## Summary

| Result | Cases |
|---|---|
| ✅ Pass | 31 |
| ⚠️ Partial | 20 |
| ❌ Fail | 0 |
| ➖ Not in build (PR #32) | 1 |
| ⛔ Blocked (environment) | 1 |
| **Total** | **53** |

**32 bugs** (one reported twice was merged): 5 High, 10 Medium, 17 Low.

- *Partial* = most steps pass, at least one step fails; each partial case links its bug.
- *Blocked (environment)* = needs something this local copy doesn't have (S3 receipts/attachments, email, Jibble build).
- *Not in build (PR #32)* = error codes, HR managing people and holidays, HR timesheet export: only in the unmerged PR #32.

## High-severity bugs (fix first)

- **YD-BUG-001** A deactivated person cannot be activated again (no Activate action or API)
- **YD-BUG-002** Excel upload and quick-entry sheet let an employee log time on a project limited to other people
- **YD-BUG-003** Excel upload / quick-entry sheet do not check submitted or approved weeks or the admin edit window (confirmed for the edit window)
- **YD-BUG-004** Leave Review dialog keeps the previous decision and rejection reason, so the next request can be rejected by mistake
- **YD-BUG-005** Editing a claim in two tabs: the second save silently overwrites the first (no "Claim changed while editing" conflict)

## Results by test case

| # | Test case | Title | Result | Bugs | What happened | Evidence |
|---|---|---|---|---|---|---|
| 1 | YDESK-FN-01-001 | Workspace switcher and menu for each role | ⚠️ Partial | YD-BUG-006, YD-BUG-016 | Employee-only account has no switcher. Each multi-role account (Emp+Mgr, Emp+HR, Emp+Fin, Emp+Admin, Mgr+HR+Fin) shows exactly My workspace plus one button per extra role. Landing is right: Admin goes to /admin, Finance to /finance, everyone else to My workspace. Manager, Finance and Admin menus match the role table. Typing /manager while in My workspace switches the menu to Manager, and moving by menu links within a workspace keeps it: Finance→Projects stays Finance, Manager→Projects stays Manager, and a claim detail opened from the Manager overview stays Manager. Two problems: (1) for a person who holds both Manager and HR, the HR button always opens the Manager menu; (2) the chosen workspace is lost when a shared page is reloaded or its address is typed. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-01-001/) |
| 2 | YDESK-FN-01-002 | Server-side access control by role (screens and API) | ⚠️ Partial | YD-BUG-007 | A: every restricted URL sends the Employee to /unauthorized ('Access Denied'). Every matching API call is refused with a clean 403 'Insufficient permissions'. Another employee's claim gets 403 'Access denied to this claim', their feedback 404, and edit/delete of their timesheet entry 404 (the entry was left unchanged). Employee list calls return none of another person's records. Manager is refused export (403) and the people list (403). Finance and Admin export (200 xlsx). Finance is refused people edit and leave approve (403). HR is refused /admin/timesheet, timesheet export and the people list. B: removing the Manager role takes effect at once: the old token gets 403 on /leaves/pending, and on refresh the switcher disappears and /manager shows Access Denied. Re-adding Manager through the People screen fails with 'Manager level must be 1 or 2' even though the dropdown shows Level 1. It saves only after picking Level 2 and then Level 1, and then access comes back (200, Manager button back). An Admin removing their own Admin role is refused in the UI and API (400 'You cannot remove your own administrator role'). | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-01-002/) |
| 3 | YDESK-FN-02-001 | Daily timesheet entry: add, week view and totals | ✅ Pass |  | As new employee SIT-B Emp1 I added 4 h (P1/A1/T-001), 2.5 h (P3/A2/T-002) and 1.25 h (P5/A2) today, plus 3 h on Monday, all through the screen. Each entry shows its project, activity, task, hours and description. The day header says '7.75 h logged' and the week total is 10.75 h. The previous week, next week (future days read-only, 'This day is still to come') and Today all work. After a reload and in a second browser the data is the same. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-02-001/) |
| 4 | YDESK-FN-02-002 | Entry field validation and hour boundaries | ✅ Pass | YD-BUG-019 | API: 0, -1 and 0.004 are refused with 'Hours must be greater than 0'; 'abc' and '' with 'Hours must be a number'; a missing value with 'Hours are required'. 24.01 and 25 are refused with 'Hours cannot be more than 24'. 0.01 and 24 are accepted, and 1.255 is stored as 1.25. Tomorrow is refused ('Future dates are not allowed'); 2026-02-30, 2026-13-01 and blank are refused ('Date must be a valid day'). Blank and spaces-only descriptions are refused; 1000 characters is accepted and 1001 refused. A 40-character task is accepted and 41 refused. Leading and trailing spaces are trimmed. Invalid edits (25 h, blank description, tomorrow, 0 h) are refused and the entry stays at version 1; a valid edit (6 h, new description) saves as version 2. The screen refuses the same values, and the inputs stop at 40 and 1000 characters. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-02-002/) |
| 5 | YDESK-FN-02-003 | Daily total limit of 24 hours across entries | ⚠️ Partial | YD-BUG-008 | A passes in the UI: 8 h + 16 h gives a 24 h day. Adding 0.25 h is refused (screen: '(24 already logged)'; API: 'A day cannot have more than 24 hours (this day already has 24)'). Raising 16 to 16.5 is refused. Lowering 8 to 7 and then adding 1 h works (24 h). B: in two browser tabs the second save was refused and the day stayed at 23 h. But when two 3-hour saves reach the server at the same moment on a 20-hour day (5 of 5 rounds via the API), BOTH are refused with 409 'A day cannot have more than 24 hours. Reload and try again.' The day stays at 20 h, so neither save succeeds, although only one would have gone over the limit. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-02-003/) |
| 6 | YDESK-FN-02-004 | Project and activity rules in the timesheet | ⚠️ Partial | YD-BUG-017 | Setup via admin: P2 and A3 inactive; A1 belongs to P1; A2 is general; P4 limited to Emp4 (E1) and Emp8; P5 open to everyone. Drop-downs offer only active items (no P2; for P1 only A1 and A2). P1+A1 and P1+A2 are saved. P3+A1 is refused ('That activity does not belong to the chosen project'), P2+A2 ('That project is no longer active') and P1+A3 ('That activity is no longer active'). After P6 is retired, its entry can still be edited (hours and description) and shows as '(inactive)'. New entries on P6 and moving another entry onto P6 are refused. However, moving the P6 entry to another day is ACCEPTED. Access: E1 sees and can use P4; E2 does not see P4 and is refused 'That project is not assigned to you'; both can use P5. After admin adds E2 to P4, E2 can log time on it at once and sees it in the drop-down. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-02-004/) |
| 7 | YDESK-FN-02-005 | Duplicate entries and changes made elsewhere | ✅ Pass |  | Saving the same day, project, activity and task (T-100) again opens a 'You already logged this work' dialog. It shows the existing 3 h entry next to the new one and offers Go back, Replace it or Combine; the API answers 409 ENTRY_EXISTS 'You already have an entry for this day, project, activity and task' with the current entry. Task T-101, a blank task and a different activity are each accepted; the original entry is unchanged. With two tabs, tab 2's save after tab 1 is refused: 'This entry was changed elsewhere. It now says 5 h: ...'. Tab 2 keeps the typed 6 h and description, and the stored entry stays at 5 h. Editing an entry that was deleted in the other tab says 'This entry was deleted elsewhere. Save again to add it back.' Deleting twice says 'This entry was already deleted elsewhere'. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-02-005/) |
| 8 | YDESK-FN-02-006 | Edit, delete and the edit window | ⚠️ Partial | YD-BUG-018 | With no edit window set (editableFrom=2020-01-01), I edited the hours and description of entries from today, 5 days ago and 40 days ago in the UI, changed the project and activity of one, and deleted the 40-day-old one; all succeeded. Dates before 2020-01-01 are refused. Admin > Timesheet admin > History lists who did it (SIT-B Emp7), the action, the date, the project and the hours. The work description never appears in the screen or the API. But the history does not show WHICH field changed and never shows the activity: a project and activity change shows only '24 Dec · SIT-B P3 · 3 h', with no before value and no activity. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-02-006/) |
| 9 | YDESK-FN-03-001 | Excel template download and contents | ✅ Pass |  | Download template in the Upload from Excel dialog saved YDesk-timesheet-template.xlsx. It has three sheets: Timesheet, Lists and How to fill. Timesheet has the headings Date, Project, Activity, Task Ref, Hours, Description, a frozen header row (ySplit 1) and a filter. Lists shows the active projects and activities; the retired 'SIT-C Retired Proj' and 'SIT-C Retired Act' are left out. How to fill has 9 lines of steps. Rows 2-501 have Excel checks: a date after 2020-01-01, a pick-list for Project and Activity, Hours a decimal from 0.01 to 24, Description at most 1000 characters, each with its own error text. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-03-001/) |
| 10 | YDESK-FN-03-002 | Excel upload with valid files | ✅ Pass |  | A: all 5 rows saved (Check file, then Save to timesheet) with the right date, project, activity and task ref. Hours were 1.5 for 1.5, '1h 30m', '1:30' and '90m', and 8 for the last row. The date formats ISO, 17-12-2026 and a real Excel date cell all worked. Source is 'web', and the day totals were 15 Dec 8 h, 16 Dec 3 h and 17 Dec 3 h. B: reordered columns with an extra 'Notes' column and blank rows, headings in row 3 in mixed case with spaces, and the Task / Task Reference / Task ID aliases all saved correctly; blank rows were skipped and rows keep their Excel row numbers. C: the 500-row file was checked in about 0.2 s and saved in about 3.7 s (500 created). Uploading the same file again showed every row as 'Same as saved' with the button 'Nothing new to save'; no duplicates (500 rows in the database). | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-03-002/) |
| 11 | YDESK-FN-03-003 | Excel upload with wrong files and wrong rows | ⚠️ Partial | YD-BUG-002, YD-BUG-003 | A: every wrong file was refused with a plain message and nothing was saved: .csv got 'This is not an Excel (.xlsx) file'; the truncated .xlsx got 'Could not read this file'; the workbook with no sheets got 'The file has no sheets.'; headings only got 'No rows found'; an empty sheet or wrong headings got 'Could not find the column headings (Date, Project, Activity, Hours, Description)'; the 2.5 MB file got 'The file is too large (max 2 MB)'. B: the 10-row file listed Row 4 (hours>24), 6 (future), 7 (unknown project), 8 (retired activity), 9 (no description) and 10 (duplicate of row 2) with 'Nothing was saved', and 0 rows were saved. Fixing rows step by step shortened the list; the clean file then saved all 10 rows together. Two rows on one day totalling 26 h were refused. 501 rows were refused ('The file has 501 rows; upload at most 500 at a time'). The retired project was refused. BUT a project limited to other people was accepted and saved through both Excel upload and the quick-entry sheet, while the single-entry form refuses it ('That project is not assigned to you'). C was not run: weekly approval is OFF and no edit window is set, and those global settings belong to another tester. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-03-003/) |
| 12 | YDESK-FN-03-004 | Quick-entry sheet screen | ✅ Pass |  | On the Quick entry sheet I filled 5 rows (screen rows 1, 2, 4, 5, 6), left row 3 blank and put 30 h on screen row 5. Submit showed 'Row 5: Hours cannot be more than 24' on row 5 and 'Nothing was saved'. The server counted it as row 4 of the rows sent, but the screen maps it back to the row shown. Nothing was saved (0 entries). After I set row 5 to 3 h and submitted again, all 5 rows were saved as entries with the right days and totals (21 Dec 3.5 h, 22 Dec 4 h, 23 Dec 3 h). The blank row was ignored. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-03-004/) |
| 13 | YDESK-FN-04-001 | Daily plan, blockers and status | ✅ Pass |  | The employee (sitc.emp4) saved a plan and blocker A (on Nifo Platform) for 28 Dec, and a plan and blocker B for 29 Dec, in the Plan and blockers card. Both were stored against their day, and today's card shows yesterday's plan. Manager > Team > Blockers listed both, oldest first. 'Mark as resolved' on A removed it from the open list and B stayed (open list went from 4 to 3). The employee's 28 Dec card then shows 'Marked as resolved'. Daily updates shows the person's hours, plan and open blocker; Workload loads. Everyone on the manager's Team day view reports to that manager (0 outsiders out of 12). | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-04-001/) |
| 14 | YDESK-FN-04-002 | Pinned projects and copy last day | ⚠️ Partial | YD-BUG-009 | Pinning C-P-Portal/Development and Nifo Platform/Design from the entry rows worked. The pins were still there after a reload, shown as quick-fill chips next to 'Copy last day', and a chip opens Add entry already filled in. 'Copy last day' on the empty 22 Dec copied both 21 Dec entries (same project, activity and hours, 6 h). Doing it again created nothing ('the same work is already logged'). On 24 Dec, which had 20 h, copy last day saved ONE 3 h entry (day now 23 h) and skipped the other with a message, so a partial copy was left behind. The toast was a green success: '1 entry copied ... Skipped: A day cannot have more than 24 hours'. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-04-002/) |
| 15 | YDESK-FN-04-003 | Late entry request | ✅ Pass |  | With the edit window set to 7 days, sitd.emp1 could not add on 9 Dec: there was no Add button, and the API returned 'Entries can only be added or changed for the last 7 days'. The request sent from 'Ask to open this day' appeared on sitd.mgr1's Team > Requests. After 'Open the day', 9 Dec accepted an entry, 8 Dec stayed closed, and openUntil was 72 h after the decision. Once openUntil was moved into the past in the test database, the day closed again. A refused request (8 Dec) left the day closed with 'Your last request was refused'. Neither the manager nor the admin could approve their own request (409, not listed). | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-04-003/) |
| 16 | YDESK-FN-04-004 | Weekly submission and approval (setting ON) | ✅ Pass |  | With weekly approval ON, sitd.emp1 submitted the week of 21 Dec in the UI. Add, edit and delete were then refused with 'This week is waiting for approval. Take it back to change it.' After 'Take back', editing worked again. The manager returned the week with a comment, and an old day (21 Dec, outside the 7-day window) could then be edited. After 'Submit again' and approval, edits were refused with 'This week is approved and can no longer be changed. Ask your approver to return it.' The approved week could be returned again. The manager's own submitted week was not listed for them, and self-approval through the API returned 409; the admin approved it instead. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-04-004/) |
| 17 | YDESK-FN-05-001 | Employee monthly summary and Excel | ✅ Pass |  | Setup for sitc.emp6: 46 December entries over 3 projects, an approved Planned Leave on 10 Dec and an approved WFH on 11 Dec. The month card showed 183.5 h over 23 days (TYN-HR 66, Nifo Platform 59.5, C-P-Portal 58), which equals the sum of the entries; the week bars match the per-day totals. In the week view 10 Dec shows 'On leave', and 11 Dec (WFH) is a normal working day with 9.5 h. Download Excel gave timesheet-2026-12.xlsx: 46 rows (Date, Project, Activity, Task, Hours, Work done) plus a Total row of 183.5, with per-project and per-day sums equal to the screen. I edited 1 Dec Nifo from 5 h to 6 h; after a refresh the card showed 184.5 h (Nifo 60.5) and a new export matched (Total 184.5). | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-05-001/) |
| 18 | YDESK-FN-05-002 | Timesheet overview and Jibble-layout export | ✅ Pass |  | Scope: the seed manager sees only their 12 team members on Timesheets and Team reports, never themselves, and no SIT-E people. M2 (site.mgr) sees only SIT-E Emp One/Two. A Manager+HR account (site.mgrhr) sees only its team (SIT-E Emp Two), not itself, on both screens. Finance and Admin see all 47 active accounts and can open an employee's sheet. The Employee is sent to /unauthorized (API 403). Export: the UI file YDesk-timesheet_2026-12-01_to_2026-12-29.xlsx has columns Date, Full Name, Duration ('3h 30m'/'5h 00m'), Project, Activity, Client, Notes, Hours (0.00). Rows and hours match the screen (595 rows / 2780.75 h; Asha 46 entries / 230 h on both). API exports of 1, 31 and 366 days match the summary totals. 367 days and inverted ranges are refused (400, and in the UI an inline message and a disabled Export button). Manager, HR and Employee exports return 403, and Managers get no Export button. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-05-002/) |
| 19 | YDESK-FN-05-003 | Team reports (daily reports) for managers and HR | ✅ Pass |  | Team reports for today and yesterday (29/28 Dec) show each person's hours, and these match the timesheet summary for every person (both days, plus the 7 daily reports of 21–27 Dec added up against the weekly summary: 0 mismatches). Meera (approved leave today) is shown as 'On leave'. People with no entries (Preview employee, SIT-C, and my own SIT-E people) show as 'Not reported'. Tiles: Team 12 / Reported 4 / Not reported 7 / On leave 1. 'Only people who have not reported' shows exactly 7. People who joined today show as 'Day off' for yesterday. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-05-003/) |
| 20 | YDESK-FN-05-004 | Team screen: who has updated, reminders, workload | ✅ Pass | YD-BUG-020 | Manager /team shows the team only (12), and Admin shows everyone. The state counts agree with Team reports for the day (Not updated 7, Partly 2, Updated 2, On leave 1 = 12; Team reports: 4 reported, 7 missing, 1 on leave). Email is not set up, so the 'Remind 7 not updated' button is disabled with the message 'Reminders need email to be set up on the server.' and there are no per-person Remind links. POST /worklog/team/remind returns 503 'Email is not set up on this server, so reminders cannot be sent'. The late request (Kiran, 14 Dec) shows under Requests with Refuse/Open the day, Blockers lists 2 open blockers, and in Workload each person's total equals the sum of their days (checked for every person, manager and admin). | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-05-004/) |
| 21 | YDESK-FN-05-005 | Insights and project progress | ✅ Pass |  | Admin Insights: hours by project and by client equal a raw export of the same 30 days added up by the same grouping (total 1952; C-P-Portal 681, Nifo 646, TYN-HR 625; TYN-Internal 1271, Acme 681). The departments add up to the total. The Projects at risk and Capacity tabs load (4 weeks, 45 people). A new entry appeared after refresh (see FN-05-006: sitE Proj 1 and SIT-E Dept 3.5 h, then 4 h, then gone). Manager and Finance are refused on /insights. Project progress: the Manager sees only C-P-Portal and Nifo (the projects they manage), and site.mgr sees only sitE Proj 1. Finance and Admin see all projects. The progress figures equal the logged hours (Nifo 646 h in the period = the Insights/export figure; detail page totals match). | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-05-005/) |
| 22 | YDESK-FN-05-006 | One entry, same figure everywhere | ✅ Pass |  | SIT-E Emp One added 3.5 h on sitE Proj 1 / Development / task T-900 for today through the UI. 3.5 showed in: the employee's week and day, the December summary card, and the monthly Excel (3.5 + Total row 3.5). It also showed in the manager's Team reports (3.5 h, #T-900), Team daily updates (3.5 h logged), and Workload (3.5, plus sitE Proj 1 3.5 h). Finance saw it on Timesheets (row 3.5 h / 1 entry), the employee sheet (3.5 h) and the export ('3h 30m', Hours 3.5). Admin saw it on Insights (sitE Proj 1 3.5 h, SIT-E Dept 3.5 h) and in Project progress (list and detail 3.5 h). After editing to 4 h, every one of these showed 4 (export '4h 00m'). After deleting, it was gone everywhere (0 / No hours / not listed / not in exports), and the API confirms no entry is left. No screen showed an old value after reload. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-05-006/) |
| 23 | YDESK-FN-06-001 | Leave and WFH request: types and field rules | ✅ Pass | YD-BUG-024 | All 7 types raised on screen as sitf.emp1 (1-day and 3-day), each shows 'Submitted' with correct type/dates and sits at step 'manager' for sitf.mgr (HR does not see them yet). Half day over 2 days refused ('A half-day request must be for a single day'); Permission 0.5/8/24 accepted, 0.4 and 25 refused; reason 500 ok / 501 refused; end<start, invalid type, blank dates, 2027-02-30 refused with clear messages (screen blocks these natively too). Overlaps: WFH on existing Planned Leave day refused (409); two Permissions on one day and half day + Permission accepted; full day on a half-day day refused. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-06-001/) |
| 24 | YDESK-FN-06-002 | Change or withdraw a leave request | ✅ Pass |  | R1 (submitted) was edited on screen (type Flexi→Planned Leave, dates, reason) and then deleted. R2 (Approved by Manager) and R3 (Approved) show no Edit/Delete buttons, and the API refuses PUT/DELETE with 403. An invalid edit of R1 (half day over 3 days) was refused with 400 and the request kept its old values. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-06-002/) |
| 25 | YDESK-FN-06-003 | Two-step leave approval, end to end | ⚠️ Partial | YD-BUG-004, YD-BUG-021, YD-BUG-022 | Two-step approval works: after M1 approves with a note, E1 sees 'Approved by Manager' with M1's name and date, has no Edit button and gets 403 from the API. After HR's final approval the request is Approved, shows on the team calendar, and the timesheet week marks the days as Leave (expected 0). Rejections at step 1 and step 2 end the request, and the employee sees the reason. Re-deciding is refused (403). But: (1) HR's Leave approvals screen does not list the request at all before M1 acts (no 'Waiting for the Manager'). (2) The Review dialog keeps the previous decision and rejection reason, so my scripted manager approval of a second request was saved as a REJECTION with the first request's reason. (3) Once a request is decided, approvers cannot see its rejection reason anywhere. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-06-003/) |
| 26 | YDESK-FN-06-004 | Special approval routes and self-approval | ✅ Pass |  | sitf.mgr, sitf.hr and sitf.adm cannot approve or reject their own request (API 403), and their own requests are not listed on their Leave approvals screen. Routing: a Manager with an assigned manager (sitf.mgr, who also manages a project they are a member of) goes to sitf.sup at step 1, then HR. A person with no manager (sitf.emp2) and a Manager whose only project is their own (sitf.sup) go straight to the final step. Admin's leave goes to HR/another admin, and HR's leave to admin/another HR. Other approvers decided all of them successfully. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-06-004/) |
| 27 | YDESK-FN-06-005 | Leave calendars, dashboards and privacy | ⚠️ Partial | YD-BUG-010 | A request from 30 Dec 2026 to 2 Jan 2027 appears in both December and January. On desktop the 20 Jan cell shows 2 names plus '25 requests · View all', and selecting it lists all 25. At 375 px the cell shows only the count, a tap opens the full list, and nothing overflows sideways. Previous/Next on My requests (23 items) and Pending approvals (24 items) cover every item with no skips. Admin analytics shows the heatmap and today's leave. On reason privacy, the owner, the manager and Admin see the reason and another employee and a non-team manager do not, but HR also sees it. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-06-005/) |
| 28 | YDESK-FN-06-006 | Holidays, leave analytics and bulk upload | ⚠️ Partial | YD-BUG-011, YD-BUG-012, YD-BUG-023 | Admin added, moved and deleted 'SIT-F Holiday' on screen. After a reload, the employee's timesheet week and leave calendar showed each change (Holiday on Thu 31, then on Fri 1, then gone; expected hours 48→40→48). Returning to the open tab did NOT refresh either screen. Employee, Manager and HR are refused holiday POST (403). Analytics is Admin-only (HR, employee and manager get 403, and HR's screen has no analytics section), and the January figures match a recount (WFH 24, Planned 5). Uploading the 8-row bulk file (5 valid, 3 invalid) on screen created nothing: the screen rejected the whole file over the missing-email row. With that row removed, the 5 valid rows were created, but the dialog listed only the 2 errors and never said 5 succeeded. The server API alone does return '5 successful, 3 failed' with per-row errors. HR and employee bulk upload are refused (403). | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-06-006/) |
| 29 | YDESK-FN-06-007 | Leave status and the timesheet together | ✅ Pass |  | For 29 Dec 2026 (with an optional/flexi holiday 'SIT-F Optional holiday' on that day), the timesheet calendar gives Planned, Unplanned and Flexi 'leave' with 0 expected hours, and WFH, OD, Business Trip and a person with no leave 'work' with 8 expected hours. In Compliance, the leave people have 0 expected days and the others 1 expected day (8 h), so the optional holiday is a working day unless the person has leave. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-06-007/) |
| 30 | YDESK-FN-07-001 | Submit an expense claim | ✅ Pass | YD-BUG-026 | As sitg.emp1 the Submit claim form (General / Travel & Lodging, 3 lines: domestic airfare 5000+600 GST, hotel 3000+360 with 2 nights, taxi 450, advance 2000) created claim_2026_00001, status submitted; grand total 9,410 = sum of (amount+GST), net payable 7,410 = total - advance; claim listed on My workspace. Part B: currency list offers only INR/USD/EUR; a USD 100 + EUR 50 claim saved with INR values (9,350.16 + 4,991.51 = 14,341.67) and the total is their sum. With receipts attached the submit fails with a clear toast "Receipt storage is unavailable, please try again later" (503, no S3); the same claim saves without receipts. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-07-001/) |
| 31 | YDESK-FN-07-002 | Claim validation rules | ✅ Pass |  | API (multipart, as sitg.emp2): 0 and 16 lines refused ("Provide between 1 and 15 expense line items"), 15 accepted; amount 0 / -5 refused with "Line 2: amount must be a positive number"; negative GST, nights 0/366, currency GBP refused with line-numbered messages. Today and tomorrow accepted, day after refused ("the expense date cannot be in the future"); description 9 and 1001 chars refused, 10 and 1000 accepted; subcategory from another category, invalid business unit and unknown category refused. Domestic flight without GST refused, international accepted; advances above total refused ("Advances cannot exceed the expense total"), equal accepted. The UI shows the same messages in a toast. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-07-002/) |
| 32 | YDESK-FN-07-003 | Edit, withdraw and delete a claim | ⚠️ Partial | YD-BUG-005 | Editing the amount on a Submitted claim through the edit screen saves (1200 -> 1500, total recomputed); adding a receipt fails with "Receipt storage is unavailable, please try again later". Submitted and Rejected claims were deleted through the UI. Finance-approved and Paid claims show no Edit/Delete buttons, and the API refuses deletion for employee, finance and admin ("Approved and settled records cannot be deleted"). The employee cannot edit them (403), and finance cannot edit Paid ("Settled claims cannot be edited"). BUT with the same claim open in two tabs, both saves succeed ("Claim updated successfully!"): tab 1 saved 1600, tab 2 overwrote it with 1700, no conflict message, so tab 1's change was lost silently. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-07-003/) |
| 33 | YDESK-FN-07-004 | Claim review, approval and payment | ✅ Pass | YD-BUG-027 | As sitg.fin1 on Finance: approved a claim of INR 5,000 through the modal, then marked it paid (Bank Transfer, reference SITG-UTR-778899). Status went submitted -> finance_approved -> paid; financeApproval.approvedBy/At and payment.paidBy/At/channel/reference were stored. The employee sees the approver, payment and reference, and the paid claim is read-only (no Edit button; PATCH 403 for employee and finance). The rejection reason is shown to the employee, who can then edit or delete. A finance manager cannot approve or pay their own claim: no buttons, and the API returns 403 "Another approver must review your claim" / "Another person must record the payment of your claim". A reviewer who changed the amount gets no Approve button and a 403 from the API; a second finance manager approved it. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-07-004/) |
| 34 | YDESK-FN-07-005 | Claim lists, visibility, export and statistics | ⚠️ Partial | YD-BUG-013 | E1 lists only their own claims (14); reading, editing or deleting E2's claim is refused (403 "Access denied to this claim"), and the UI shows "Claim not found…". The Manager (sitg.mgr) sees only team claims, with no Edit/Delete; PATCH, approve and delete return 403. Finance and Admin see all 132 claims; the Finance status, employee and date filters work on screen. Export all gives 132 rows whose status, total and net payable match the API list exactly, and the stats per status (count and amount) equal the list. BUT with the screen filtered to one employee (14 rows), "Export all" still downloads all 132 claims of every employee. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-07-005/) |
| 35 | YDESK-FN-08-001 | Submit feedback or a concern | ✅ Pass |  | As sith.emp1, I submitted one item of each type (general, suggestion, appreciation, concern) through the UI. Each showed the toast 'Feedback feedback_2026_0000N submitted', got an ID of the form feedback_YYYY_NNNNN with status Submitted, and appeared in My feedback. The other 3 categories were accepted through the API. An API request with blank subject and description plus an invalid type and category was refused with one 400 that listed all 4 problems. Submitting with a PDF while storage is unavailable showed 'Attachments cannot be uploaded right now. Remove them and submit, or try again later.' and nothing was saved (count stayed 4 → 4). | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-08-001/) |
| 36 | YDESK-FN-08-002 | Handling feedback: statuses and notes | ⚠️ Partial | YD-BUG-014 | All allowed moves succeeded and every forbidden move returned 400 'Cannot move a X grievance to Y': under_review→submitted, and closed→anything. Resolve and close were refused with no note or a 4-character note, accepted with 5 and with 2000 characters, and refused with 2001. A resolved item was reopened to under_review. Status history records the person, time and note. Employees get 403, and a handler acting on their own item gets 403 'Another reviewer must act on feedback you submitted'. Concurrent change failed: handler 2 had the item open as Submitted, handler 1 moved it to Under review, then handler 2 closed it from the stale screen and the close was accepted ('Marked closed'). Two parallel API moves (resolve and close) were also both accepted. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-08-002/) |
| 37 | YDESK-FN-08-003 | Feedback visibility, summary and access | ✅ Pass |  | sith.emp2 opening emp1's item, or its attachment, gets 404 'Feedback not found', and emp1's item is not in emp2's list. The handler lists all items (total and hasMore=false), the status=closed filter returns only closed items, and the detail view shows the description and history. The summary-only user sees totals, counts by status and category, average days to resolve, and the open items (ID, category, status, age) with no subject or description. That user gets 404 on a detail and 403 'Insufficient permissions' on the list of all items. HR and manager (roles without a grant) get 403 on all items and on the summary, and see no extra tabs in the UI. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-08-003/) |
| 38 | YDESK-FN-09-001 | People: onboard, edit and search | ⚠️ Partial | YD-BUG-007, YD-BUG-028 | Done as Admin, because HR managing people is in PR #32. Onboarding sith.joiner from /admin/users worked ('User created successfully!'). The same email again (also with different upper/lower case through the API) was refused with 'Email already exists', with no code USR-001. Editing the department and ticking Manager failed: the Manager Level box shows 'Level 1', but saving gives 'Manager level must be 1 or 2' until you pick another level and then pick Level 1 again. After that workaround the save worked, and the person then appeared in /users/managers, the project-manager picker and the team picker. The audit trail has CREATE_USER and UPDATE_USER with who and when, but UPDATE_USER stores only the new values (no roles before) and neither line has an IP address. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-09-001/) |
| 39 | YDESK-FN-09-002 | HR and Admin limits and safeguards | ⚠️ Partial | YD-BUG-001 | A: in this build HR cannot open People (/admin/users → Access Denied), so there is no Admin tick box to hide. By API, HR is refused (403) giving or removing Admin, changing its own roles (PATCH /users; PATCH /auth/me returns 200 but the roles stay unchanged), deactivating itself, resetting a password and deleting a person. An Admin is refused deactivating (UI and API), deleting and removing Admin from their own account (400, clear messages). B: after the Admin deactivates sita.deact, their old token gets 401 and refreshing sends them to /login; signing in again gets 401. Their timesheet entry, leave and claim remain. They cannot be activated again: there is no Activate action in the People screen (the inactive row still offers 'Deactivate User'), PATCH /users/:id/activate gives 404, and isActive in PATCH /users/:id is ignored. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-09-002/) |
| 40 | YDESK-FN-09-003 | Clients, projects and activities | ✅ Pass |  | As Admin in the UI (HR master data is PR #32), I created client 'SIT-H Client', project 'SIT-H Proj 1' with manager SIT-H Manager and 3 team members, a shared activity, and an activity for this project only. They appeared straight away in team member tm1's timesheet pickers, and the project-only activity is offered only with that project. The server refuses it on another project ('That activity does not belong to the chosen project'). With the project restricted to the team, the outsider does not see it and gets 'That project is not assigned to you'. The manager sees it in Projects. After retiring the activity and the project, both left the pickers and a new entry was refused ('That project is no longer active'). The old entry still shows the project and activity names, and project progress with includeInactive still lists it. 'Show inactive' shows the retired items, and Activate restored the activity. HR, manager and employee all get 403 when creating or changing master data. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-09-003/) |
| 41 | YDESK-FN-09-004 | Claim policy and categories (Admin) | ⚠️ Partial | YD-BUG-025, YD-BUG-026 | With a new policy version (API) that adds "SIT-G Test Category", drops "Advances & Reconciliations" and requires airline_invoice for flights (hard), the employee form offers the new category and not the dropped one. A claim in the new category saved with policyVersion sitG-v2; the dropped category is refused ("Choose an active expense category"); a flight without the document is blocked ("Line 1: attach: airline_invoice"). After the Admin UI switched the rule to soft ("Policy saved"), the same flight claim saves with a warning, which the reviewer sees. A claim created earlier keeps policyVersion v1.0. History (API) lists each version with date and person; HR and Finance get 403 on PUT and history, and HR is sent to /unauthorized on /admin. Original values restored. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-09-004/) |
| 42 | YDESK-FN-09-005 | Timesheet administration | ✅ Pass |  | A: Settings were changed one at a time in the admin UI and restored after each. Expected hours 7 gave 7 h/day in the employee's week and compliance hours of 217 instead of 248. Mon-Fri made Saturday 'off' and cut expected days from 31 to 26. Count-from 1 Dec dropped all missing days before 1 Dec. Exempting manager removed manager-only and manager+HR people from compliance, while HR stayed exempt throughout. Reminder 19:00 was saved; sending is Blocked (no email). B: The admin corrected sitd.emp4's 26 Dec entry from 8 to 7 h. The reason is required. History shows 'Preview admin' with the reason and before/after. The admin is not in the employee picker, and correcting or adding their own entry through the API returned 403. C: Check on a 10-row CSV found 7 entries. 03/11/2026 was read as 3 Nov. The 2 admin rows and the 1 row in an approved week were left out. Import added 7, and importing again added 0 (7 already there). | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-09-005/) |
| 43 | YDESK-FN-09-006 | Error codes and managed wording | ➖ Not in build (PR #32) |  | There are no error codes in this build: /api/error-codes returns 404, a duplicate user returns {error:'Email already exists'}, 25 hours returns {error:'Hours cannot be more than 24'}, and a wrong password returns {error:'Authentication failed', details:'Invalid credentials'}, all without codes. There is no error-events collection. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-09-006/) |
| 44 | YDESK-FN-09-007 | Audit trail and privacy | ⚠️ Partial | YD-BUG-028, YD-BUG-029, YD-BUG-030 | As sith.tm2 I added, edited and deleted an entry, saved a plan and blocker, and submitted leave, all containing ZZ-PRIVATE-TEST-123. Admin onboarded sith.audit and added the HR role, and sith.mgr approved the leave. Timesheet create/update/delete, leave create/approve and user create/update each have an audit line with person, action, resource and time, and the phrase is not in the description, plan, blocker or leave-reason audit lines. Saving the plan and blocker produced no audit line. CREATE_USER and UPDATE_USER have no IP and no roles before. The manager's leave-approval note is copied word for word into the audit details, so the phrase does appear in audit through that note. | [folder](../../.local/browser-qa/sit/evidence/YDESK-FN-09-007/) |
| 45 | YDESK-E2E-10-001 | New joiner: onboarding to first pay claim | ✅ Pass |  | Joiner sitg.joiner was created with manager sitg.mgr and added to project "SIT-G P1". They logged 21 Dec (7.5 h) and uploaded an Excel file for 22-23 Dec through "Upload from Excel" (check: 2 to add; save: "Done. 2 added"). A Planned Leave on 31 Dec was approved by the manager (still submitted) and then HR (approved), and shows as "Leave" in the week. A travel claim went through Finance approve and pay in the UI and reached Paid with reference SITG-JOINER-UTR-1. The numbers agree: week 22 h, monthly summary 22 h over 3 days, manager Team timesheets 22 h / 3 days, Team reports 22 Dec 8 h, Admin timesheet export 3 rows = 22 h. No second login or database change was needed. | [folder](../../.local/browser-qa/sit/evidence/YDESK-E2E-10-001/) |
| 46 | YDESK-E2E-10-002 | Month-end timesheet close (weekly approval ON) | ✅ Pass |  | Team sitd.emp1-4 under sitd.mgr1: about 4 weeks of entries (30 Nov-26 Dec), emp3 on approved leave 16-17 Dec (week shows 32 of 32 h), and emp2 forgot 10-11 Dec. 14 weeks were submitted. The manager returned emp3's week of 14 Dec and approved the rest with 'Select all'. Approved weeks refused edits. emp3 corrected the returned week, resubmitted, and it was approved. emp2's forgotten days were refused, then opened by approved late requests (openUntil +3 days), filled in, submitted and approved. The Finance UI export for 1-29 Dec and the Admin export were identical for SIT-D Proj 1: 96 rows, 746 h in each. | [folder](../../.local/browser-qa/sit/evidence/YDESK-E2E-10-002/) |
| 47 | YDESK-E2E-10-003 | A person with several roles | ✅ Pass |  | sita.multi (Employee+Manager+HR, own manager sita.boss, team sita.tm1/tm2) did all duties from one login. Logged time, leave and a claim show in My workspace. In the Manager workspace they approved tm1's leave (step 1, now waiting for final approval). Team timesheets, Team, Team reports and the overview list tm1/tm2 and never the person themself (the API summary also leaves them out). In the HR workspace they gave final approval to sita.other's leave, which sita.boss had approved at step 1 (status approved, decidedStep final). Their own leave is not in their own approval list, is in sita.boss's list at the manager step, and approving or rejecting it themselves is refused (403). Approving their own claim is refused (403). | [folder](../../.local/browser-qa/sit/evidence/YDESK-E2E-10-003/) |
| 48 | YDESK-NF-11-001 | Screen sizes and layout | ⚠️ Partial | YD-BUG-015 | Crawled 30 main pages for employee, manager, hr, finance_manager and admin at 1280x720, 768x1024, 375x667 and 320x640 (125+ page loads, Chrome). No horizontal document overflow anywhere except Team reports (/team/reports) at 320 px for manager and finance_manager: the page is 28 px too wide and entry notes are pushed out of the card, one word per line. The payment dialog and the leave approval dialog at 320 px fit the screen and scroll inside, with the last button reachable. The leave calendar switches to counts on small screens. At 200% zoom (640x360 CSS px) there is no overflow on 9 key pages or the quick entry sheet. The design tokens are the same on every page: primary buttons are yellow #ffcc00, text is navy #0f2347 and the top bar is white. | [folder](../../.local/browser-qa/sit/evidence/YDESK-NF-11-001/) |
| 49 | YDESK-NF-11-002 | Volume and list limits | ✅ Pass |  | Bulk data created under sitI: siti.e1 has 12 months of entries (2025-12-29 to 2026-12-29, 523 rows); siti.e2 has 120 leave requests and 110 claims. Own week list: 62 days returns 200; 63 days returns 400 'Choose at most 62 days at a time'. Admin: 366 days for one employee returns 523 entries; 367 days is refused. The 366-day export for all employees (UI and API) has 1,899 rows. That equals the summary's 1,898 entries plus 1 row for a deactivated person, and no person's count differs. The UI also refuses 367 days. Load times are 0.6 to 0.8 s for timesheet, overview, claims, leave and finance; the export takes 0.16 to 0.56 s. The finance search shows 'Showing 1–20 of 110 claims' for SIT-I Emp Two. The leave list and the date range return all 119 or 120 leave requests. | [folder](../../.local/browser-qa/sit/evidence/YDESK-NF-11-002/) |
| 50 | YDESK-NF-11-003 | Dates, time zone and boundaries | ⚠️ Partial | YD-BUG-031 | I ran browser contexts in America/Los_Angeles and Pacific/Auckland with the browser clock fixed at 00:30 IST and at 23:30 IST on 29 Dec. In all four cases the timesheet showed today as Tuesday 29 December (the India day) and the week as Mon 28 Dec to 3 Jan. I added entries through the UI in LA at 00:30 (browser local date 28 Dec) and in Auckland at 00:30 and 23:30 (browser local date 30 Dec). All were stored as 2026-12-29. The year-boundary leave (31 Dec to 2 Jan) shows in both December and January and in the API month ranges, whose upper bound is exclusive. The server refuses future days (30 Dec). However, at 00:30 IST on 1 Jan in LA, the Leave dashboard opens on December 2026 and its stats show 'Requests (Dec 2026)'; in Asia/Kolkata it opens on January 2027. | [folder](../../.local/browser-qa/sit/evidence/YDESK-NF-11-003/) |
| 51 | YDESK-NF-11-004 | Reload, back button and unsaved work | ⚠️ Partial | YD-BUG-032 | Double-clicking Save on the timesheet entry, the leave form and the claim form sent exactly one POST each and created one record each. Reloading in the middle of a form cleared it and saved nothing. Back, Forward and Reload after saving created no duplicates, and the entry is shown once. With the network off, all three forms kept what was typed. The timesheet says 'Could not save the entry. Check your connection and try again.' The leave form only says 'An error occurred while submitting the form' and the claim form only says 'Failed to submit claim'. After the network came back, one retry saved one record each. | [folder](../../.local/browser-qa/sit/evidence/YDESK-NF-11-004/) |
| 52 | YDESK-IN-12-001 | Claude connector (MCP) timesheet tools | ✅ Pass |  | I drove the connector at http://127.0.0.1:5000/mcp (Streamable HTTP, MCP SDK client, Bearer token of siti.e1 and siti.e2). list_timesheet_projects and get_my_timesheet return only E1's data. log_time 3 h gave a preview and saved nothing until confirm=true; the saved entry has source 'bot'. 25 h is refused by the schema (max 24). 22 h on a day that already has 3 h is refused with 'A day cannot have more than 24 hours (this day already has 3)'. A future day is refused with 'Future dates are not allowed'. A project restricted to E2 is not listed and gives 'No project matches'; the REST API says 'That project is not assigned to you'. Passing employeeId to the tools is ignored and E1 still gets only E1's data. E1 cannot see E2's entry. get_claim_details on E2's claim gives 'Access denied to this claim'. set_daily_status saved the plan and blocker, and the server's wording is returned to the tools as it is. | [folder](../../.local/browser-qa/sit/evidence/YDESK-IN-12-001/) |
| 53 | YDESK-IN-12-002 | Jibble features in YDesk (local build, not live) | ⛔ Blocked (environment) |  | No Jibble build, sample Jibble export or Jibble workspace was available, so a side-by-side comparison was not possible. I checked the Jibble-layout export from /timesheet/overview (/api/timesheets/export) for siti.e1 for one week. The columns are Date, Full Name, Duration, Project, Activity, Client, Notes, plus a numeric Hours column. Dates use the yyyy-mm-dd format, Duration reads like '6h 00m' and matches Hours on every row, and the per-day totals (8 h) equal the API totals. Re-loading the file through YDesk's own Jibble-history import (dry run) read every row with no problems and skipped all 10 rows as already present. | [folder](../../.local/browser-qa/sit/evidence/YDESK-IN-12-002/) |

## Bugs

### YD-BUG-001 — A deactivated person cannot be activated again (no Activate action or API)

| | |
|---|---|
| **Severity** | High |
| **Test case** | YDESK-FN-09-002 |
| **Found by** | sitA (sitA-4) |
| **Likely cause** | backend/routes/userRoutes.js has only /:id/deactivate (line 448), with no activate route. controllers/userController.js updateUser (about lines 196-205) does not copy isActive. frontend/src/app/admin/users/page.tsx has no activate action. The PR #32 branch (feat/error-codes) adds PATCH /:id/activate. |

**Steps**

1. As Admin, People → Deactivate an employee (sita.deact) → confirm.
2. Look for a way to activate them again in the row and the edit form.
3. Try PATCH /api/users/:id/activate, and PATCH /api/users/:id with isActive:true.

**Expected:** Activating restores the person's access.

**Actual:** The row shows 'Inactive' but still offers only View/Edit/Reset password/Deactivate/Delete. /activate returns 404 'Route not found'. isActive in PATCH /users/:id is ignored (it stays false). The person cannot sign in again (401) and the only way out is the database.

**Evidence:** [B03-admin-after-deactivate.png](../../.local/browser-qa/sit/evidence/YDESK-FN-09-002/B03-admin-after-deactivate.png), [results.json](../../.local/browser-qa/sit/evidence/YDESK-FN-09-002/results.json)

### YD-BUG-002 — Excel upload and quick-entry sheet let an employee log time on a project limited to other people

| | |
|---|---|
| **Severity** | High |
| **Test case** | YDESK-FN-03-003 |
| **Found by** | sitC (sitC-1) |
| **Likely cause** | backend/controllers/timesheetImportController.js:245-257 (check()) finds the project by name/id but never calls mayUseProject (services/worklogAccess.js:33) the way checkLists does (timesheetController.js:63). The template at timesheetImportController.js:38 lists Project.find({active:true}) without hiddenProjectIds. |

**Steps**

1. As admin, create project 'SIT-C Restricted' and limit it to sitc.emp6 only (PUT /api/worklog/admin/assignments/:projectId).
2. As sitc.emp2, note the project is not in the Add entry picker, and POST /api/timesheets with it gives 400 'That project is not assigned to you'.
3. As sitc.emp2, upload an .xlsx with one row on 'SIT-C Restricted' (Timesheet > Upload from Excel > Check file).
4. Also POST /api/timesheets/sheet with the projectId.

**Expected:** The upload and the sheet use the same rules as the add form: the row is refused ('That project is not assigned to you') and nothing is saved.

**Actual:** Check file says the file looks good. Saving creates the entry (200, created 1); the sheet endpoint also creates one. Both entries are stored for emp2 on the restricted project. The downloaded template's Lists sheet also offers the restricted projects to every employee.

**Evidence:** [14-E6-restricted-project.png](../../.local/browser-qa/sit/evidence/YDESK-FN-03-003/14-E6-restricted-project.png), [18-restricted-project-bypass-api.json](../../.local/browser-qa/sit/evidence/YDESK-FN-03-003/18-restricted-project-bypass-api.json), [04-template-contents.json](../../.local/browser-qa/sit/evidence/YDESK-FN-03-001/04-template-contents.json)

### YD-BUG-003 — Excel upload / quick-entry sheet do not check submitted or approved weeks or the admin edit window (confirmed for the edit window)

| | |
|---|---|
| **Severity** | High |
| **Test case** | YDESK-FN-03-003 |
| **Found by** | sitC (sitC-3) |
| **Likely cause** | backend/controllers/timesheetImportController.js:226: uses dayProblem(date) instead of await entryDayProblem(employeeId, date). |

**Steps**

1. As admin, turn on Weekly approval (or set the Timesheet admin edit window, e.g. 7 days).
2. As an employee, submit a week, then upload an .xlsx (or use the quick-entry sheet) with a row in that week, or a row older than the window.

**Expected:** Rows in submitted/approved weeks or outside the edit window are refused with a row-numbered message, and nothing is saved, as the single-entry form does.

**Actual:** Confirmed in the running app on 29 Dec: with the edit window set to 7 days, the add form refused a day 20 days back ("Entries can only be added or changed for the last 7 days") but the quick-entry sheet saved a 1 h entry on that day. Excel upload uses the same checks. (Submitted/approved weeks not separately run.)

**Evidence:** [timesheetImportController.js:226](../../.local/browser-qa/sit/backend/controllers/timesheetImportController.js:226), [worklogGuards.js:11-22](../../.local/browser-qa/sit/backend/services/worklogGuards.js:11-22), [timesheetController.js:129](../../.local/browser-qa/sit/backend/controllers/timesheetController.js:129), [90-edit-window-bypass-confirm.json](../../.local/browser-qa/sit/evidence/YDESK-FN-03-003/90-edit-window-bypass-confirm.json)

### YD-BUG-004 — Leave Review dialog keeps the previous decision and rejection reason, so the next request can be rejected by mistake

| | |
|---|---|
| **Severity** | High |
| **Test case** | YDESK-FN-06-003 |
| **Found by** | sitF (sitF-1) |
| **Likely cause** | frontend/src/app/components/LeaveApprovalModal.tsx:25-27: the action/notes/rejectionReason state lives in a component that stays mounted (it returns null when closed) and is never reset when the request or isOpen changes |

**Steps**

1. As a Manager with 2+ pending requests open Leave approvals. 2. Review request X, choose Reject, type reason 'A', submit. 3. Click Review on request Y.

**Expected:** The dialog opens fresh for Y: Approve selected, empty notes and reason.

**Actual:** The dialog opens with Reject already selected and reason 'A' filled in. Submitting rejects Y with X's reason. During the run an approval meant for '003B req2' was saved as a rejection with req1's reason.

**Evidence:** [11-after-reject-x1.png](../../.local/browser-qa/sit/evidence/YDESK-FN-06-003/11-after-reject-x1.png), [12-open-x2-modal-state.png](../../.local/browser-qa/sit/evidence/YDESK-FN-06-003/12-open-x2-modal-state.png)

### YD-BUG-005 — Editing a claim in two tabs: the second save silently overwrites the first (no "Claim changed while editing" conflict)

| | |
|---|---|
| **Severity** | High |
| **Test case** | YDESK-FN-07-003 |
| **Found by** | sitG (sitG-1) |
| **Likely cause** | backend/routes/claimRoutes.js:937 checks updatedAt from the claim it just re-read on the server, not a version the client loaded. The edit form (ImprovedClaimForm / api.ts updateClaim) sends no updatedAt or version, so only truly simultaneous requests are caught. |

**Steps**

1. As sitg.emp1 open /claims/<submitted claim>/edit in two tabs. 2. Tab 1: set amount 1600, Save claim changes. 3. Tab 2 (still showing the old data): set amount 1700, Save claim changes.

**Expected:** The second save is refused: "Claim changed while editing. Refresh and try again." Nothing is lost.

**Actual:** Both saves show "Claim updated successfully!". The stored amount is 1700, and tab 1's change is lost without any warning.

**Evidence:** [07-second-tab-save.png](../../.local/browser-qa/sit/evidence/YDESK-FN-07-003/07-second-tab-save.png), [08-results.json](../../.local/browser-qa/sit/evidence/YDESK-FN-07-003/08-results.json)

### YD-BUG-006 — HR workspace button opens the Manager menu for a person who is both Manager and HR

| | |
|---|---|
| **Severity** | Medium |
| **Test case** | YDESK-FN-01-001 |
| **Found by** | sitA (sitA-1) |
| **Likely cause** | frontend/src/app/components/TopNav.tsx:33-37. choose() sets workspace=hr, but the path effect runs before the navigation finishes, sees the old page (not owned by HR) and switches away. At /leave-approvals it then picks owners[0]='manager' (lib/roles.ts:47 lists manager before hr). LANDING.hr='/leave-approvals' (TopNav.tsx:16) is a shared page. |

**Steps**

1. Sign in as an account with Employee+Manager+HR(+Finance) roles (sita.mhf@example.test).
2. Be on a page owned by one workspace only (e.g. /finance, /manager or /employee).
3. Click the 'HR' workspace button.

**Expected:** The HR workspace is selected and the HR menu (Leave approvals, Team, Insights) is shown.

**Actual:** The app goes to /leave-approvals but 'Manager' is highlighted and the Manager menu is shown. This happened in 9 of 9 tries. The HR menu can only be reached by typing /insights or by clicking HR while already on a page shared with HR (e.g. /team).

**Evidence:** [20-mhf-ws-HR.png](../../.local/browser-qa/sit/evidence/YDESK-FN-01-001/20-mhf-ws-HR.png), [30-mhf-click-HR-from-Manager.png](../../.local/browser-qa/sit/evidence/YDESK-FN-01-001/30-mhf-click-HR-from-Manager.png), [menus-b.json](../../.local/browser-qa/sit/evidence/YDESK-FN-01-001/menus-b.json)

### YD-BUG-007 — Adding the Manager role in Edit user fails with 'Manager level must be 1 or 2' although Level 1 is shown

| | |
|---|---|
| **Severity** | Medium |
| **Test case** | YDESK-FN-01-002 |
| **Found by** | sitA (sitA-3, also sitH-2) |
| **Likely cause** | frontend/src/app/admin/users/page.tsx:561 shows value={editForm.supervisorLevel \|\| 1}, but the state stays null; the check at page.tsx:165 then fails. Set supervisorLevel to 1 when Manager is ticked. |

**Steps**

1. As Admin open People and click Edit on an employee with no manager level (e.g. one whose Manager role was removed earlier).
2. Tick Manager; the Manager Level dropdown shows 'Level 1'.
3. Click Update User.

**Expected:** The role is saved with Level 1 (the value shown).

**Actual:** The form is refused with the red error 'Manager level must be 1 or 2' and nothing is saved. It only saves after choosing Level 2 and then Level 1 again.

**Evidence:** [B06-admin-readd-manager.png](../../.local/browser-qa/sit/evidence/YDESK-FN-01-002/B06-admin-readd-manager.png), [B-results.json](../../.local/browser-qa/sit/evidence/YDESK-FN-01-002/B-results.json), [B09-employee-after-readd-workaround.png](../../.local/browser-qa/sit/evidence/YDESK-FN-01-002/B09-employee-after-readd-workaround.png)

### YD-BUG-008 — Two saves at the same moment on a nearly full day are BOTH refused (neither is kept)

| | |
|---|---|
| **Severity** | Medium |
| **Test case** | YDESK-FN-02-003 |
| **Found by** | sitB (sitB-1) |
| **Likely cause** | backend/controllers/timesheetController.js:149-152. After the insert, each request re-reads the day total (both see 26 h) and deletes its own entry, so both roll back. The same pattern is in updateEntry (around line 200). A per-employee-day lock, a transaction, or keeping the earliest createdAt would let one win. |

**Steps**

1. As an employee, have one day with 20 h logged.
2. Send two POST /api/timesheets for that day at the same moment, each 3 h on a different project (e.g. Promise.all, or press Save in two tabs within milliseconds).
3. Reload the day.

**Expected:** One save succeeds (day = 23 h); the other is refused with 'A day cannot have more than 24 hours. Reload and try again.'

**Actual:** Both requests return 409 'A day cannot have more than 24 hours. Reload and try again.' and the day stays at 20 h (5 of 5 rounds). The employee loses both entries, although only one would have gone over the limit.

**Evidence:** [08-results.json](../../.local/browser-qa/sit/evidence/YDESK-FN-02-003/08-results.json)

### YD-BUG-009 — Copy last day leaves a partial copy when the day would go over 24 hours

| | |
|---|---|
| **Severity** | Medium |
| **Test case** | YDESK-FN-04-002 |
| **Found by** | sitC (sitC-2) |
| **Likely cause** | backend/controllers/worklogMyController.js:181-195: copyEntries creates entries one by one and skips those over the limit, with no all-or-nothing check of the total first. |

**Steps**

1. As sitc.emp5, log 21 Dec: C-P-Portal/Development 3 h and Nifo Platform/Design 3 h (copy it to 22 Dec so it is the last day before 24 Dec).
2. Log 24 Dec: TYN-HR/Meeting 20 h.
3. Open 24 Dec on the Timesheet page and press 'Copy last day'.

**Expected:** Nothing is copied, because together the entries would make 26 h, with a clear message. There is no partial copy (case: 'No partial copy is left').

**Actual:** The first 3 h entry is saved (day = 23 h) and the second is skipped. A green success toast says '1 entry copied ... Skipped: A day cannot have more than 24 hours (this day already has 23)'.

**Evidence:** [06-day24-20h-before-copy.png](../../.local/browser-qa/sit/evidence/YDESK-FN-04-002/06-day24-20h-before-copy.png), [07-copy-over-24h-day24.png](../../.local/browser-qa/sit/evidence/YDESK-FN-04-002/07-copy-over-24h-day24.png), [08-results.json](../../.local/browser-qa/sit/evidence/YDESK-FN-04-002/08-results.json)

### YD-BUG-010 — HR can read every employee's private leave reason

| | |
|---|---|
| **Severity** | Medium |
| **Test case** | YDESK-FN-06-005 |
| **Found by** | sitF (sitF-4) |
| **Likely cause** | backend/controllers/leaveController.js:805 (and :766 for /today) include 'hr' in canSeeReason, which contradicts the comment at :803 |

**Steps**

1. sitf.emp3 submits leave with a reason. 2. As sitf.hr (not the manager) GET /api/leaves/by-date-range covering it.

**Expected:** Only the owner, Admin and the employee's manager see the reason.

**Actual:** HR gets the reason. Another employee and an unrelated manager correctly get none.

**Evidence:** [14-api-results.json](../../.local/browser-qa/sit/evidence/YDESK-FN-06-005/14-api-results.json)

### YD-BUG-011 — Open screens do not refresh holidays when the person returns to the tab

| | |
|---|---|
| **Severity** | Medium |
| **Test case** | YDESK-FN-06-006 |
| **Found by** | sitF (sitF-5) |
| **Likely cause** | frontend/src/lib/api.ts and worklogApi.ts: no refetchOnFocus (setupListeners is called in store.ts:24 but nothing opts in) |

**Steps**

1. As Employee open Timesheet and Time off (calendar). 2. As Admin add/move/delete a holiday in the current week. 3. Return to the employee tab.

**Expected:** The timesheet week and calendar show the change.

**Actual:** Nothing changes until a full reload.

**Evidence:** [03-emp-timesheet-after-add-return-to-tab.png](../../.local/browser-qa/sit/evidence/YDESK-FN-06-006/03-emp-timesheet-after-add-return-to-tab.png), [04-emp-timesheet-after-add-reload.png](../../.local/browser-qa/sit/evidence/YDESK-FN-06-006/04-emp-timesheet-after-add-reload.png), [13-results.json](../../.local/browser-qa/sit/evidence/YDESK-FN-06-006/13-results.json)

### YD-BUG-012 — Bulk leave upload: one bad row blocks the whole file, and partial success is not reported

| | |
|---|---|
| **Severity** | Medium |
| **Test case** | YDESK-FN-06-006 |
| **Found by** | sitF (sitF-6) |
| **Likely cause** | frontend/src/app/components/BulkLeaveUpload.tsx:141-153 (client validation aborts the whole upload) and :175-214 (on any failure only errors are shown, and result.message/summary are ignored) |

**Steps**

1. As Admin, Organisation analytics > Bulk Upload Leave Data. 2. Upload a CSV with 5 valid rows plus rows with a missing email, an unknown employee and a bad type. 3. Remove the missing-email row and upload again.

**Expected:** Report '5 successful, 3 failed', list the failures, and create the valid rows.

**Actual:** Step 2: 'Record 6: Employee email is required' and nothing is created. Step 3: the 5 rows are created, but the dialog shows only the 2 errors, with no success count, and stays open. This invites a re-upload, which creates duplicates (see sitF-7).

**Evidence:** [12-bulk-result.png](../../.local/browser-qa/sit/evidence/YDESK-FN-06-006/12-bulk-result.png), [14-bulk-result-7-rows.png](../../.local/browser-qa/sit/evidence/YDESK-FN-06-006/14-bulk-result-7-rows.png), [16-results-part2.json](../../.local/browser-qa/sit/evidence/YDESK-FN-06-006/16-results-part2.json)

### YD-BUG-013 — Finance "Export" ignores the employee, date and search filters shown on screen

| | |
|---|---|
| **Severity** | Medium |
| **Test case** | YDESK-FN-07-005 |
| **Found by** | sitG (sitG-2) |
| **Likely cause** | frontend/src/app/components/FinanceDashboard.tsx:170-175 appends only status and category; backend/routes/claimRoutes.js:435-447 /claims/export supports only status and category. |

**Steps**

1. As finance on /finance, Show Filters, choose Employee = SIT-G Emp One (14 claims shown). 2. Click "Export all". 3. Open the file.

**Expected:** The export contains the same claims as the filtered screen (14 rows).

**Actual:** The file contains all 132 claims of every employee. Only status and category are passed to the export.

**Evidence:** [06-finance-filter-employee-date.png](../../.local/browser-qa/sit/evidence/YDESK-FN-07-005/06-finance-filter-employee-date.png), [07-export-all-while-filtered-E1.xlsx](../../.local/browser-qa/sit/evidence/YDESK-FN-07-005/07-export-all-while-filtered-E1.xlsx)

### YD-BUG-014 — Feedback status change from a stale screen is accepted silently (no concurrency check against what the handler saw)

| | |
|---|---|
| **Severity** | Medium |
| **Test case** | YDESK-FN-08-002 |
| **Found by** | sitH (sitH-1) |
| **Likely cause** | backend/controllers/grievanceController.js:242. The compare-and-set uses the status the server has just read, not the status the client saw, and the frontend (GrievanceDashboard.tsx submitStatus) sends no expected status or version. The 409 only fires within the few milliseconds between read and write. |

**Steps**

1. Handler 2 opens a Submitted feedback item in the Feedback portal (All feedback → item).
2. Handler 1 moves the same item to Under review.
3. Handler 2, without reloading, picks Closed, adds a note and clicks Update status.

**Expected:** Handler 2's move is refused because the status changed in between ('This feedback was just updated by someone else. Reload it and try again.').

**Actual:** Handler 2 sees 'Marked closed' and the item becomes Closed. History: Submitted → Under review (hnd1) → Closed (hnd2). Two parallel API moves (resolve and close) are also both applied.

**Evidence:** [02-handler2-detail-submitted.png](../../.local/browser-qa/sit/evidence/YDESK-FN-08-002/02-handler2-detail-submitted.png), [03-handler2-stale-move-accepted.png](../../.local/browser-qa/sit/evidence/YDESK-FN-08-002/03-handler2-stale-move-accepted.png), [07-api-transitions.json](../../.local/browser-qa/sit/evidence/YDESK-FN-08-002/07-api-transitions.json)

### YD-BUG-015 — Team reports page overflows sideways at 320 px; entry notes squeezed out of the card

| | |
|---|---|
| **Severity** | Medium |
| **Test case** | YDESK-NF-11-001 |
| **Found by** | sitI (sitI-1) |
| **Likely cause** | frontend/src/app/components/TeamDsr.tsx:67-71 (each entry row uses fixed w-48 / w-40 / w-14 shrink-0 columns plus a flex-1 note, which does not fit 320 px) |

**Steps**

1. Sign in as manager@ (or finance_manager@).
2. Set the window to 320x640.
3. Open /team/reports on a day with reports.

**Expected:** No horizontal document overflow. Each entry wraps inside its card.

**Actual:** The document is 28 px wider than the screen. In each entry row the note column sits past the card edge and wraps one word per line. The date picker's next-day arrow wraps under the date. At 375 px the page is fine.

**Evidence:** [manager-_team_reports-320x640.png](../../.local/browser-qa/sit/evidence/YDESK-NF-11-001/manager-_team_reports-320x640.png), [crawl-all.json](../../.local/browser-qa/sit/evidence/YDESK-NF-11-001/crawl-all.json)

### YD-BUG-016 — Chosen workspace is lost when a shared page or a claim detail is reloaded or opened by address

| | |
|---|---|
| **Severity** | Low |
| **Test case** | YDESK-FN-01-001 |
| **Found by** | sitA (sitA-2) |
| **Likely cause** | frontend/src/lib/slices/authSlice.ts:39. workspace is only in memory (initial 'me') and is not kept in sessionStorage. |

**Steps**

1. As sita.mhf, choose Finance and open Projects (menu stays Finance).
2. Press F5, or type /leave-approvals or /claims/<id> into the address bar.

**Expected:** The person stays in the workspace they were in.

**Actual:** After a full load the workspace resets: shared pages go to the first owning workspace (Manager) and the claim detail goes to My workspace.

**Evidence:** [32-mhf-HR-leave-approvals-reload.png](../../.local/browser-qa/sit/evidence/YDESK-FN-01-001/32-mhf-HR-leave-approvals-reload.png), [26-mhf-claim-detail-from-finance.png](../../.local/browser-qa/sit/evidence/YDESK-FN-01-001/26-mhf-claim-detail-from-finance.png), [25-mhf-shared-projects-from-finance.png](../../.local/browser-qa/sit/evidence/YDESK-FN-01-001/25-mhf-shared-projects-from-finance.png)

### YD-BUG-017 — An entry on a retired project can be moved to another day

| | |
|---|---|
| **Severity** | Low |
| **Test case** | YDESK-FN-02-004 |
| **Found by** | sitB (sitB-2) |
| **Likely cause** | backend/controllers/timesheetController.js:58-66 checkLists only checks 'active' when the project or activity changes, not when the date changes. |

**Steps**

1. As an employee, add an entry on project P6 for day D.
2. As Admin, set P6 inactive.
3. As the employee, PATCH /api/timesheets/<id> with {version, date: D-1} (the project is unchanged).

**Expected:** The move is refused ('That project is no longer active'): only edits that keep the project, activity and day are allowed on a retired project; new time and moves to a retired project are refused.

**Actual:** 200: the entry moves to the other day, which in effect adds time on a retired project for a new day.

**Evidence:** [08-results.json](../../.local/browser-qa/sit/evidence/YDESK-FN-02-004/08-results.json)

### YD-BUG-018 — Timesheet history does not show which field changed, the previous value, or the activity

| | |
|---|---|
| **Severity** | Low |
| **Test case** | YDESK-FN-02-006 |
| **Found by** | sitB (sitB-3) |
| **Likely cause** | backend/controllers/worklogAdminController.js:184. readable() returns only date, hours and project and leaves out activityId and details.changed. timesheetController.js audit() (around line 37) stores only the after values, never before. |

**Steps**

1. As an employee, edit an entry's hours, then change its project and activity.
2. As Admin, open Timesheet admin > History and filter on the employee (or GET /api/worklog/admin/history?userId=...).

**Expected:** Each change shows who changed which field (hours, project, activity), without the description.

**Actual:** Each row shows only 'Changed an entry' and the values after the change (date · project · hours). There is no list of changed fields, no previous value and no activity, so a project or activity change can't be seen. The audit record stores 'changed' and activityId, but the history API drops them.

**Evidence:** [09-admin-history-filtered-emp7.png](../../.local/browser-qa/sit/evidence/YDESK-FN-02-006/09-admin-history-filtered-emp7.png), [06-admin-history-api.json](../../.local/browser-qa/sit/evidence/YDESK-FN-02-006/06-admin-history-api.json)

### YD-BUG-019 — Screen messages differ from the server/spec wording for a blank description and hours over 24

| | |
|---|---|
| **Severity** | Low |
| **Test case** | YDESK-FN-02-002 |
| **Found by** | sitB (sitB-4) |
| **Likely cause** | frontend/src/app/components/TimesheetDashboard.tsx:73-75 (client-side checks with their own messages). |

**Steps**

1. Timesheet > Add entry on an empty day.
2. Enter description '   ' and Save.
3. Enter hours 25 and Save (on add or edit).

**Expected:** 'A work description is required' and 'Hours cannot be more than 24' (the API wording); the same wording on add and edit.

**Actual:** The screen shows its own texts: 'Describe the work you did', and 'A day cannot have more than 24 hours (N already logged)' for a single 25 h entry. The API says 'A work description is required' and 'Hours cannot be more than 24'. Behaviour is correct; only the wording differs.

**Evidence:** [05-ui-desc-spaces.png](../../.local/browser-qa/sit/evidence/YDESK-FN-02-002/05-ui-desc-spaces.png), [03-ui-hours-25.png](../../.local/browser-qa/sit/evidence/YDESK-FN-02-002/03-ui-hours-25.png), [10-ui-results.json](../../.local/browser-qa/sit/evidence/YDESK-FN-02-002/10-ui-results.json)

### YD-BUG-020 — Workload marks a person 'Low' for logging part of today, but 'Not expected' for logging nothing today

| | |
|---|---|
| **Severity** | Low |
| **Test case** | YDESK-FN-05-004 |
| **Found by** | sitE (sitE-1) |
| **Likely cause** | backend/services/worklogInsights.js:41: today is skipped only when there is no row (`if (day === today && !row) continue`). Once anything is logged, the full 8 h of today is added to expectedHours. |

**Steps**

1. As a team member with no other hours this week (joined today), log 3.5 h for today.
2. As their manager open Team > Workload.
3. Delete the entry and reload Workload.

**Expected:** Today is not over, so it should not count toward the expected hours either way. The person should not be flagged 'Low' halfway through the day.

**Actual:** With the 3.5 h entry: '3.5 of 8 h · Low'. With no entry: '0 of 0 h · Not expected'. Logging time makes the person look worse than logging none.

**Evidence:** [06-A-3.5h-mgr-workload.png](../../.local/browser-qa/sit/evidence/YDESK-FN-05-006/06-A-3.5h-mgr-workload.png), [27-C-deleted-mgr-workload.png](../../.local/browser-qa/sit/evidence/YDESK-FN-05-006/27-C-deleted-mgr-workload.png)

### YD-BUG-021 — HR/final approver cannot see requests still waiting for the Manager

| | |
|---|---|
| **Severity** | Low |
| **Test case** | YDESK-FN-06-003 |
| **Found by** | sitF (sitF-2) |
| **Likely cause** | backend/controllers/leaveController.js:26-30: finalScope only returns manager-approved or unassigned requests |

**Steps**

1. E1 (manager M1) submits leave. 2. As HR open Leave approvals.

**Expected:** The request shows as 'Waiting for the Manager' and cannot be decided.

**Actual:** The request is not listed at all. Deciding it through the API gives 403.

**Evidence:** [01-hr-approvals-before-manager.png](../../.local/browser-qa/sit/evidence/YDESK-FN-06-003/01-hr-approvals-before-manager.png)

### YD-BUG-022 — Approvers cannot see the rejection reason after a decision

| | |
|---|---|
| **Severity** | Low |
| **Test case** | YDESK-FN-06-003 |
| **Found by** | sitF (sitF-3) |
| **Likely cause** | backend/controllers/leaveController.js:808-826 (no approval fields). The approvals UI only lists pending requests. |

**Steps**

1. M1 rejects a request with a reason. 2. As M1 or HR look for the request.

**Expected:** The reason is visible to the employee and the approvers.

**Actual:** The employee sees it in My requests. Approvers have no screen for decided requests, and /leaves/by-date-range does not return rejectionReason.

**Evidence:** [15-api-results-part2.json](../../.local/browser-qa/sit/evidence/YDESK-FN-06-003/15-api-results-part2.json)

### YD-BUG-023 — Bulk upload creates duplicate/overlapping approved leave

| | |
|---|---|
| **Severity** | Low |
| **Test case** | YDESK-FN-06-006 |
| **Found by** | sitF (sitF-7) |
| **Likely cause** | backend/controllers/leaveController.js:886-935: no findOverlappingLeave check in createBulkLeaves |

**Steps**

1. POST /api/leaves/bulk with a row for sitf.d01 on 2027-05-04. 2. Post the same row again.

**Expected:** The overlap is refused, as it is for normal requests.

**Actual:** Both succeed, and the person has 2 approved leaves on the same day.

**Evidence:** [16-results-part2.json](../../.local/browser-qa/sit/evidence/YDESK-FN-06-006/16-results-part2.json)

### YD-BUG-024 — Permission without hours says 'between 1 and 24' while 0.5 is accepted

| | |
|---|---|
| **Severity** | Low |
| **Test case** | YDESK-FN-06-001 |
| **Found by** | sitF (sitF-8) |
| **Likely cause** | backend/controllers/leaveController.js:112 and :484 |

**Steps**

1. POST /api/leaves {type:'Permission', no hours}.

**Expected:** The message matches the rule (0.5 to 24).

**Actual:** 'Hours must be between 1 and 24 for Permission type'.

**Evidence:** [08-api-results.json](../../.local/browser-qa/sit/evidence/YDESK-FN-06-001/08-api-results.json)

### YD-BUG-025 — Admin Policy screen cannot add or disable categories, set exchange rates, or show version history

| | |
|---|---|
| **Severity** | Low |
| **Test case** | YDESK-FN-09-004 |
| **Found by** | sitG (sitG-3) |
| **Likely cause** | frontend/src/app/components/PolicyManager.tsx (no fields for categoryDefinitions or exchangeRates, no history call) |

**Steps**

1. As admin open /admin > Policy. 2. Look for category management or history.

**Expected:** Admin can add and disable claim categories and see the policy history (date and person) from the screen.

**Actual:** The screen only has mileage rate, required receipts and the missing-receipts rule. Categories (categoryDefinitions), exchange rates and history (/policy/history) exist only in the API.

**Evidence:** [03-admin-policy-soft.png](../../.local/browser-qa/sit/evidence/YDESK-FN-09-004/03-admin-policy-soft.png), [05-policy-history-api.json](../../.local/browser-qa/sit/evidence/YDESK-FN-09-004/05-policy-history-api.json)

### YD-BUG-026 — Claim form INR estimate ignores the policy exchange rates (shows the live rate), so the screen total differs from the saved total

| | |
|---|---|
| **Severity** | Low |
| **Test case** | YDESK-FN-07-001 |
| **Found by** | sitG (sitG-4) |
| **Likely cause** | frontend/src/lib/currencyConverter.ts:4-14 always fetches api.frankfurter.dev and never reads policy.exchangeRates; backend/services/exchangeRates.js uses the policy rates first. |

**Steps**

1. Policy has exchangeRates USD 90, EUR 100. 2. As employee add a line of USD 10 plus INR 250 on Submit claim. 3. Read "Expense total", then submit.

**Expected:** INR values on the form use the policy rates (USD 10 = INR 900; total 1,150).

**Actual:** The form shows a total of ₹1,185.00 (live rate of about 93.5) and the saved claim has 1,150 (policy rate). With no policy rates, the form also differs slightly from the server (14,341.28 shown vs 14,341.67 saved).

**Evidence:** [01-employee-form-new-category.png](../../.local/browser-qa/sit/evidence/YDESK-FN-09-004/01-employee-form-new-category.png), [08-results.json](../../.local/browser-qa/sit/evidence/YDESK-FN-09-004/08-results.json), [08-foreign-filled.png](../../.local/browser-qa/sit/evidence/YDESK-FN-07-001/08-foreign-filled.png), [10-foreign-claim-api.json](../../.local/browser-qa/sit/evidence/YDESK-FN-07-001/10-foreign-claim-api.json)

### YD-BUG-027 — Typo in the reject toast: "Claim rejectd successfully!"

| | |
|---|---|
| **Severity** | Low |
| **Test case** | YDESK-FN-07-004 |
| **Found by** | sitG (sitG-5) |
| **Likely cause** | frontend/src/app/components/FinanceDashboard.tsx:129 builds the message as `${action}d` ("reject" + "d"). |

**Steps**

1. As finance on /finance, Approve or reject a claim > Reject > enter a reason > Confirm Rejection.

**Expected:** "Claim rejected successfully!"

**Actual:** "Claim rejectd successfully!"

**Evidence:** [10-results.json](../../.local/browser-qa/sit/evidence/YDESK-FN-07-004/10-results.json)

### YD-BUG-028 — User create/update audit lines lack IP address and the roles before the change

| | |
|---|---|
| **Severity** | Low |
| **Test case** | YDESK-FN-09-001 |
| **Found by** | sitH (sitH-3) |
| **Likely cause** | backend/controllers/userController.js:130 and :212. createAuditLog is called without ipAddress or before-values. The same createAuditLog in authController.js:101 never sets the top-level ipAddress field. |

**Steps**

1. Admin creates a user, then edits them to add a role.
2. Read the auditlogs CREATE_USER and UPDATE_USER entries.

**Expected:** Each line has who, what, when and IP; role changes keep the roles before and after.

**Actual:** ipAddress is missing on both lines. UPDATE_USER details.changes has only the new values (roles [employee, manager]), with no previous roles.

**Evidence:** [13-audit-lines-after-edit.json](../../.local/browser-qa/sit/evidence/YDESK-FN-09-001/13-audit-lines-after-edit.json), [02-audit-lines.json](../../.local/browser-qa/sit/evidence/YDESK-FN-09-007/02-audit-lines.json)

### YD-BUG-029 — Saving a daily plan/blocker writes no audit line

| | |
|---|---|
| **Severity** | Low |
| **Test case** | YDESK-FN-09-007 |
| **Found by** | sitH (sitH-4) |
| **Likely cause** | backend/controllers/worklogMyController.js:126-141 (saveStatus has no audit call) |

**Steps**

1. As an employee, PUT /api/worklog/status with next and blocker (the plan and blocker on the Timesheet screen).
2. Search auditlogs for that user and time.

**Expected:** An audit line (person, action, resource, time) without the private text.

**Actual:** No audit line is written. Only the RESOLVE_BLOCKER action is audited.

**Evidence:** [02-audit-lines.json](../../.local/browser-qa/sit/evidence/YDESK-FN-09-007/02-audit-lines.json), [03-results.json](../../.local/browser-qa/sit/evidence/YDESK-FN-09-007/03-results.json)

### YD-BUG-030 — Leave decision notes (free text) are copied into the audit trail

| | |
|---|---|
| **Severity** | Low |
| **Test case** | YDESK-FN-09-007 |
| **Found by** | sitH (sitH-5) |
| **Likely cause** | backend/controllers/leaveController.js:423-431 (notes and rejectionReason in audit details) |

**Steps**

1. Employee submits leave.
2. Manager approves with a note containing ZZ-PRIVATE-TEST-123.
3. Search auditlogs for the phrase.

**Expected:** The unique phrase appears nowhere in the audit.

**Actual:** LEAVE_MANAGER_APPROVE details.notes contains 'Approved ZZ-PRIVATE-TEST-123 note' (rejectionReason is stored the same way). The leave reason itself is not copied.

**Evidence:** [04-leave-decision-audit.json](../../.local/browser-qa/sit/evidence/YDESK-FN-09-007/04-leave-decision-audit.json)

### YD-BUG-031 — Leave dashboard opens on the browser's month and year, not India's

| | |
|---|---|
| **Severity** | Low |
| **Test case** | YDESK-NF-11-003 |
| **Found by** | sitI (sitI-2) |
| **Likely cause** | frontend/src/app/components/EmployeeLeaveDashboard.tsx:30-31 (new Date().getFullYear()/getMonth() in browser time; the timesheet uses istToday()) |

**Steps**

1. Use a browser in America/Los_Angeles at 00:30 IST on 1 Jan 2027 (31 Dec 11:00 LA).
2. Sign in as an employee and open /leave-dashboard.

**Expected:** The calendar opens on January 2027 (the India month), as it does in Asia/Kolkata.

**Actual:** It opens on December 2026; the stats read 'Requests (Dec 2026)' and the year is 2026. In Asia/Kolkata the same moment opens January 2027.

**Evidence:** [30-leave-default-month-1Jan0030IST-Los_Angeles.png](../../.local/browser-qa/sit/evidence/YDESK-NF-11-003/30-leave-default-month-1Jan0030IST-Los_Angeles.png), [30-leave-default-month-1Jan0030IST-Kolkata.png](../../.local/browser-qa/sit/evidence/YDESK-NF-11-003/30-leave-default-month-1Jan0030IST-Kolkata.png), [31-month-boundary.json](../../.local/browser-qa/sit/evidence/YDESK-NF-11-003/31-month-boundary.json)

### YD-BUG-032 — Leave and claim forms show a vague error when the network is lost

| | |
|---|---|
| **Severity** | Low |
| **Test case** | YDESK-NF-11-004 |
| **Found by** | sitI (sitI-3) |
| **Likely cause** | frontend/src/app/components/LeaveForm.tsx:127 and frontend/src/app/components/ImprovedClaimForm.tsx:521 (generic fallback messages; a network failure is not told apart from other errors) |

**Steps**

1. As an employee, fill /submit-leave (or /submit-claim).
2. Turn the network off.
3. Click 'Send request for approval' (or 'Submit for approval').

**Expected:** A clear message that the request could not reach the server (like the timesheet's 'Could not save the entry. Check your connection and try again.'), and the typed values are kept.

**Actual:** The values are kept, but the leave form says only 'An error occurred while submitting the form' and the claim form says only 'Failed to submit claim'. Neither tells the user the connection failed or that it is safe to retry.

**Evidence:** [07-leave-offline.png](../../.local/browser-qa/sit/evidence/YDESK-NF-11-004/07-leave-offline.png), [11-claim-offline.png](../../.local/browser-qa/sit/evidence/YDESK-NF-11-004/11-claim-offline.png), [03-ts-offline-save.png](../../.local/browser-qa/sit/evidence/YDESK-NF-11-004/03-ts-offline-save.png)

## Test cases that need updating

These are differences between the workbook and the documented design, not app bugs.

- **YDESK-FN-01-001:** Not in build (PR #32): the HR menu here is Leave approvals, Team and Insights; the table's People, Holidays, Clients & projects, Projects, Timesheets and Team reports come with PR #32. The Manager menu also has 'Team', and 'Projects' appears only for someone who manages a project (sita.mgr manages none, so no Projects link). This is by design (TopNav.tsx:23-26). Test case needs update: the Manager role table should include Team and say that Projects is conditional. Opening /leave-approvals from My workspace switches to Manager, which is reasonable because it is not a My-workspace page.
- **YDESK-FN-01-002:** Not in build (PR #32): error code AUTH-004; HR refused for Team/Insights (in master HR has both in the menu and the APIs answer 200, as designed: worklogAccess.js TEAM_ROLES/COMPANY_ROLES include hr); HR allowed to export (master exporters = finance_manager, admin). Blocked (environment): reaching another person's claim FILE by id needs S3 (no file can be uploaded). The keys are random UUIDs (services/storage.js:47) and the files route is commented out (claimRoutes.js:1649). Minor: deleting another person's entry by id says 'This entry was already deleted elsewhere' (404), which is safe but misleading.
- **YDESK-FN-02-001:** Hours are shown with up to two decimals (4, 2.5, 7.75), not padded to '4.00'.
- **YDESK-FN-02-002:** Rounding: 1.255 is stored as 1.25 (Math.round(x*100)/100 on a float; true half-up would give 1.26). Error code TS-002 and the wording 'An entry cannot be made for a future date' are Not in build (PR #32); this build says 'Future dates are not allowed'. Wording on the screen differs from the API (sitB-4, cosmetic). The screen has no Add entry button on future days.
- **YDESK-FN-02-003:** The 24 h limit is never exceeded and no half-saved entry remains. Error code TS-001 is Not in build (PR #32). Uploads (listed in the description) are not part of these steps and were not tested here.
- **YDESK-FN-02-004:** Test case needs update: it says 'As HR, retire P1', but only Admin can edit projects in this build (HR PATCH /projects returns 403 'Insufficient permissions'); I retired the project as Admin. HR managing data is in PR #32. Error code TS-003 is Not in build (PR #32). I used SIT-B P6/A6 for the retire step so that P1 stays usable. Project access was set through the API (/worklog/admin/assignments), the same thing the 'Project access' tab in Timesheet admin calls.
- **YDESK-FN-02-005:** Error codes TS-004 and TS-006 are Not in build (PR #32); this build uses VERSION_CONFLICT, ENTRY_EXISTS and ENTRY_DELETED. 'Replace it' in the duplicate dialog replaces only after an explicit click, so it is not silent. Minor: PATCH on a deleted entry returns the API text 'Entry not found' (code ENTRY_DELETED), while the screen shows 'deleted elsewhere'.
- **YDESK-FN-02-006:** Part B (7-day edit window, TS-007, greyed closed days) needs the Timesheet admin setting changed and is covered by tester sitD; not run by sitB. Error code TS-007 is Not in build (PR #32). Minor: history dates have no year ('1 Jan' for an entry dated 2020-01-01).
- **YDESK-FN-03-001:** Step 3 (typing bad values in Excel) was checked by reading the data-validation rules in the file, not in Excel itself (Excel is not available here). The Lists sheet shows ALL active projects, including ones limited to other people (e.g. 'SIT-C Restricted', 'SIT-I Proj Restricted'). See sitC-1. The checks only cover rows 2-501.
- **YDESK-FN-03-002:** The message for a repeat upload is 'Same as saved' per row, with a disabled 'Nothing new to save' button. Please confirm with Dev. The test files are in evidence/sitC-files/.
- **YDESK-FN-03-003:** Test case needs update: all row problems are listed at once, not one by one (this is better). There is no code TS-005 (error codes are Not in build, PR #32). The 501-row wording differs from the case ('Send at most 500 rows at a time' is the quick-entry-sheet wording). A Word file renamed .xlsx gets 'The file has no sheets.' rather than 'not an Excel file'. It is still refused, but the wording is a little confusing. Part C is Blocked (environment/settings ownership). Code reading shows the import ignores those rules: see sitC-3.
- **YDESK-FN-03-004:** The error was put on the 4th typed row (screen row 5) to show that row numbers follow the screen position. The quick-entry sheet has the same restricted-project gap as the upload (sitC-1).
- **YDESK-FN-04-001:** Test case needs update: there is one blocker per day (a single text field), so the two blockers went on two days. The employee screen has no 'resolve' button; resolving is done by the manager on Team (the API also lets the employee resolve their own). The audit-log screen/API was not found (/api/admin/audit-logs is 404). Code shows saving a plan writes no audit line, and RESOLVE_BLOCKER records only the date, so descriptions are not copied into logs.
- **YDESK-FN-04-002:** The pins are not moved to the top of the Add entry project list (it is grouped by category). They appear as quick-fill shortcuts instead. Test case may need update ('appear first'). Copy takes the most recent logged day in the previous 14 days, not strictly the previous working day.
- **YDESK-FN-04-003:** Expiry was simulated by setting openUntil on this one request only (sitd.emp1, 9 Dec) in the in-memory test database. Settings window lasted about 34 s and was restored.
- **YDESK-FN-04-004:** Error code TS-007: Not in build (PR #32). The message text matches. Settings window lasted about 34 s and was restored.
- **YDESK-FN-05-001:** The public-holiday part was not covered: there is no past holiday in this database, and adding one is a global change. The month card shows only month and per-project totals; per-day totals and away days are on the week view. Test case may need update ('monthly summary ... per day').
- **YDESK-FN-05-002:** HR is refused on Timesheets, the employee sheet and export (UI /unauthorized, API 403). The test case expects HR to see everyone, but docs/UI-AND-ROLE-FLOWS.md:13 says 'HR is not yet a timesheet viewer' (the HR timesheet extract is a follow-up). Marked as Not in build / test case needs update, not as a bug. I could not test 'missing names stay blank cells' because no entries without a name exist (0 blank names in every file).
- **YDESK-FN-05-003:** Test case needs update: Team reports shows one day at a time, with no week range and no filter by person or project. The only filter is 'Only people who have not reported', and a 20-per-page pager means nothing is cut off. HR is refused on Team reports (page roles: manager, admin, finance).
- **YDESK-FN-05-004:** With no email on this copy, I could not test sending one reminder for real or the 'no automatic emails' rule (Blocked (environment) for that sub-step). The screen does give a clear message. sitE-1 is a small Workload side observation.
- **YDESK-FN-05-005:** Test case needs update (matches docs): HR CAN open Insights. docs/TIMESHEET.md gives Insights to 'Executive, administrator', and COMPANY_ROLES = hr, admin. On Project progress HR sees no projects ('You are not managing any project yet'), which matches the code (SEE_ALL = admin, finance_manager) and docs/UI-AND-ROLE-FLOWS.md (HR is not a timesheet viewer yet), not the test case's 'HR sees all'. Note: the 'By project' chart shows the top 10 and folds the rest into 'N more', so a small project can drop out of view when there are many projects.
- **YDESK-FN-05-006:** In this build HR cannot open Timesheets (refused, as documented), so I did step 3 as Finance Manager (the documented timesheet viewer). After the delete, the employee monthly card says 'Nothing logged this month.' and has no Download Excel button, so there was no empty export to check.
- **YDESK-FN-06-001:** The request form has no half-day control: half-day requests can only be made through the API (isFullDay:false), so half-day steps were run through the API. Test case needs update (or this is a feature gap).
- **YDESK-FN-06-002:** Invalid half-day edit done through the API because the form has no half-day control.
- **YDESK-FN-06-003:** Error code LV-001 is Not in build (PR #32). The build returns 403 'You are not authorized to approve this leave request' for an already-decided request. 6 Jan 2027 is the seed 'Demo holiday', so the timesheet shows Holiday on 6 Jan and Leave on 7 Jan.
- **YDESK-FN-06-004:** LV-002 code and its wording are Not in build (PR #32). This build returns the generic 403 'You are not authorized to approve this leave request'.
- **YDESK-FN-06-005:** The 25th request on 20 Jan belongs to another tester (SIT-I). Screens never show reasons on the calendar, so the privacy check was done through /api/leaves/by-date-range.
- **YDESK-FN-06-006:** Holiday management by HR is Not in build (PR #32), so holidays were managed as Admin. All SIT-F holidays were deleted afterwards. 'Return to tab' was simulated with visibilitychange/focus events. The code has no refetchOnFocus anywhere, which agrees with the result.
- **YDESK-FN-06-007:** Fresh accounts are counted only from the day they were created, and today counts only once something is logged. So the check used today plus a 1 h admin correction for each SIT-F TS user; without an entry all showed 0 expected days and none missing. Expected hours were already 8. The 'Count missing days from' (trackingFrom) step was NOT run because it is a global setting not assigned to me. The same rule for the join date was seen working: days before an account was created were not counted (worklogCalendar.js:48-52). The optional holiday was deleted afterwards.
- **YDESK-FN-07-001:** Receipt steps (attach PDF/JPG, attachments listed against lines) Blocked (environment): no S3. The policy has no exchange rates by default, so the server uses live rates; the form estimate was 14,341.28 against 14,341.67 saved. When the policy has its own rates the form ignores them (see sitG-4, found in FN-09-004).
- **YDESK-FN-07-002:** Valid test claims were deleted afterwards. The "line without required receipt" rule (hard/soft) was tested in FN-09-004 (default policy requires no documents). Uploading a receipt that meets the rule is Blocked (environment): no S3.
- **YDESK-FN-07-003:** Add/remove attachments Blocked (environment): no S3. There is no separate "Approved" status in the finance-only flow (submitted -> finance_approved -> paid), so the Approved status was not tested. Finance/admin can still edit a finance_approved claim (it goes back to submitted); this looks deliberate (finance override).
- **YDESK-FN-07-004:** Error code CLM-001 is not returned; errors are plain messages. Error codes belong to PR #32: Not in build (PR #32) for the code only. Reviewing attachments is Blocked (environment). Small UI typo in the reject toast (sitG-5).
- **YDESK-FN-07-005:** Access to E2's file URL is Blocked (environment): no receipts can be stored without S3. Also, the GET /claims/files/:key route is commented out, so "Access denied to this file" cannot be reached in this build. Statistics by category do not exist (status only), so the test case needs an update for that part.
- **YDESK-FN-08-001:** B1 (a valid attachment stored privately and downloadable only by the owner or a handler) is Blocked (environment): there is no S3 on this copy. Downloading another person's attachment returns 'Feedback not found' (see 08-003). The success toast reads 'Feedback <id> submitted' rather than exactly 'Feedback submitted'; the API message is 'Feedback submitted'.
- **YDESK-FN-08-002:** Handlers are sith.hnd1 and sith.hnd2. There is no API or screen to grant feedback access, so I set grievanceAccess=handler on these two test accounts directly in the in-memory database.
- **YDESK-FN-08-003:** The summary user is sith.sum, given grievanceAccess=summary directly in the database because there is no API or UI to grant it. Admin and finance_manager are handlers in the seed data, so the 'Admin without access' check was done with HR and manager. A detail the user may not see returns 404 'Feedback not found' rather than 'Insufficient permissions', which is fine for privacy.
- **YDESK-FN-09-001:** Not in build (PR #32): HR onboarding, USR-001 code, and search and status/role filters on the People screen (no search box in this build). The API filters role and status return uncapped lists (103 users, 13 managers). The edit form has no 'team' field; the manager is chosen on the project instead. Test case needs update for this build.
- **YDESK-FN-09-002:** Not in build (PR #32): HR managing people (the People page, the hidden Admin tick box and actions on admin rows). Audit trail: DEACTIVATE_USER/UPDATE_USER are written in code (userController.js:211,240), but no screen or API shows USER audit rows (the worklog history endpoint only lists timesheet resources), so this could not be checked in the app. /timesheets/employee/:id gives 404 'Employee not found' for an inactive person; the entries are still there via /worklog/admin/entries.
- **YDESK-FN-09-003:** Not in build (PR #32): HR creating, changing or restoring master data. In this build HR gets 403 and cannot list inactive items. Team members on the project form do not limit who can use it; restriction is a separate admin assignment (/worklog/admin/assignments). The open-project check by a non-member was not cleanly captured because the restriction from an earlier run was already in place. The project was reactivated afterwards for 09-007.
- **YDESK-FN-09-004:** The Admin Policy screen has no way to add or disable categories, set exchange rates, or view version history; these were done through the API (sitG-3). Restore: a new version "v1.0" was saved with the original values (11 default categories, requiredDocuments {default: []}, missingDocuments hard, no categoryDefinitions or exchange rates); see 07-policy-after-restore.json. History now also shows the sitG-v2 and UI versions (versions cannot be deleted). Note: for ~1 minute, flights required airline_invoice (hard) and "Advances & Reconciliations" was disabled for all testers.
- **YDESK-FN-09-005:** The reminder email itself is Blocked (environment), because there is no email on this copy. 'Exempt role HR' is already the default, so manager was added as an extra exempt role to show the effect. The admin's own test entry (21 Nov) was deleted afterwards. Final settings were verified identical to the originals via GET /api/worklog/admin/settings.
- **YDESK-FN-09-006:** The whole case depends on PR #32 (error codes, managed wording, error events).
- **YDESK-FN-09-007:** Error events are not in the build (PR #32; no collection). I could not read the server logs: backend output goes to the running process console, not a file. By reading the code, the timesheet handlers log only error.message. The phrase was found only where it belongs: dailystatuses and leaves (plus the approval note in auditlogs).
- **YDESK-E2E-10-001:** Step 1 (HR onboards the joiner) is Not in build (PR #32): HR gets /unauthorized on /admin/users and 403 on POST /users, so Admin onboarded instead. In step 5, HR cannot export timesheets in this build (403; /timesheet/overview -> /unauthorized; exporters are finance_manager and admin). Admin made the export, so the test case needs an update or this is PR #32 scope. The joiner e-mail used was sitg.joiner@example.test (tester prefix) instead of test.joiner@.
- **YDESK-E2E-10-002:** Test case needs update: HR has no timesheet export in this build. The menu has no Timesheets entry and GET /api/timesheets/export returns 403 for hr; exporters are finance_manager and admin only. Admin's export was compared with Finance's instead. sitd.* accounts had createdAt backdated to 1 Nov in the test database so that past days count. The export includes entries whatever their weekly approval status. Settings window lasted about 52 s and was restored.
- **YDESK-E2E-10-003:** Not in build (PR #32): HR People screen (Access Denied in master) and error codes LV-002/CLM-001 (refusals are plain 403 'You are not authorized to approve this leave request' / 'Insufficient permissions'). Observation for the product owner: a person who is both Manager and HR can approve their own team member's leave at both steps alone (tm2 WFH: step 1 and then final by sita.multi, both 200). The code says this is intended ('Holding both roles gives both'), but it bypasses the two-person check. The HR workspace button worked here because the person was on /team; see sitA-1 for when it fails.
- **YDESK-NF-11-001:** Tested in Chrome only (playwright channel chrome). Edge and a third browser were not run. 200% zoom was simulated as a 640x360 viewport at deviceScaleFactor 2. The quick entry sheet scrolls sideways inside its own table at 320 px, which is acceptable. The first crawl of the admin and finance accounts landed on /login because the sign-in redirect was slow under shared load; I reran them (crawl-admin.json, crawl-finance_manager.json).
- **YDESK-NF-11-002:** The volume is smaller than the case asks for (100 employees and about 20,000 rows were not seeded on the shared database): about 103 people, about 1,900 rows across 366 days, 120 leave requests and 132 claims in total. The Employee and Finance claim screens load at most 1,000 claims (pageParams caps limit at 1000 in claimController.js:29) and then search and filter in the browser. Above 1,000 claims, the search would miss claims. That is a latent cap and was not reached here. Load-time target to be agreed with the TL.
- **YDESK-NF-11-003:** The server clock could not be changed on the shared copy. Only the browser clock was faked (Playwright clock), so the server-side 00:30 and 23:30 IST boundaries were not exercised live. Minor: the claim form's 'Add advance' default date uses new Date().toISOString() (a UTC day) in ImprovedClaimForm.tsx, which is the previous day between 00:00 and 05:30 IST.
- **YDESK-NF-11-004:** Reload in the middle of a form discards the unsaved input; it has no draft or 'leave page?' warning. The case does not require one. The first claim attempt picked 'Airfare – Domestic' and was correctly refused with 'GST is required for flights'.
- **YDESK-IN-12-001:** Test case needs update: the timesheet tools live in backend/mcp (served at /mcp, OAuth or Bearer), not in the mcp-server/ folder, which is the older claims-only stdio server and has no timesheet tools. Setup note: a project's 'Team members' (Project.memberIds) do not limit who may log time. Only Timesheet admin → Project access (/worklog/admin/assignments) does. My first run therefore saved one entry on a project that only lists E2 as a member. I deleted that entry, set Project access, and the retest was refused correctly. This matches the code's design; it could be confusing to admins.
- **YDESK-IN-12-002:** The export part works. Whether the Duration wording ('6h 00m') matches the real Jibble file could not be confirmed without a Jibble sample. Nothing was written to Jibble.

## Test data left on the local copy

Each tester used its own made-up accounts and projects (`sitA`–`sitI` prefixes, all `@example.test`). Global settings (Timesheet admin, claim policy) were restored to their originals. The local copy is in-memory and is wiped when stopped.

## Re-test after fixes

**Build:** branch `fix/sit-bugs` · **Where:** fresh local copy, same made-up data · **Evidence:** `.local/browser-qa/sit/retest/<id>/`

- **Original bugs:** 32 of 32 confirmed fixed in the browser.
- **New bugs:** the re-test found 5 new ones (4 caused or exposed by the fixes, 1 old wording issue). All are fixed and confirmed.
- **Test cases re-run:** 42 (every case touched by a fix): 42 Pass. The other 11 cases were not affected by the fixes and keep their first-run result.
- **Automated tests:** backend 819 tests, 0 failures (`sitFixes-timesheet.test.js`, `sitFixes-leave.test.js`, `sitFixes-claims.test.js`, `sitFixes-people.test.js`, `categoryMasterSync.test.js` added). Frontend type-check, lint and build pass.

### Bug verdicts

| Bug | Title | Verdict | Re-test result | Evidence |
|---|---|---|---|---|
| YD-BUG-001 | A deactivated person cannot be activated again (no Activate action or API) | ✅ Fixed | Admin deactivated rtp.deact in People: the row shows Inactive and now offers 'Activate User' instead of 'Deactivate User'. Their old token got 401, refresh sent them to /login, and signing in got 401. The new Status filter (Inactive) lists them. Activate showed a confirmation and then 'RT-P Deact can sign in again'. The row is Active again, they sign in (200, UI lands on /employee), and their timesheet entry and leave are still there. API: HR gets 403 on /activate, an unknown id gets 404, an already active person gets 200 'User is already active', and an Admin activating their own account gets 400. DEACTIVATE_USER and ACTIVATE_USER both have audit lines. No regression: deactivate still works and ends sessions. | [folder](../../.local/browser-qa/sit/retest/YD-BUG-001/) |
| YD-BUG-002 | Excel upload and quick-entry sheet let an employee log time on a project limited to other people | ✅ Fixed | As rtt.emp2 (not on 'rtT Restricted', limited to rtt.emp6): add form 400 'That project is not assigned to you'; quick-entry sheet 422 'Row 1: Project "rtT Restricted" is not assigned to you'; Excel upload in the UI (Check file) lists 'Row 2: Project "rtT Restricted" is not assigned to you', 'Nothing was saved', no Save button; the API save also returns 422; 0 entries stored. The emp2 template's Lists sheet leaves the project out; emp6's includes it. Regression: the member (emp6) saved through both the sheet and the upload (200). | [folder](../../.local/browser-qa/sit/retest/YD-BUG-002/) |
| YD-BUG-003 | Excel upload / quick-entry sheet do not check submitted or approved weeks or the admin edit window (confirmed for the edit window) | ✅ Fixed | With edit window 7 days, a row on 9 Dec is refused by the form (400), the sheet (422) and the Excel upload (422, and in the UI 'Row 2: Entries can only be added or changed for the last 7 days', Nothing was saved); 0 stored; a sheet row on 28 Dec still saves. With weekly approval ON and the week of 21 Dec submitted, the sheet and upload are refused with 'This week is waiting for approval…'; after the manager approved, the sheet and form are refused with 'This week is approved and can no longer be changed…'; an open week still saves. Settings: original {expectedDailyHours 8, workingDays 1-6, editWindowDays null, reminder on 18:30, trackingFrom null, exemptRoles [hr], weeklyApproval false} restored, and GET /api/worklog/admin/settings matched exactly (twice). | [folder](../../.local/browser-qa/sit/retest/YD-BUG-003/) |
| YD-BUG-004 | Leave Review dialog keeps the previous decision and rejection reason, so the next request can be rejected by mistake | ✅ Fixed | Manager rejected req1 with reason A, then opened Review on req2: Approve selected, notes empty, no rejection-reason field. req2 saved as Approved by Manager. The dialog also opens fresh after typing a rejection and pressing Escape. The stored records are correct: req1 rejected with reason A, req2 and req3 approved by the Manager. | [folder](../../.local/browser-qa/sit/retest/YD-BUG-004/) |
| YD-BUG-005 | Editing a claim in two tabs: the second save silently overwrites the first (no "Claim changed while editing" conflict) | ✅ Fixed | I opened the same claim in two edit tabs. Tab 1 saved 1600 ("Claim updated successfully!"). Tab 2 (amount 1700) got HTTP 409 VERSION_CONFLICT with the toast "This claim was changed while you were editing. Reload it to see the latest version, then make your change again." The stored value stayed 1600. After a reload, tab 2 saved 1700. A PATCH through the API with a stale updatedAt is also refused with 409. Regression check passed: a normal single edit still saves. Note: after the 409, tab 2's amount field already showed 1600 (the refetched data), so the value the person typed (1700) is gone from the form. | [folder](../../.local/browser-qa/sit/retest/YD-BUG-005/) |
| YD-BUG-006 | HR workspace button opens the Manager menu for a person who is both Manager and HR | ✅ Fixed | rtp.mhf (Employee+Manager+HR+Finance) clicked HR from Finance, Manager and My workspace, 3 rounds each. In 9 of 9 tries HR was highlighted on /leave-approvals with the HR menu (Leave approvals \| Team \| Insights). No regression: clicking Manager afterwards still opens /manager with the Manager menu. | [folder](../../.local/browser-qa/sit/retest/YD-BUG-006/) |
| YD-BUG-007 | Adding the Manager role in Edit user fails with 'Manager level must be 1 or 2' although Level 1 is shown | ✅ Fixed | Edit user on rtp.nolvl (no manager level), tick Manager: the dropdown shows Level 1 and Update User saved it ('User updated successfully!', roles [employee, manager], supervisorLevel 1). The original steps (remove Manager from rtp.role, then add it back) also saved with Level 1 and no error. The person got access back (200 on /leaves/pending, Manager button back). No regression: picking Level 2 saves 2. | [folder](../../.local/browser-qa/sit/retest/YD-BUG-007/) |
| YD-BUG-008 | Two saves at the same moment on a nearly full day are BOTH refused (neither is kept) | ✅ Fixed | 5 rounds of two 3 h POSTs at the same moment on a 20 h day: every round gives 201 + 409, and the day ends at 23 h (2 entries). Two edits at the same moment (1→3 h each on a 22 h day) give 200 + 409, and the day ends at 24 h. | [folder](../../.local/browser-qa/sit/retest/YD-BUG-008/) |
| YD-BUG-009 | Copy last day leaves a partial copy when the day would go over 24 hours | ✅ Fixed | rtt.emp5: 21 Dec 3+3 h, 24 Dec 20 h. Copy last day on 24 Dec in the UI: 400. The screen says 'Nothing was copied. Together this day would have 26 hours (it already has 20); a day cannot have more than 24 hours.' and 24 Dec stays 20 h only. Regression: copying onto the empty 22 Dec copies both entries (created 2), and copying again creates nothing ('the same work is already logged'). | [folder](../../.local/browser-qa/sit/retest/YD-BUG-009/) |
| YD-BUG-010 | HR can read every employee's private leave reason | ✅ Fixed | /leaves/by-date-range: the owner, their manager and Admin see the reason. HR (rtl.hr and seed hr@), another employee and an unrelated manager get it hidden. /leaves/today: the reason is hidden from HR, employee and manager, and shown to the owner and Admin. Design note: once the Manager approves, HR becomes the decider and then sees the reason, on screen and through the API (deliberate in the fix). | [folder](../../.local/browser-qa/sit/retest/YD-BUG-010/) |
| YD-BUG-011 | Open screens do not refresh holidays when the person returns to the tab | ✅ Fixed | Employee timesheet and leave calendar left open in a tab. Admin added 'RT-L Holiday' on 31 Dec, moved it to 1 Jan, then deleted it. Each time, returning to the tab (visibilitychange/focus) updated both screens without a reload: Thu 31 Holiday and 0 h of 40 h; then Fri 1 Holiday; then gone, back to 48 h. The calendar cell read 'RT-L Holiday' after the add. | [folder](../../.local/browser-qa/sit/retest/YD-BUG-011/) |
| YD-BUG-012 | Bulk leave upload: one bad row blocks the whole file, and partial success is not reported | ✅ Fixed | A bad row no longer blocks the file. The original 8-row CSV (5 valid, missing email, unknown employee, bad type) created the 5 valid rows, and the API reports per-row results with row numbers. When nothing is created, the dialog shows '0 created, 8 failed. Nothing was created.' with each failed row listed. But when at least one row IS created, LeaveAnalyticsDashboard's onUploadComplete runs window.location.reload(). The page reloads at once and opens on 'Pending approvals', so the 'N created, M failed' summary and the failed-row list are never seen (the same as the original complaint for mixed files). See new bug rtL-N1. First re-test: Partly fixed. Finished afterwards (NEW-rtL-N1): As admin, I opened Leave approvals > Organisation analytics > Bulk Upload Leave Data and uploaded a CSV with 5 valid rows (rtz.d1-d5, WFH 30 Dec) and 3 bad rows. The dialog stayed open with '5 created, 3 failed. The created records are saved; fix the rows below and upload them again.' Under 'Not created:' it lists Row 7 (rtz.nobody): Employee not found or inactive; Row 8 (rtz.d1): Start date cannot be after end date; Row 9 (rtz.d2): Unknown leave type "Sabbatical". There were 0 page reloads and 0 navigations. After the POST, the page fetched GET /leaves/analytics, /leaves/today and /leaves/by-date-range again, so analytics refreshed in place, and the analytics API response changed. After Close, the page was still on Leave Analytics. Each rtz.d1-d5 account has one approved leave on 2026-12-30. | [folder](../../.local/browser-qa/sit/retest/YD-BUG-012/) |
| YD-BUG-013 | Finance "Export" ignores the employee, date and search filters shown on screen | ✅ Fixed | Finance list filtered to Employee = RT-C Emp One showed 4 rows. "Export all" gave 4 rows, all for that employee. With the date range set to today as well: 4 on screen and 4 exported. Search "RT-C Emp Two": 2 on screen, 2 exported. With no filter: 7 on screen = 7 exported = API total. A bad date in the API (startDate=29-12-2026) gives 400 "Dates must be YYYY-MM-DD". | [folder](../../.local/browser-qa/sit/retest/YD-BUG-013/) |
| YD-BUG-014 | Feedback status change from a stale screen is accepted silently (no concurrency check against what the handler saw) | ✅ Fixed | Handler 2 opened a Submitted item, handler 1 moved it to Under review, then handler 2 picked Closed with a note on the stale screen. The move was refused with 'This feedback was just updated by someone else. Reload it and try again.' and the item stayed Under review. After a reload, handler 2's close was accepted ('Marked closed'). Two parallel API moves (resolve and close) from Submitted now give one 200 and one 409 (history submitted→resolved only). An API move with an out-of-date expectedStatus gets 409 with currentStatus. Note: an API caller that sends no expectedStatus is still checked only against the status the server has just read (the UI always sends it). | [folder](../../.local/browser-qa/sit/retest/YD-BUG-014/) |
| YD-BUG-015 | Team reports page overflows sideways at 320 px; entry notes squeezed out of the card | ✅ Fixed | Team reports at 320x640 (manager and finance_manager, a day with 14-16 entry rows including a long note): 0 px horizontal overflow, 0 entry rows past the card edge, the notes wrap on their own full-width line, and the date arrows sit on the same line as the date. 375 and 1280 are also fine. | [folder](../../.local/browser-qa/sit/retest/YD-BUG-015/) |
| YD-BUG-016 | Chosen workspace is lost when a shared page or a claim detail is reloaded or opened by address | ✅ Fixed | As rtp.mhf: HR → Leave approvals → F5 stays HR. Finance → Projects → F5 stays Finance. A claim detail typed into the address bar while in Finance stays Finance, and also after F5. Pages not owned by the current workspace still switch correctly: /manager typed from Finance switches to Manager, and /leave-approvals typed from Finance (Finance doesn't own it) goes to Manager. A new sign-in in a fresh browser starts at the landing workspace (Finance). | [folder](../../.local/browser-qa/sit/retest/YD-BUG-016/) |
| YD-BUG-017 | An entry on a retired project can be moved to another day | ✅ Fixed | After 'rtT Retire' was retired, moving its 23 Dec entry to 22 Dec gives 400 'That project is no longer active' (the entry stays on 23 Dec). Editing hours and description on the same day still works (200), and a new entry on it is refused. | [folder](../../.local/browser-qa/sit/retest/YD-BUG-017/) |
| YD-BUG-018 | Timesheet history does not show which field changed, the previous value, or the activity | ✅ Fixed | History (API and Admin > Timesheet admin > History) now shows the changed fields with before → after values, including the activity: 'Changed: project: C-P-Portal → Nifo Platform, activity: Development → Design' and '24 Dec · C-P-Portal · Development · 4 h → 24 Dec · Nifo Platform · Design · 4 h'; an hours edit shows changed ['hours'] 3→4. The description text is never shown (it is only named as a field). | [folder](../../.local/browser-qa/sit/retest/YD-BUG-018/) |
| YD-BUG-019 | Screen messages differ from the server/spec wording for a blank description and hours over 24 | ✅ Fixed | The UI on add and on edit now says 'A work description is required' for a blank or spaces-only description, and 'Hours cannot be more than 24' for 25 h, the same as the API. | [folder](../../.local/browser-qa/sit/retest/YD-BUG-019/) |
| YD-BUG-020 | Workload marks a person 'Low' for logging part of today, but 'Not expected' for logging nothing today | ✅ Fixed | The original symptom is gone: rtt.emp6 (joined today) with 3.5 h today shows '3.5 of 0 h · Not expected' (load none), the same as with no entry. But today's hours still count in 'hours' while today's expected hours are now dropped, so anyone who logs a normal day today is flagged High: Kiran, Vikram and Zoya (8 h Mon + 8 h Tue) show 16 of 8 h · high (see new bug rtT-N1). First re-test: Partly fixed. Finished afterwards (NEW-WORKLOAD): I opened Team > Workload as manager@ on Tue 29 Dec. Kiran, Vikram and Zoya (8 h Mon and 8 h today) show '16 of 16 h' Normal, and RT-Z Emp Two (8 h today) shows '8 of 8 h' Normal. RT-Z Emp One logged 3.5 h today. That row shows '0 of 0 h' with '+3.5 h today so far' underneath, and the API returns expectedHours 0, hoursSoFar 0 and todayPending 3.5. Load is 'Not expected' because the account joined today, so it has no complete expected day. Asha is still 'High' at 20 of 16 h (10 h logged on each day, 125%), which is correct. Timesheet admin > Compliance (last 30 days) shows Asha 24 of 26 (92%) and Kiran 25 of 26 (96%), so seed people have expected days above 0. New rtz accounts show 0 of 0 because they only count from their join date. | [folder](../../.local/browser-qa/sit/retest/YD-BUG-020/) |
| YD-BUG-021 | HR/final approver cannot see requests still waiting for the Manager | ✅ Fixed | HR's Leave approvals screen now has 'Waiting for the Manager (n)' listing rtl.emp1's 4 new requests (badge 'Waiting for the Manager', no Review button, reason hidden in the API). An early HR approve through the API is still refused (403). After the Manager approved, the request moved to HR's decide list. | [folder](../../.local/browser-qa/sit/retest/YD-BUG-021/) |
| YD-BUG-022 | Approvers cannot see the rejection reason after a decision | ✅ Fixed | The 'Recently decided' section on Leave approvals shows the rejection reason to the Manager and to HR, for a Manager rejection ('RT-L reason A …') and for an HR rejection ('RT-L HR reject: no cover'). /leaves/by-date-range returns rejectionReason to the manager, and hides it (and the reason) from another employee. An unrelated manager's decided list does not include the request. | [folder](../../.local/browser-qa/sit/retest/YD-BUG-022/) |
| YD-BUG-023 | Bulk upload creates duplicate/overlapping approved leave | ✅ Fixed | Through the API, posting the same row twice gives a second result of '0 successful, 1 failed: This person already has a pending or approved request for some of these days', and the person has 1 leave, not 2. A 3-day range over an existing day is also refused, while two Permissions on one day are still allowed (as for normal requests). On screen, uploading the same CSV again gives '0 created, 8 failed', with rows 2–6 refused as overlapping. No duplicates were created. | [folder](../../.local/browser-qa/sit/retest/YD-BUG-023/) |
| YD-BUG-024 | Permission without hours says 'between 1 and 24' while 0.5 is accepted | ✅ Fixed | API: Permission without hours → 400 'Hours must be between 0.5 and 24 for Permission type' (create and update). 0.4 and 25 refused, 0.5 and 24 accepted. Screen: 0.4 and 25 show 'For part of a workday, enter between 0.5 and 24 hours.' and are not sent; 0.5 is submitted. | [folder](../../.local/browser-qa/sit/retest/YD-BUG-024/) |
| YD-BUG-025 | Admin Policy screen cannot add or disable categories, set exchange rates, or show version history | ✅ Fixed | The Admin > Policy screen now has three new sections: Expense categories (Disable/Enable buttons, plus a form to add a category with subcategories), Exchange rates (USD and EUR) and Version history (saved on, saved by, version, with an "In use" marker). Through the UI I added "RT-C Test Category" (RT-C Widget, RT-C Gadget), disabled "Advances & Reconciliations", set USD 90 and EUR 100, and saved ("Policy saved"). History went from 1 row to 2, then to 3 after I re-enabled the category. Setting only USD is refused with a clear toast. The employee form offered the new category and not the disabled one. The server refused a claim in the disabled category and accepted the re-enabled category again. Caveat: see new bug NEW-rtC-1, where the first category save replaces the server category list with the frontend copy. | [folder](../../.local/browser-qa/sit/retest/YD-BUG-025/) |
| YD-BUG-026 | Claim form INR estimate ignores the policy exchange rates (shows the live rate), so the screen total differs from the saved total | ✅ Fixed | With policy rates USD 90 and EUR 100, a line of INR 250 plus USD 10 shows an Expense total of ₹1,150.00 on the form, and the claim is saved with 1150 (USD line = 900). The new /policy/exchange-rates endpoint reports source "policy". With no policy rates (live rates): USD 100 + EUR 50 shows ₹14,341.67 on the form and saves as 14,341.67. Form and server now agree exactly. | [folder](../../.local/browser-qa/sit/retest/YD-BUG-026/) |
| YD-BUG-027 | Typo in the reject toast: "Claim rejectd successfully!" | ✅ Fixed | Rejecting from Finance shows "Claim rejected successfully!". Regression check passed: approving shows "Claim approved successfully!". | [folder](../../.local/browser-qa/sit/retest/YD-BUG-027/) |
| YD-BUG-028 | User create/update audit lines lack IP address and the roles before the change | ✅ Fixed | Every USER audit line from this run (CREATE_USER, UPDATE_USER x6, DEACTIVATE_USER, ACTIVATE_USER) has a top-level ipAddress (127.0.0.1) and a userAgent. CREATE_USER has rolesBefore [] and rolesAfter. UPDATE_USER has details.before plus rolesBefore and rolesAfter (e.g. [employee] → [employee, manager], and [employee, manager] → [employee]). Auth, timesheet, leave and daily-status audit lines also carry the IP. | [folder](../../.local/browser-qa/sit/retest/YD-BUG-028/) |
| YD-BUG-029 | Saving a daily plan/blocker writes no audit line | ✅ Fixed | PUT /worklog/status with a plan and a blocker writes an audit line SAVE_DAILY_STATUS (resource DAILY_STATUS, by rtT Emp3, date 2026-12-29), shown in Admin history as 'Saved a daily plan or blocker'. The plan and blocker text does not appear in the history (leak=false). | [folder](../../.local/browser-qa/sit/retest/YD-BUG-029/) |
| YD-BUG-030 | Leave decision notes (free text) are copied into the audit trail | ✅ Fixed | The Manager approved with the note 'Approved ZZ-RTL-PRIVATE-777 note', and also rejected with a reason containing the phrase. The phrase appears in 0 auditlogs documents. LEAVE_MANAGER_APPROVE now records notesGiven:true, and LEAVE_REJECT records rejectionReasonGiven:true, without the text. | [folder](../../.local/browser-qa/sit/retest/YD-BUG-030/) |
| YD-BUG-031 | Leave dashboard opens on the browser's month and year, not India's | ✅ Fixed | Browser clock fixed at 1 Jan 2027 00:30 IST. In America/Los_Angeles the leave dashboard opens on January 2027 with 'Requests (Jan 2027)', the same as Asia/Kolkata. Regression check: at the real time (29 Dec) in Los Angeles it opens on December 2026. | [folder](../../.local/browser-qa/sit/retest/YD-BUG-031/) |
| YD-BUG-032 | Leave and claim forms show a vague error when the network is lost | ✅ Fixed | Leave form half only. Offline submit of /submit-leave shows 'Could not send the request. Check your connection and try again.', and the typed values are kept. Back online, the same click created exactly 1 request and went to /employee. | [folder](../../.local/browser-qa/sit/retest/YD-BUG-032/) |

### New bugs found during the re-test (all fixed)

| Id | Severity | Title | Verdict | Evidence |
|---|---|---|---|---|
| NEW-WORKLOAD | Medium | Workload marked people "High" after the first fix for YD-BUG-020 (today left out of expected hours but not of logged hours) | ✅ Fixed | [folder](../../.local/browser-qa/sit/retest/NEW-WORKLOAD/) |
| NEW-rtC-1 | Medium | First category save on the new Policy screen replaced the server's subcategory list (website and server lists had drifted) | ✅ Fixed | [folder](../../.local/browser-qa/sit/retest/NEW-rtC-1/) |
| NEW-rtC-2 | Medium | "Warn the reviewer" policy warnings were stored on the claim but never shown to Finance | ✅ Fixed | [folder](../../.local/browser-qa/sit/retest/NEW-rtC-2/) |
| NEW-rtL-N1 | Medium | Bulk leave upload: the page reloaded after a partial success, hiding the "created / failed" summary | ✅ Fixed | [folder](../../.local/browser-qa/sit/retest/NEW-rtL-N1/) |
| NEW-ENTRY-MSG | Low | Changing someone else's timesheet entry said "already deleted elsewhere" instead of "Entry not found" | ✅ Fixed | [folder](../../.local/browser-qa/sit/retest/NEW-ENTRY-MSG/) |

### Test cases re-run

| Test case | First run | After fixes | What happened | Evidence |
|---|---|---|---|---|
| YDESK-FN-01-001 | ⚠️ Partial | Pass | Employee-only has no switcher. Each multi-role account shows My workspace plus one button per extra role, and the menus match the build. Landing is Admin → /admin, Finance → /finance, others → /employee. Typing /manager switches the menu to Manager. The HR button now opens the HR menu (bug 006 fixed). Shared pages and claim detail keep the workspace across links, typed addresses and reload (bug 016 fixed). As before, the HR menu items from the table (People, Holidays and others) need PR #32. | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-01-001/) |
| YDESK-FN-01-002 | ⚠️ Partial | Pass | A: the Employee is sent to /unauthorized on all 9 restricted URLs. APIs answer 403 'Insufficient permissions', another person's claim gives 403, and their feedback and entry give 404. List calls return only the Employee's own records. Manager is refused export and the people list. Finance and Admin export xlsx. Finance is refused people edit and leave approve. B: removing Manager takes effect at once (old token 403, /manager Access Denied). Re-adding it now saves with Level 1 at the first try, and access comes back (200, Manager button). An Admin removing their own Admin role gets 400. Unchanged from before: HR has Team/Insights and no AUTH-004 code (PR #32 / test case needs update). | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-01-002/) |
| YDESK-FN-02-001 | ✅ Pass | Pass | Added 4 h (C-P-Portal/Development/T-001) and 2.5 h (Nifo/Design) today through the UI; after a reload both are shown, the day total is 6.5 h, and Previous week works. | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-02-001/) |
| YDESK-FN-02-002 | ✅ Pass | Pass | API refuses 0, -1, 'abc', 24.01, tomorrow, 2026-02-30, a blank description, 1001 characters and a 41-character task, each with a clear message. 24 is accepted and 1.255 is stored as 1.25. The UI wording now matches the API (YD-BUG-019 fixed). | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-02-002/) |
| YDESK-FN-02-003 | ⚠️ Partial | Pass | 8 + 16 = 24 h is accepted. Another 0.25 h is refused ('this day already has 24') and raising 8 to 8.5 is refused. Two saves at the same moment: one 201, one 409, so the day is 23 h (YD-BUG-008 fixed). | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-02-003/) |
| YDESK-FN-02-004 | ⚠️ Partial | Pass | Retired project: new entries and moves are refused and a same-day edit is allowed. The restricted project is refused for a non-member and accepted for the member. Restricted and retired projects are not in the employee's pickers or template. | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-02-004/) |
| YDESK-FN-02-005 | ✅ Pass | Pass | A duplicate (same day, project, activity and task T-100) gives 409 ENTRY_EXISTS; task T-101 is accepted; a stale version gives 409 'This entry was changed elsewhere', and the stored value stays 5 h. | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-02-005/) |
| YDESK-FN-02-006 | ⚠️ Partial | Pass | A 40-day-old entry was edited and deleted (200); a date before 2020-01-01 is refused. History shows who, the action, the changed fields with before/after (hours 2→3) and the activity, without the description. | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-02-006/) |
| YDESK-FN-03-001 | ✅ Pass | Pass | The template downloaded from the UI (YDesk-timesheet-template.xlsx) has the sheets Timesheet, Lists and How to fill, the headings Date, Project, Activity, Task Ref, Hours, Description, a frozen header (ySplit 1) and data checks. Retired and restricted projects are left out. | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-03-001/) |
| YDESK-FN-03-002 | ✅ Pass | Pass | A 3-row file (ISO, dd-mm-yyyy and Excel dates; 1.5, '1h 30m', '90m') was checked and saved in the UI: 3 entries of 1.5 h each, source web. The same row again shows as unchanged. | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-03-002/) |
| YDESK-FN-03-003 | ⚠️ Partial | Pass | A .csv and a corrupt .xlsx are refused with plain messages. A file with 25 h, a future date, an unknown project, a retired project and a blank description lists each row and saves nothing (422, 0 stored). Restricted project, edit window and submitted/approved weeks are now refused too (YD-BUG-002/003 fixed). | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-03-003/) |
| YDESK-FN-03-004 | ✅ Pass | Pass | Quick entry sheet in the UI: 30 h on row 2 gives 'Row 2: Hours cannot be more than 24' and nothing is saved; after fixing it to 3 h, both rows are saved. The project picker offers rtT Open but not rtT Restricted. | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-03-004/) |
| YDESK-FN-04-001 | ✅ Pass | Pass | Plan and blocker saved for 28 and 29 Dec. The manager's Blockers listed both, 'resolve' on A left 1, and each save writes an audit line SAVE_DAILY_STATUS. | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-04-001/) |
| YDESK-FN-04-002 | ⚠️ Partial | Pass | Two pins stay after a reload as quick-fill chips. Copy last day copies 2 entries onto an empty day, a repeat copies nothing, and an over-24 h copy is refused as a whole (no partial copy). | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-04-002/) |
| YDESK-FN-05-001 | ✅ Pass | Pass | rtt.emp1 December summary is 154 h, which equals the sum of the 20 entries. The monthly Excel has 20 rows plus a Total row of 154. | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-05-001/) |
| YDESK-FN-05-003 | ✅ Pass | Pass | Team reports for 28 and 29 Dec: each person's hours equal the timesheet summary (0 mismatches). Meera shows On leave today, people with nothing show Not reported, and people who joined today show Day off for 28 Dec. | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-05-003/) |
| YDESK-FN-05-004 | ✅ Pass | Pass | Team shows the 12 team members. The Remind button is disabled with 'Reminders need email to be set up on the server.' and the API gives 503. Each person's Workload total equals the sum of their days. But anyone who logged today is marked High (e.g. 16 of 8 h for a normal 8+8), see rtT-N1. — The remaining problem (NEW-WORKLOAD) was then fixed and confirmed in the browser. | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-05-004/) |
| YDESK-FN-06-001 | ✅ Pass | Pass | All 7 types were submitted on screen (OD 3-day, Flexi 3-day, Permission 2 h and 0.5 h), each 'submitted' at the manager step for rtl.mgr. Permission 0.4/25 and no hours refused, 0.5/24 accepted. Half day over 2 days, end before start and a 501-character reason refused. WFH on an existing Planned day refused (409). | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-06-001/) |
| YDESK-FN-06-002 | ✅ Pass | Pass | A submitted request was edited on screen (Flexi→Planned Leave, new dates and reason), then deleted on screen. 'Approved by Manager' and 'Approved' requests show no Edit/Delete buttons, and the API refuses PUT/DELETE (403). An invalid half-day edit was refused (400) and the old values kept. Note: the first run's edit overlapped my own 0.5 h Permission and was correctly not saved. | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-06-002/) |
| YDESK-FN-06-003 | ⚠️ Partial | Pass | Manager approval with a note leads to 'Approved by Manager' (the employee cannot edit, 403), then HR's final approval leads to Approved. The timesheet shows 7 Jan as Leave, 0 expected (6 Jan is the seed holiday). Rejections at step 1 (Manager) and step 2 (HR) end the requests, and the employee and approvers see the reasons. Deciding again is refused (403). HR now sees 'Waiting for the Manager', and the Review dialog no longer carries over the previous decision. | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-06-003/) |
| YDESK-FN-06-004 | ✅ Pass | Pass | rtl.mgr, rtl.hr and rtl.adm cannot approve or reject their own request (403), and their own requests are not on their approvals screen. Routing: rtl.mgr→rtl.sup (step 1)→HR; no-manager rtl.emp2 and rtl.sup go straight to the final step; Admin's request goes to HR, HR's to Admin. All were decided by the other approvers. | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-06-004/) |
| YDESK-FN-06-005 | ⚠️ Partial | Pass | The 30 Dec–2 Jan request shows on 31 Dec and 1 Jan in both months. My requests lists 12/12 May items. No sideways overflow at 375 px. Admin analytics shows today's leave. Reason privacy: owner/manager/Admin see it; HR, other employee and unrelated manager do not (HR sees it only once it is deciding). | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-06-005/) |
| YDESK-FN-06-006 | ⚠️ Partial | Pass | The holiday add/move/delete as Admin shows in the open employee screens on return to the tab. Employee, manager and HR are refused holiday POST (403). Analytics: Admin only (others 403). Bulk: bad rows no longer block good ones, duplicates are refused, and HR/employee bulk is refused (403). But after a mixed upload with at least one row created, the page reloads, so the created/failed summary and row errors are lost (rtL-N1). — The remaining problem (NEW-rtL-N1) was then fixed and confirmed in the browser. | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-06-006/) |
| YDESK-FN-06-007 | ✅ Pass | Pass | On 29 Dec, with the optional holiday 'RT-L Optional holiday' on that day, the timesheet calendar shows Planned/Unplanned/Flexi as 'leave' with 0 expected, and WFH/OD/Business Trip/no-leave as 'work' with 8 expected. Compliance could not be checked: it showed expectedDays 0 for every RT-L TS person, even with 8 h logged today (accounts created today, so only today counts). backend/services/worklogInsights.js (today handling) was changed at 12:01, after the API started at 11:50, so the running API is not running that file's current code. Holiday deleted afterwards. | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-06-007/) |
| YDESK-FN-07-001 | ✅ Pass | Pass | I submitted a 3-line travel claim through the UI (flight 5000+600, hotel 3000+360 for 2 nights, taxi 450) with an advance of 2000. The summary showed ₹9,410 / ₹7,410, and claim_2026_00015 was saved as submitted with 9410 / 7410 and listed on My workspace. The currency list is INR/USD/EUR. A USD 100 + EUR 50 claim showed ₹14,341.67 on the form and saved as 14,341.67. | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-07-001/) |
| YDESK-FN-07-002 | ✅ Pass | Pass | Quick check through the API: 0 or 16 lines, amount 0, a future date, a 9-character description, GBP and advances above the total are each refused with a clear line-numbered message, and a valid claim gives 201. The UI shows "Advances cannot exceed the expense total". | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-07-002/) |
| YDESK-FN-07-003 | ⚠️ Partial | Pass | An edit saves. Editing in two tabs now gives a conflict instead of overwriting (YD-BUG-005 fixed). Submitted and rejected claims were deleted through the UI (API then returns 404). A paid claim has no Edit/Delete buttons; the employee PATCH gets 403 and the admin DELETE gets 403 "Approved and settled records cannot be deleted". | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-07-003/) |
| YDESK-FN-07-004 | ✅ Pass | Pass | In the Finance UI I approved a 5000 claim and marked it paid (Bank Transfer, RTC-UTR-778899). It was stored as paid with approver, payer and reference, and the employee sees the reference with no Edit button. The reject toast is now spelled correctly and the employee sees the rejection reason. A finance manager approving their own claim gets 403 "Another approver must review your claim". | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-07-004/) |
| YDESK-FN-07-005 | ⚠️ Partial | Pass | Employee 1 sees only their own claims; reading or deleting Employee 2's claim gives 403. The manager sees only their team's claims (403 on Employee 2). Finance, admin and stats totals all agree (7). The Finance export now follows the employee, date and search filters (YD-BUG-013 fixed). | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-07-005/) |
| YDESK-FN-08-001 | ✅ Pass | Pass | rtp.emp1 submitted one item of each of the 4 types in the UI. Each showed 'Feedback feedback_2026_000NN submitted', is Submitted and is listed in My feedback. The other 3 categories were accepted by API. One 400 listed all 4 problems for an invalid type, invalid category, blank subject and blank description. With a PDF and no storage, the form said 'Attachments cannot be uploaded right now. Remove them and submit, or try again later.' and nothing was saved (11→11). | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-08-001/) |
| YDESK-FN-08-002 | ⚠️ Partial | Pass | All allowed moves succeed, and the forbidden ones (under_review→submitted, closed→anything) get 400. Resolve and close are refused with no note, a 4-character note or 2001 characters, and accepted with 5 and 2000. Reopening a resolved item works, and the history keeps person, time and note. A handler on their own item gets 403 'Another reviewer must act on feedback you submitted'. A move from a stale screen is now refused with 'This feedback was just updated by someone else…' (bug 014 fixed). | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-08-002/) |
| YDESK-FN-08-003 | ✅ Pass | Pass | emp2 gets 404 'Feedback not found' on emp1's item and its attachment, and emp1's item is not in emp2's list. The handler lists all items (hasMore=false), the closed filter returns only closed items, and the detail shows the description and history. The summary-only user (grievanceAccess set in the database) sees totals, byStatus, byCategory, averageResolutionDays and open items with no subject or description. That user gets 404 on a detail and 403 on the all-items list. HR and manager get 403 and see no extra tabs. | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-08-003/) |
| YDESK-FN-09-001 | ⚠️ Partial | Pass | As Admin (HR managing people is PR #32): onboarding rtp.joiner showed 'User created successfully!'. The same email again gave 'Email already exists' (no USR-001 code, PR #32). Changing the department and ticking Manager saved at the first try (Level 1), and the person appears in /users/managers. The audit has CREATE_USER and UPDATE_USER with who, when, IP and the roles before and after. | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-09-001/) |
| YDESK-FN-09-002 | ⚠️ Partial | Pass | A: HR cannot open People (Access Denied). By API, HR is refused (403) giving Admin, changing its own roles, deactivating itself, resetting a password and deleting. An Admin is refused deactivating, activating or deleting their own account (400). B: deactivation ends the person's sessions (401, back to /login, sign-in 401) and keeps their entry and leave. Activate now restores access (sign-in 200). Both actions are in the audit trail. | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-09-002/) |
| YDESK-FN-09-003 | ✅ Pass | Pass | As Admin (HR master data is PR #32), I created a client, project 'RT-P Proj 1' (manager plus 3 members), a shared activity and an activity for this project only. They appear at once in tm1's pickers, and the project-only activity appears only with its project. The server refuses it on another project and refuses the outsider once the project is restricted. The manager sees the project. After retiring the activity and the project, both left the pickers and a new entry is refused ('That project is no longer active'). The old entry still shows the names, and progress with includeInactive lists the project. Activate restored the activity. HR, manager and employee get 403 on master data. | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-09-003/) |
| YDESK-FN-09-004 | ⚠️ Partial | Pass | Through the UI: added a category, disabled one, set rates, set flight = airline_invoice with the hard rule, and saved. The new category is offered, the disabled one is refused ("Choose an active expense category"), and a flight without the document is blocked. After switching to soft (UI) the flight saves with a warn violation. The claim made earlier keeps v1.0. History shows each version with date and person. HR and Finance get 403 on PUT and on history, and HR gets /unauthorized on /admin. The original policy was restored and verified (version v1.0, no categoryDefinitions or exchangeRates, all other fields equal, rates source "live"). BUT the reviewer cannot see the soft warning anywhere on the claim (NEW-rtC-2), and the first category save swaps the server's subcategory list for the frontend's (NEW-rtC-1). — The remaining problem (NEW-rtC-1, NEW-rtC-2) was then fixed and confirmed in the browser. | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-09-004/) |
| YDESK-FN-09-005 | ✅ Pass | Pass | Expected hours 7 gave 7 h/day in the employee's week (8 again after restore). The admin correction needs a reason (400 without one, 200 with one), and History shows Preview admin, the reason and 3→2.5 h. Correcting their own entry gives 403. The CSV import dry run found 2 entries and 1 unknown person, the import added 2, and running it again added 0 (2 skipped). All settings were restored and checked by GET. | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-09-005/) |
| YDESK-FN-09-007 | ⚠️ Partial | Pass | rtp.htm2 added, edited and deleted an entry, saved a plan and blocker, and submitted leave, all containing ZZ-PRIVATE-TEST-123. Admin onboarded a person and added HR, and the manager approved the leave with a note containing the phrase. Every action has an audit line with person, action, resource, time and IP, including SAVE_DAILY_STATUS (bug 029 fixed). User lines hold the roles before and after. The phrase appears in no audit line, not even through the approval note (bug 030 fixed); it is only in the leaves and dailystatuses data. Server console logs were not inspected. | [folder](../../.local/browser-qa/sit/retest/YDESK-FN-09-007/) |
| YDESK-E2E-10-001 | ✅ Pass | Pass | Admin onboarded rtc.joiner (HR gets 403: HR managing people is PR #32) with manager rtc.mgr, project RT-C P1. The joiner logged 21 Dec (7.5 h) and uploaded Excel rows for 22–23 Dec ("Done. 2 added"). Planned Leave on 31 Dec: manager approval leaves it submitted, HR approval makes it approved, and the week shows the leave. A travel claim was approved and paid through the Finance UI and reached Paid with reference RTC-JOINER-UTR-1. The numbers agree: week 22 h; manager summary 22 h / 3 days; Team reports 22 Dec 8 h; admin export 3 rows = 22 h; monthly summary 22 h over 3 days. The HR timesheet export is 403 (role matrix / PR #32, as noted in the first run). | [folder](../../.local/browser-qa/sit/retest/YDESK-E2E-10-001/) |
| YDESK-E2E-10-003 | ✅ Pass | Pass | rtp.multi (Employee+Manager+HR, manager rtp.boss, team tm1/tm2) logged time, leave and a claim in My workspace. In Manager they approved tm1's leave at step 1. Team timesheets, Team reports, Team and the API summary list tm1/tm2 and never themselves. HR now opens directly with the HR menu, and they gave final approval to rtp.other's leave (approved/final). Their own leave is not in their list but is in rtp.boss's list at the manager step. Approving or rejecting their own leave gives 403, and so does approving their own claim. People is still Access Denied for HR (PR #32). | [folder](../../.local/browser-qa/sit/retest/YDESK-E2E-10-003/) |
| YDESK-NF-11-001 | ⚠️ Partial | Pass | I crawled 30 main pages for employee, manager, hr, finance_manager and admin at 1280x720, 768x1024, 375x667 and 320x640 (125 page loads, Chrome). No page had horizontal overflow, content sticking out of the viewport or an error screen, including /team/reports at 320 px. Primary buttons are #ffcc00 on every page and the top bar is white. This was a fast pass: the dialogs at 320 px and 200% zoom were not re-run. | [folder](../../.local/browser-qa/sit/retest/YDESK-NF-11-001/) |
| YDESK-NF-11-004 | ⚠️ Partial | Pass | Double-clicking Save sent one POST and created one record each for the timesheet entry, the leave and the claim. Reloading mid-form cleared the form and saved nothing. Back, Forward and Reload after saving created no duplicates, and the entry is shown once. Offline, all three forms kept what was typed and showed clear messages: 'Could not save the entry. Check your connection…', 'Could not send the request. Check your connection and try again.' and 'Could not submit the claim. Check your connection and try again.' One retry after reconnecting saved exactly one record each. My first claim attempt used a Flights line without GST and was correctly refused. | [folder](../../.local/browser-qa/sit/retest/YDESK-NF-11-004/) |

