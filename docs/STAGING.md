# Staging: a safe test copy of YDesk

Staging is a second YDesk with its own server and its own database, full of made-up people, projects and timesheets.
Use it to click through a pull request before it is merged. Nothing done there reaches the live YDesk or real people.

```
                 Live (production)                         Staging (test copy)
Website   ydesk.theyellow.network  (Vercel Production)    every PR preview  (Vercel Preview)
Server    internaltyn.onrender.com (Render)               ydesk-staging.onrender.com (Render, second service)
Database  live Atlas database                             ydesk-staging database (made-up data only)
```

Setup takes about 15 minutes in the Atlas, Render and Vercel dashboards. Secrets (the database password, the
connection string, sign-in secrets) are typed in by a person in those dashboards, never pasted into chat or the repo.

## 1. Atlas: a separate database

1. Atlas → **Database** → either the same cluster or a new free **M0** cluster (a new cluster keeps staging load off the live one).
2. **Database Access → Add new database user**, e.g. `ydesk-staging`, with **Read and write** on the database `ydesk-staging` only
   (Specific privileges → readWrite @ `ydesk-staging`). Never give the staging user access to the live database.
3. **Network Access**: allow Render's outbound addresses (or `0.0.0.0/0` for a test-only cluster).
4. **Connect → Drivers** gives the connection string. Put the database name in it: `…mongodb.net/ydesk-staging?retryWrites=true&w=majority`.
   Same cluster is fine: take the live address and put `/ydesk-staging` after `mongodb.net` (before the `?`).
   The name must contain `staging`; the seed script refuses anything else. **Note:** the live address has no name after
   the `/`, so the live database is MongoDB's default, `test`. Never use `test` (or no name) for staging.

## 2. Render: a second web service

Render → **New → Web Service** → the YDesk repository.

| Setting | Value |
|---|---|
| Name | `ydesk-staging` |
| Branch | `master` (or a `staging` branch if you want to choose what goes there) |
| Root directory | `backend` |
| Build command | `npm ci` |
| Start command | `npm start` |
| Instance type | Free is enough for testing (it sleeps when idle; the first request takes ~1 minute) |

Environment variables (new values, **not copied from the live service**):

| Name | Value |
|---|---|
| `NODE_ENV` | `production` |
| `STAGING` | `true` |
| `MONGODB_URI` | the staging connection string from step 1 |
| `JWT_SECRET`, `COOKIE_SECRET` | new long random values (Render's **Generate** button) |
| `FRONTEND_URL` | the staging website address, if you add one (step 3), otherwise leave empty |
| `CORS_ALLOWED_ORIGINS_REGEX` | `^https://y-desk-[a-z0-9-]+-nifo\.vercel\.app$` (lets every Vercel preview of this project call staging, e.g. `y-desk-git-<branch>-nifo.vercel.app`) |
| `SECURE_COOKIES` | same as the live service |
| `TIMESHEET_ENABLED` | `true` |
| `RATE_LIMIT_MAX_REQUESTS` | `1000` |

Leave these **unset** on staging, so it cannot email real people or write to the live file storage:
`RESEND_API_KEY`, `SENDGRID_API_KEY`, `SMTP_*`, `TIMESHEET_EMAILS_ENABLED`, `WEEKLY_SUMMARY_*`, `AWS_*`, `GOOGLE_*`, `COOKIE_DOMAIN`.
Without AWS settings, receipt and attachment uploads fail on staging; add a separate test bucket later if you need them.
Without Google settings, sign in with email and password (the made-up accounts below).

Under **Settings → Deploy**, set **Auto-Deploy** to *After CI Checks Pass*, like the live service.

## 3. Vercel: point PR previews at staging

Vercel → the `y-desk` project → **Settings → Environment Variables**:

| Name | Environment | Value |
|---|---|---|
| `NEXT_PUBLIC_API_URL` | **Preview** only | `https://ydesk-staging.onrender.com/api` |
| `NEXT_PUBLIC_ENVIRONMENT_LABEL` | **Preview** only | `Staging` |

Keep the **Production** value of `NEXT_PUBLIC_API_URL` as it is. If Preview currently uses the live server address, PR previews have
been using live data until now; this change fixes that.

`NEXT_PUBLIC_ENVIRONMENT_LABEL` shows a yellow bar on every page ("Staging: a test copy with made-up data …"), so nobody mistakes
a preview for the live site. Redeploy an open PR (or push to it) to pick up the new values.

Optional: **Settings → Domains** → add a staging subdomain (for example `ydesk-staging.<your domain>`) assigned to the Preview environment
for `master`, and put that address in `FRONTEND_URL` on the staging Render service.

## 4. Fill staging with made-up data

From a computer with the repository (do **not** put the live connection string here):

```bash
cd backend
STAGING=true MONGODB_URI='<staging connection string>' STAGING_SEED_PASSWORD='<12+ characters>' npm run seed:staging
```

It creates:

- **Role accounts:** employee@, manager@, hr@, finance_manager@ and admin@example.test, all with `STAGING_SEED_PASSWORD`.
- **Team:** five team members (Asha, Kiran, Meera, Vikram, Zoya Demo).
- **Work data:** clients, projects and activities, and six weeks of timesheet entries.
- **Other records:** plans and blockers, a late-entry request, approved leave, and a holiday next week.

To start fresh at any time, add `--reset`.

The script refuses to run unless `STAGING=true` is set, the database name contains `staging`, and every account already in it
is an `@example.test` one, so it cannot touch the live database even by mistake. It never reads `backend/.env`.

## Using it

- Each PR shows a **Vercel – y-desk** preview link. Open it, sign in with a made-up account, and test.
- The PR's server changes are **not** on staging until they are merged to the branch staging deploys from. To test a server change
  before merging, temporarily set the staging Render service's branch to the PR's branch, then set it back.
- Run `npm run seed:staging -- --reset` when the data gets messy, and after changes to `backend/scripts/demo-data.js`.
- The same made-up data runs locally without any cloud setup: `npm run dev:timesheet` (see `scripts/dev-timesheet.js`).
