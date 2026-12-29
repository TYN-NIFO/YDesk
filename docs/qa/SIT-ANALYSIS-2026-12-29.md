# YDesk system test analysis — 29 Dec 2026

This analyses the run recorded in [SIT-RESULTS-2026-12-29.md](SIT-RESULTS-2026-12-29.md): 53 cases from `TYN_YDesk_System_Test_Cases_V1.0.xlsx`, run on master `a9754d9` on a local copy with made-up data.
Results: 31 Pass, 20 Partial, 0 Fail, 1 Blocked, 1 Not in build. 32 bugs: 5 High, 10 Medium, 17 Low.

## 1. Headline

- **The core flows work end to end.** These all hold up: logging time, two-step leave approval, the claim from submission to payment, role access, exports, and totals that agree across 13 screens. The single-entry paths are solid. Every security refusal tested on the server held.
- **Most bugs are in the side doors.** The bulk and alternative paths skip rules that the main form enforces: Excel upload, the quick-entry sheet, copy last day, leave bulk upload, and moving an entry. Two of the five High bugs are this kind.
- **Concurrency was handled in one module only.** Timesheet entries detect "changed elsewhere". Claims and feedback don't, and they lose edits silently.
- **The test cases describe a slightly different product than master.** 14 cases reference features that are only in the unmerged PR #32 (error codes, HR managing people). About 18 cases need wording updates: the role matrix and details of the screens.

## 2. Where the bugs are

| Module | Cases | Bugs | High | Bugs per case | Notes |
|---|---|---|---|---|---|
| Leave | 7 | 10 | 1 | **1.4** | Highest density: approval dialog state, bulk upload, reason privacy |
| Timesheet (entry, Excel, reports) | 22 | 10 | 2 | 0.45 | Concentrated in upload, quick sheet and copy; the main form is clean |
| People, roles, feedback | 11 | 6 | 1 | 0.55 | Workspace switching, activation, audit details |
| Claims | 7 | 5 | 1 | 0.7 | Concurrent edit, export filters, policy screen |
| Cross-cutting (layout, network errors) | 6 | 1 | 0 | — | Layout passes at 4 sizes except one page at 320 px |

Leave and claims have the fewest test cases but the most bugs per case. They were also the least covered by earlier QA rounds, which focused on the timesheet.

## 3. Root-cause themes

| Theme | Bugs | What it means | Prevention |
|---|---|---|---|
| **A. One rule, several entry paths** | 002, 003, 009, 012, 017, 023 | A rule enforced in the add form or single request was not applied in upload, quick sheet, copy, move or bulk paths. | One shared validation function per record type, called by every path. The tests should run each rule through every path. |
| **B. Stale writes** | 005, 008, 014 | Claims and feedback accepted updates based on an old view. Timesheets refused both of two concurrent saves. | Standard optimistic concurrency (version or expected status → 409 "changed elsewhere") for every editable record. |
| **C. Privacy and audit** | 010, 028, 029, 030 | Leave reasons were visible too widely. Free text was copied into the audit. Some actions weren't audited, or were audited without old values or IP. | A written audit policy: what to log (who, what, when, IP, before→after for fields) and what never to log (free text). A test helper that asserts it. |
| **D. Screen state and navigation** | 004, 006, 011, 016 | A dialog kept old state, a workspace was lost on reload, and screens weren't refreshed on return. | Reset dialog state per record; persist navigation state; refetch on focus. |
| **E. Admin tasks only in the API** | 001, 025 | Activation, policy categories, exchange rates and history existed (or were half-built) on the server but had no screen. | Each admin capability needs a screen, or a documented "API only" decision. |
| **F. Wording, layout, time zone** | 015, 019, 020, 021, 022, 024, 026, 027, 031, 032 | Messages that disagree, a 320 px overflow, the browser's month used instead of India's, vague network errors, and a typo. | Shared message constants, an IST date helper used everywhere, and phone sizes in the routine checks. |

Themes A and B account for all five High bugs. Fixing them structurally (shared validation, shared concurrency check) also protects future paths, such as the Claude connector or any new import.

## 4. Coverage: what this run did and didn't prove

**Proved**
- Role access on screens and on the server, for 5 roles plus multi-role people. Nobody reached another person's data.
- Timesheet rules: hours, 24 h per day, future dates, edit window, weekly approval, late requests, duplicates, conflicts, history.
- Excel: the template plus 13 good and bad files, 500 and 501 rows, re-upload without duplicates.
- Totals agree across screens and exports for the same data. The 366-day export is complete; 367 days is refused.
- Leave: all 7 types, two-step approval, special routes, calendars across months and the year end, and the leave/timesheet interplay.
- Claims: every validation rule, approval to payment, segregation of duties, and the policy-version stamp.
- Layout at 1280, 768, 375 and 320 px, plus 200% zoom. Double-click, reload, back and offline do not create duplicates.
- Claude connector timesheet tools: preview, limits and isolation between people.

**Not proved, with the reason**

| Gap | Why | How to close it |
|---|---|---|
| Receipt and feedback attachments (store, view, access control) | No S3 on the local copy | Run those cases on staging with a test bucket |
| Reminder and summary emails | No email on the local copy | Staging with a sandbox mail provider |
| Server-side midnight boundaries (00:30 and 23:30 IST) | Only the browser clock could be faked | Unit tests with a fixed clock (some exist), or a staging server in another time zone |
| Volume at 100 people and 12 months | The shared copy held about 100 people and 1,900 rows | Run `seed-synthetic` on a separate local database |
| Edge, Firefox, Safari | Chrome only | Add Playwright projects for the Firefox and WebKit engines |
| Typing invalid values in Excel itself | Excel not available | Data-validation rules were read from the file; spot-check by hand once |
| Jibble comparison | No Jibble build or sample | Get one sample export |
| Error codes, HR people management, HR holidays | Only in PR #32 | Re-run those 14 cases once PR #32 is merged |
| Server logs free of private text | Logs go to the console, not a file | Check Render logs on staging after a run |

## 5. Test cases: quality and needed updates

The workbook is thorough and well structured: preconditions, data and expected results are clear, and the business flows are realistic. It does need these changes to match master:

1. **Role matrix.** In master, HR has Team and Insights but not Timesheets, the timesheet export or Project progress. The workbook assumes the opposite. This affects FN-01-001, FN-01-002, FN-05-002, FN-05-003, FN-05-005, FN-05-006, E2E-10-001 and E2E-10-002. Decide the intended matrix (PR #32 changes it too), then update one or the other.
2. **Error codes** (TS-001…, LV-00x, CLM-001, AUTH-004, USR-001) appear in 14 cases. They should be marked "after PR #32", or each expected result should give both forms.
3. **Screen details that differ:**
   - One blocker per day (FN-04-001).
   - Pins appear as shortcuts, not at the top of the list (FN-04-002).
   - The month card has no per-day totals (FN-05-001).
   - Team reports shows one day, with no week or person filters (FN-05-003).
   - Excel row errors are listed all at once (FN-03-003).
   - The 501-row wording (FN-03-003).
   - The leave form has no half-day option (FN-06-001 and FN-06-002). This is either a test-case change or a feature gap.
   - Claims have no category statistics and no separate "Approved" status in the finance flow (FN-07-003 and FN-07-005).
4. **Connector location (IN-12-001):** the timesheet tools are in the backend at `/mcp`, not in `mcp-server/`.
5. **Setup the workbook can't do:** there is no screen to grant feedback handler or summary access (FN-08-002 and FN-08-003). Either add one, or document the database step for testers.

## 6. Product decisions surfaced by testing

These aren't bugs, but they need an owner's decision:

- **A person who is both Manager and HR can approve both leave steps alone** for their own team. That removes the two-person check, and the code says it's intended.
- **Project "Team members" don't limit who can log time.** Only Timesheet admin → Project access does. Admins may expect the opposite.
- **Claim screens load at most 1,000 claims** and filter in the browser, so search silently misses older claims beyond that.
- **Reload discards a half-filled form** (leave, claim, timesheet), with no draft or "leave page?" warning.
- **Uploaded and quick-sheet entries are not tagged "Imported"**, so admins can't tell them apart from typed entries.
- **The timesheet export includes unapproved weeks** when weekly approval is on.

## 7. Recommendations

1. **Fix all 32 bugs**, starting with themes A and B. This is in progress on branch `fix/sit-bugs`, with a re-test of every bug and fresh evidence.
2. **Turn this run into a regression suite.** The ~70 Playwright scripts written for it (`.local/browser-qa/sit-*.mjs`) can become a maintained suite (e.g. `frontend/e2e/sit/`), run against the local copy in CI on every PR. Today CI only runs unit tests and a build, so none of these 32 bugs would have been caught automatically.
3. **Run the environment-blocked cases on staging** after adding a test S3 bucket and a sandbox mail provider.
4. **Update the workbook to v1.1** using section 5, and agree the role matrix with the PR #32 owner first.
5. **Decide the items in section 6.**
6. **Re-run the full workbook after PR #32 is merged**, since it changes roles, error codes and the timesheet layout.

## 8. After the fixes

- **The 32 bugs:** all fixed on branch `fix/sit-bugs` and confirmed in the browser on a fresh local copy, with evidence in `.local/browser-qa/sit/retest/`.
- **New bugs from the re-test:** 5 found, all fixed and confirmed. Four were caused or exposed by the fixes themselves:
  - The first Workload fix flipped "Low" into "High".
  - The new Policy screen exposed that the website's and server's category lists had drifted apart. They are now identical, and a test keeps them that way.
  - Saved policy warnings were never shown to Finance.
  - A page reload after a bulk upload hid the result summary.

  The re-test was worth doing: a fix-only round would have shipped all four.
- **Test cases re-run:** all 42 cases touched by a fix were re-run, and all pass. The other 11 cases were untouched and keep their first-run result. That leaves 1 blocked on the environment (Jibble) and 1 not in this build (error codes, PR #32).
- **Theme fixes:**
  - **A (one rule, several paths):** upload, quick sheet, copy, move and bulk leave now call the same checks as the main forms.
  - **B (stale writes):** claims and feedback now refuse stale edits with a clear "changed elsewhere" message, and concurrent timesheet saves keep exactly one.
- **Still open, by decision:**
  - The claim and feedback conflict checks apply when the caller sends what it saw; the website always does, but older API clients that omit it skip the check.
  - The product decisions in section 6.
