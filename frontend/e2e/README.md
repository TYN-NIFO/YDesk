# End-to-end checks (Playwright)

`multi-role-auth.spec.ts` checks the single-account, several-roles sign-in in a real Chrome:

- an Employee + Manager account opens its own leave, expense and timesheet screens and the Manager workspace
- the workspace switcher, the menu of each workspace and the role guards (a plain employee and a Manager are turned away from pages that are not theirs)
- the access token is in memory only: nothing in `localStorage` or `sessionStorage`, and a page reload restores the session from the httpOnly refresh cookie
- the People page shows one checkbox per role (Employee is always on)
- signing out ends the session, and an account with no current role (the removed Executive) cannot sign in

`error-codes.spec.ts` checks that a wrong password shows `AUTH-001: ...`.

`hr-screens.spec.ts` checks the HR workspace (menu, people, projects, timesheets). It uses `hr@example.test` (from `.dev-local/seed-local.mjs`), onboards one person, deactivates and activates them, then removes them through the Admin account at the end.

`multi-role-auth.spec.ts` and `error-codes.spec.ts` only sign in and look. Neither creates other data.

`finance-list-position.spec.ts` checks that the Finance claims list keeps its page, filters and row after opening or editing a claim and coming back. Its claims are made up inside the browser, so it changes no data either.

**Local only.** The spec refuses to run against any address other than `127.0.0.1` or `localhost`. Never point it at the live site.

## What you need

1. Node 18 or later, and Google Chrome installed (the tests use that Chrome, so no browser is downloaded).
2. A local YDesk running, with the local test accounts (password `LocalPass#2026`):

   | account | roles |
   | --- | --- |
   | `employee@example.test` | employee |
   | `supervisor@example.test` | employee + manager |
   | `admin@example.test` | employee + admin |
   | `finance_manager@example.test` | employee + finance manager |
   | `executive@example.test` | none (the removed Executive role) |

   The accounts come from the local kit (`.dev-local`, kept outside git: start the database, the backend and the frontend, then run `node seed-local.mjs`). The backend turns old single-role accounts into roles when it starts. To use your own accounts, change the emails in the spec or set `E2E_PASSWORD`.
3. Website on `http://127.0.0.1:3000` (use `127.0.0.1`, not `localhost`, so the login cookie works) and API on `http://127.0.0.1:8000`.

## Run

From the `frontend` folder:

```
npm install            # first time only
npm run test:e2e
```

Useful options:

```
npm run test:e2e -- --headed          # watch the browser
npx playwright test -g "Manager"      # one test by name
npx playwright show-trace e2e/.results/<folder>/trace.zip   # inspect a failure
```

Other addresses (still local): `E2E_WEB_URL`, `E2E_API_URL`, `E2E_PASSWORD`. Screenshots and traces of failures go to `e2e/.results/`, which git ignores.

## If it fails

- Stuck on the login page or "Authentication Required": the backend is not running, or you opened `localhost` instead of `127.0.0.1`.
- "Refusing to run against ...": the address is not local. That is on purpose.
- An account is missing or has other roles: seed again, or fix the roles on the People page.
