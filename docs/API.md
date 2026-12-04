# REST API

Base path `/api`. JSON in and out. Authentication uses an HttpOnly session cookie. Every non-GET request from a signed-in session must send `X-CSRF-Token` (the value comes from `/auth/me` or the login response).

**Conventions**

- Lists: `?page=1&pageSize=25&q=&sort=&dir=asc|desc`, returning `{ data: [...], meta: { page, pageSize, total, pages } }`.
- Errors: `{ error: { code, message, details? }, requestId }`. Codes: `BAD_REQUEST` 400, `UNAUTHENTICATED` 401, `FORBIDDEN` 403, `NOT_FOUND` 404 (also for records outside your scope), `CONFLICT` 409 (stale `version` or state), `DUPLICATE` 409, `FILE_TOO_LARGE` 413, `VALIDATION_FAILED` 422 (`details[]` per field), `RATE_LIMITED` 429.
- Concurrency: updates to versioned records require `version`. A mismatch returns 409.
- Dates: business dates are `YYYY-MM-DD`; timestamps are ISO-8601 UTC.

## Auth `/auth`
| Method | Path | Notes |
|---|---|---|
| POST | `/auth/login` | `{email,password}`, limited to 10 failed attempts per 15 min per IP and email |
| POST | `/auth/logout` | Deletes the server-side session |
| GET | `/auth/me` | User, org, role, customer company, CSRF token, permission matrix |
| GET | `/auth/invitations/:token` | Invitation preview |
| POST | `/auth/invitations/accept` | `{token,name,password}`, single use |
| POST | `/auth/password/forgot` | Always 200; notifies org admins (email not configured) |
| POST | `/auth/password/reset` | `{token,password}`, single use, revokes all sessions |

## Organization `/org` (admin unless noted)
`GET /org` · `PATCH /org` · `GET /org/members` (internal users) · `PATCH /org/members/:userId` · `POST /org/members/:userId/reset-link` · `GET|POST /org/invitations` · `DELETE /org/invitations/:id` · `GET|POST /org/teams`, `PATCH /org/teams/:id` · `GET|POST /org/customers`, `PATCH /org/customers/:id` · `GET|POST /org/calendars`, `PATCH /org/calendars/:id` · `GET|POST /org/templates`, `PATCH /org/templates/:id` · `GET|PUT /org/ticket-settings` · `GET /org/audit`

## Projects `/projects`
| Method | Path |
|---|---|
| GET, POST | `/projects` (POST creates from a template) |
| GET, PATCH | `/projects/:id` |
| POST | `/projects/:id/status` (lifecycle transition) |
| PUT, DELETE | `/projects/:id/members/:userId` |
| POST | `/projects/:id/phases` · PATCH/DELETE `/projects/:id/phases/:phaseId` · POST `/projects/:id/phases/reorder` |
| GET, POST | `/projects/:id/baselines` · GET `/projects/:id/baselines/:baselineId/compare` |
| GET, POST | `/projects/:id/work-items` (filters: phaseId, parentId, assigneeId=me/none/uuid, status, type, overdue, label, q, all=true) |
| GET, PATCH, DELETE | `/projects/:id/work-items/:itemId` |
| POST | `/projects/:id/work-items/bulk` |
| POST, PATCH, DELETE | `/projects/:id/work-items/:itemId/checklist[/:cid]` · PUT `…/collaborators` |
| GET, POST, DELETE | `/projects/:id/dependencies[/:depId]` |
| POST | `/projects/:id/schedule/preview` · `/projects/:id/schedule/apply` |
| GET | `/projects/:id/schedule/analysis` (conflicts, overdue, critical path) |
| GET | `/projects/:id/progress` · `/projects/:id/activity` · `/projects/:id/export/work-items.csv` |
| GET, POST, PATCH | `/projects/:id/registers/{risks,issues,decisions,change-requests}[/:rid]` |
| GET, POST | `/projects/:id/deliverables` · PATCH `/:did` · POST `/:did/versions`, `/:did/submit`, `/:did/review` |
| GET, POST | `/projects/:id/updates` · `/projects/:id/discussions` |

## Collaboration
`GET|POST /comments?targetType=workItem|discussion&targetId=` · `PATCH|DELETE /comments/:id` · `GET|POST /files` (multipart `files[]`, `targetType`, `targetId`, `visibility`) · `GET /files/:id/download` · `DELETE /files/:id` · `GET /notifications` · `POST /notifications/:id/read` · `POST /notifications/read-all` · `GET /search?q=`

## Sprints `/projects/:id/sprints`
Writes need `sprint.manage` (admin, director, manager). `POST /sprints` and `/sprints/generate` are refused (409) until the plan is approved. Task and time writes on a project are refused until it has an approved plan **and** at least one sprint. Project detail includes `sprintCount`.

**Budget (confidential)**: `budgetAmount`, `budgetCurrency`, `hourlyRate` and every cost figure are returned only to administrators and the project director (`project.financials`). `GET /projects/:id/burnup` then includes `budget: { amount, currency, rate, hours, spent, remaining, usedPct, people: [{ userId, name, hours, cost }] }`; the period report includes the same plus `budget.period` for week/month; the sprint report adds `totals.cost`. The director may `PATCH /projects/:id` with the budget fields only.

**Period report** (`/reports/period`) also returns `burnup` (cumulative scope / planned / done per bucket), phases with `start`, `estimate` and `logged` hours, risks with `probability` and `impact`, and `totals.loggedTotal` / `remainingEstimate`.
`GET /sprints` · `POST /sprints` · `POST /sprints/generate` · `POST /sprints/auto-assign` · `PUT /sprints/assign` · `PATCH|DELETE /sprints/:sprintId` · `POST /sprints/:sprintId/start` · `GET /sprints/:sprintId/review` (every task with done/open state, what was moved on, next sprints) · `POST /sprints/:sprintId/carry-over {to: sprintId|'new', itemIds?}` · `POST /sprints/:sprintId/complete` (409 while any task is unfinished) · task lists accept `sprintId=<id>|none`

## Project reports `/projects/:id/reports` (project.viewInternal)
`GET /reports/options` (sprints, project dates) · `GET /reports/period?from=&to=&kind=week|month|project` (header, KPIs, daily/weekly series, team, phases, milestones, completed/missed/in-progress/blocked/overdue/upcoming tasks, risks, issues) · `GET /reports/sprint/:sprintId` (KPIs, burndown, done/open/moved-on lists, team; `budget` with the sprint's own cost in `budget.period` for project directors and administrators only). Project reports are for administrators and managers (org role); employees get 403. PDF and Excel are built in the browser from these payloads.

## Time `/time`
`GET /time/week?weekStart=` · `PUT /time/cell` (set the hours of one task on one day) · `POST /time/entries` · `PATCH|DELETE /time/entries/:id` · `POST /time/timesheets/:id/submit` · `GET /time/approvals?status=` · `POST /time/timesheets/:id/approve|reject`

## Tickets `/tickets`
`GET /tickets` (status=open|…, priority, type, assigneeId, customerCompanyId, projectId, sla=BREACHED) · `POST /tickets` · `GET|PATCH /tickets/:id` · `POST /tickets/:id/status` (staff moving to RESOLVED/CLOSED must send `resolutionNote` ≥10 chars and `resolutionFileId` of a file attached to the ticket; this publishes or updates a knowledge-base article) · `POST /tickets/:id/messages` (`visibility` PUBLIC|INTERNAL) · `POST /tickets/:id/links` · `DELETE /tickets/:id/links/:workItemId` · `POST /tickets/:id/create-task` · `GET /tickets/export.csv`

## Reports
`GET /dashboard` (role-specific payload: `kind` = management | employee | customer and `scope` = portfolio (administrators and project directors: every project they oversee) | manager (project managers: only the projects they manage) | employee; managers also get blocked tasks on projects they manage) · `GET /workload?from=&to=` · `GET /reports/portfolio.csv` · `GET /reports/time.csv?from=&to=&projectId=`

## Operations
`GET /health` (liveness) · `GET /ready` (database reachable)

## Support desk (added for O2 Support Hub)

| Method & path | Who | Purpose |
|---|---|---|
| `GET /api/tickets/views?owner=me|none|all&projectId=` | all | Counts per status group (`groups`: open, progress, waiting, closed, all) and staff cards (`cards`: mine, unassigned, inProgress, breached), plus the legacy view counts |
| `GET /api/tickets?view=…&tag=…` | all | List a view; `tag` is staff-only |
| `GET /api/tickets/stats` | staff | Dashboard metrics: open/unassigned/breached/at-risk, 14-day created vs resolved, avg first reply & resolution, SLA compliance (30d), CSAT (90d), workload by agent and client |
| `POST /api/tickets/bulk` | staff | `{ids, assigneeId?, priority?, status?, addTag?}`; illegal status moves are skipped and reported |
| `PATCH /api/tickets/:id` | staff | Now also accepts `tags` |
| `POST /api/tickets/:id/csat` | requester | `{rating 1–5, comment?}` once the ticket is resolved or closed |
| `GET/POST/PATCH/DELETE /api/canned-responses` | staff | Saved replies; placeholders `{{requester}} {{number}} {{agent}} {{subject}}` are filled in the browser |
| `GET /api/kb/articles?q=&category=&projectId=|none&authorId=&kind=documents|articles|resolutions` | all | Clients see published `PUBLIC` articles that are general or belong to their own company's projects; returns filter lists (categories, authors, projects) |
| `GET/POST /api/kb/articles/:id/file` | all · staff | Download / upload (multipart `file`) the article's document |
| `GET /api/kb/articles/:id` · `POST …/feedback` | all | Read (counts a view) and vote helpful / not helpful |
| `POST/PATCH /api/kb/articles` · `DELETE` | staff · managers | Write and publish; delete is managers only |
| `GET /api/events?client=<tabId>` | all | Server-Sent Events: `{type, ticketId?, projectId?, self}` — ids only, filtered per user. Every request carries `X-Client-Id` (one id per browser tab); `self` is true only for the tab that made the change, so the same user's other tabs still refresh |
