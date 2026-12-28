# CI / CD

## CI: GitHub Actions (`.github/workflows/ci.yml`)

Runs on every pull request, every push to `master`, and on demand (**Actions → CI → Run workflow**).

| Job | What it checks |
|---|---|
| **Backend** | `npm ci`, syntax check (`npm run build`), every test (`npm test`, with an in-memory MongoDB) |
| **Frontend** | `npm ci`, `npm run type-check`, `npm run lint`, production build (`npm run build`) |
| **Claude connector** | syntax check of `mcp-server` |

No secrets are needed. The tests never touch the live database, S3 or email.

The other workflows are scheduled jobs, not CI: `timesheet-emails.yml` and `weekly-feedback-summary.yml`.

## CD: deploys

| Part | Host | Deploys when |
|---|---|---|
| Backend | Render (`internaltyn.onrender.com`) | `master` changes, **after CI passes** (setting below) |
| Frontend | Vercel (`ydesk.theyellow.network`) | `master` changes; every pull request also gets a preview link |

### One-time settings

1. **Render: deploy only after CI passes.** Backend service → **Settings → Build & Deploy → Auto-Deploy** → **After CI Checks Pass**.
2. **Vercel: production waits for CI.** Project → **Settings → Deployment Checks** → add the **Backend**, **Frontend** and **Claude connector** checks. Pull request previews still build straight away.
3. **GitHub: nothing merges red.** Repository → **Settings → Rules → Rulesets** (or **Branches → Branch protection**) for `master`:
   - require a pull request before merging
   - require the status checks **Backend**, **Frontend** and **Claude connector** to pass

With all three set, a change goes: pull request → CI and a Vercel preview → review → merge → CI on `master` → Render and Vercel deploy.

## Before opening a pull request

```bash
cd backend && npm test && npm run build
cd frontend && npm run type-check && npm run lint && npm run build
```

## Roll back

- **Render:** service → **Events** → pick an earlier deploy → **Rollback**.
- **Vercel:** project → **Deployments** → pick an earlier production deploy → **Promote to Production**.
- Then revert the commit on `master`, so the next deploy doesn't bring the problem back.

## Staging

A safe test copy for clicking through PRs before merging: see [STAGING.md](STAGING.md).
