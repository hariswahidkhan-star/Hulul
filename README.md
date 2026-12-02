# Hulul Financial Intelligence Platform

Enterprise financial dashboards built from the company's Excel reporting workbooks, with an
administration panel for managing source data, dashboards and users.

**Live modules:** Accounts Payable Aging · Accounts Receivable Aging · Financial KPIs · Cash Flow ·
Unbilled Revenue Aging · Projects & POC (portfolio and P&L performance). The architecture is modular, so further
dashboards can be added without redeveloping the platform.

---

## Quick start

Requirements: **Node.js 22.13+**. No native build tools are needed, because SQLite comes from Node's built-in `node:sqlite`.

```bash
npm install
```

```bash
npm run build
```

```bash
HULUL_ADMIN_EMAIL=you@company.com HULUL_ADMIN_PASSWORD='ChooseAStrongPass1' npm start
```

Open <http://localhost:4000>, sign in, go to **Administration → Data sources**, and upload each
workbook. Then review the validation report and publish.

Development mode (API with hot reload, plus the Vite dev server at <http://localhost:5173>):

```bash
npm run dev
```

If `HULUL_ADMIN_PASSWORD` is not set on first start, a random password is generated and printed
to the console. You must change it at first sign-in.

### Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `4000` | HTTP port |
| `HULUL_DATA_DIR` | `./data` | Folder for the SQLite database (holds datasets and source workbooks) |
| `HULUL_ADMIN_EMAIL` / `HULUL_ADMIN_PASSWORD` | — | First administrator (used only when no users exist) |
| `COOKIE_SECURE` | `true` in production | Set to `false` only when serving over plain HTTP (e.g. local testing) |
| `TRUST_PROXY` | `false` | Set to `true` behind a reverse proxy / load balancer |

### Command-line ingestion

The CLI runs the same pipeline as the admin upload screen. Use it for bulk or initial loads.

```bash
npm run seed -- ap-aging "AP Aging Analysis October 2026.xlsx" --publish
```

---

## Deploying to Render

`render.yaml` is a Render Blueprint. It defines one Node web service (Starter plan, Frankfurt) with a 1 GB
persistent disk mounted at `/var/data` for the SQLite database. In the Render dashboard choose
**New → Blueprint**, select this repository, then approve, supplying `HULUL_ADMIN_PASSWORD` (the initial password
for the first administrator, `admin@hulul.local`; it must be changed at first sign-in).
Sign in, create named user accounts, then upload the workbooks under **Administration → Data sources**.

## Architecture

```
src/
  shared/                 Pure TypeScript used by both server and browser
    engines/ap.ts         AP calculation engine (reproduces the AP workbook formulas)
    engines/ar.ts         AR calculation engine
    engines/kpi.ts        KPI ratio + channel budget/actual/forecast engine
    engines/cashflow.ts   Cash-flow statement, ledgers and pipelines
    engines/unbilled.ts   Unbilled revenue aging (ledger level)
    engines/poc.ts        Project POC revenue recognition, portfolio roll-ups, scenario model
    export.ts             Excel report builder (ExcelJS), shared so exports are testable
    buckets.ts, util.ts   Aging bucket parsing/grouping, month keys, formatting
    modules.ts, types.ts  Module catalogue and data contracts
  server/
    excel.ts              Label-driven workbook reading (finds tables by header names)
    modules/*.ts          Per-module parser + validation + reconciliation to the workbook
    modules/registry.ts   Module registry (the one place a module is declared server-side)
    datasets.ts           Versioning: upload → draft → publish → archive → rollback
    auth.ts, db.ts        Sessions, roles, scrypt passwords, SQLite schema, audit log
    routes/api.ts         REST API (public, signed-in, admin)
  client/
    dashboards/*.tsx      One page per dashboard (each with its own layout)
    components/           Design-system components: Chart, KpiCard, DataTable, filters, drawer…
    pages/admin/*         Admin panel
    styles/app.css        Design tokens (light & dark) and component styles
tests/                    Unit tests (synthetic data) + reconciliation tests (real workbooks)
```

**Separation of concerns**

1. **Source data:** the uploaded workbook, stored unchanged (gzip) with every version.
2. **Ingestion:** server parsers turn the workbook into a normalised dataset (JSON) and run validation and reconciliation checks.
3. **Business logic:** shared engines compute every figure from the normalised dataset and the active filters.
4. **Presentation:** React pages render the engine output. Excel exports are built from the same engine output, so downloads always agree with the screen.

The browser receives the normalised dataset once (gzip, cached) and recalculates instantly
whenever a filter changes. No figure is hard-coded.

### Adding a new dashboard

1. Add metadata to `src/shared/modules.ts` and the id to `ModuleId` in `src/shared/types.ts`.
2. Write a parser in `src/server/modules/<id>.ts` that returns `{ data, checks, rowCount, periodLabel, headline, crossChecks? }`. Reconcile against the workbook's own report cells wherever possible. Use `parse(workbook)` normally, or `parseBuffer(buffer)` to stream very large workbooks, as the Unbilled Revenue module does.
3. Register the parser in `src/server/modules/registry.ts`.
4. Write the engine in `src/shared/engines/<id>.ts` (pure functions: dataset + filters → view model).
5. Create the page in `src/client/dashboards/` and add one line to `DASHBOARDS` in `src/client/App.tsx`.

Navigation, uploads, versioning, publishing, access control, the validation report and the
audit trail all work for the new module automatically.

---

## Admin panel

| Area | What it does |
|---|---|
| **Control centre** | Live version, period and validation status per dashboard; recent activity; **cross-dashboard consistency**, which compares the same figure reported by different workbooks (e.g. the unbilled revenue balance in the KPI, POC, cash-flow and unbilled-ledger workbooks) |
| **Data sources** | Upload a workbook (drag and drop) → automatic parsing, validation and reconciliation → review the report → preview the dashboard on the draft → publish. Every version is kept: restore (roll back), withdraw, download the original workbook, or delete drafts |
| **Dashboards** | Enable or disable dashboards, rename them, edit descriptions, set the navigation order |
| **Users & access** | Add users (administrator / viewer), enable or disable them, reset passwords (forces a change at next sign-in) |
| **Audit log** | Sign-ins, failed sign-ins, uploads, rejections, publications, rollbacks, configuration and user changes |
| **Settings** | Company and platform name (also shown on exports), currency label, session length |

Publishing a version with failed checks requires explicit acknowledgement, which is recorded in
the audit log. Viewers can open each dashboard's reconciliation report from its header badge.

## Data issues, team communication and payment requests

**Data issues** (`/issues`, data administrators): every finding from validating the published source
workbooks, plus figures that disagree between workbooks, with the sheet/cell or rows to correct, what is
wrong, numbered fix steps and the dashboards affected. Each issue has a status (Open → In progress →
Fixed in file / Accepted), an assignee and a message thread. "Re-check files" re-validates the stored
source files; "Download issue log (Excel)" gives the team a formatted log with a "Cells to fix" sheet.
When a corrected workbook is uploaded and published, findings that no longer occur are listed as cleared.
Assignees who are not data administrators see their issues under *My data issues*.

**Team communication**: assigning an issue or writing `@Full Name` in a message notifies that user
(bell icon, top right). Optionally, connect a Microsoft Teams channel in *Settings → Microsoft Teams
channel* (Teams channel → Workflows → "Post to a channel when a webhook request is received"); issue
assignments, resolutions and payment requests are then posted as cards with an "Open" button.

**Payment requests** (`/payments`): users with the *Submit payment requests* right (procurement) submit a
request with vendor, invoice/PO, amount, due date and supporting files (PDF, Excel, Word, images, e-mails;
20 MB each). Users with *Review & approve payments* (finance) see all requests, download/preview files,
and start review, return for information, reject, approve and mark as paid (payment reference required).
Every step is on the request's timeline, the other party is notified, and the register exports to Excel.
Files are stored under `$HULUL_DATA_DIR/payment-files` (on Render, the persistent disk).

## AI assistant (Hulul AI)

Chat and two-way voice assistant over the data each person may see, with provider keys, routing, spend limits,
monitoring, knowledge base and owner instructions managed by the AI owner. See
[`docs/ai-operations.md`](docs/ai-operations.md) (operator guide) and [`docs/ai-assistant-plan.md`](docs/ai-assistant-plan.md)
(design, decisions, phase reports).

## Dashboards: shared capabilities

- **Filters.** All filters work together and recalculate KPIs, charts and tables. Active filters are shown as removable chips, and Reset restores the defaults.
- **Drill-down.** Charts are clickable (bucket → filter, month → select, vendor/customer → detail drawer with history, lines and a statement export).
- **Tables.** Search across all columns, sort any column, paginate (10–250 rows), with filtered totals in the footer.
- **Download Excel.** Every dashboard and drill-down generates a formatted workbook on demand. It contains a Summary sheet (key figures, filters applied, source version and validation status, notes) plus summary and detail sheets with number formats, frozen headers, autofilters, and live `SUBTOTAL` totals. Every download reflects the current filters.
- **Light and dark themes**, responsive layout from desktop to phone, printable pages.

## Testing

```bash
npm test
```

To also run the reconciliation tests, point `HULUL_FIXTURES` at a folder containing the source
workbooks (named `ap*.xlsx`, `ar*.xlsm`, `kpi*.xlsx`, `cf*.xlsx`, `unbilled*.xlsx`, `poc*.xlsx`):

```bash
HULUL_FIXTURES=/secure/workbooks npm test
```

The browser functional suite runs against a running server with the workbooks published:

```bash
E2E_BASE_URL=http://localhost:4000 E2E_ADMIN_EMAIL=admin@company.com E2E_ADMIN_PASSWORD='…' HULUL_FIXTURES=/secure/workbooks npm run test:e2e
```

## Data protection

- Source workbooks are confidential. `.gitignore` excludes `*.xlsx`, `*.xlsm` and the `data/` folder, so no financial data is committed.
- All data endpoints require authentication; administration endpoints require the administrator role.
- Passwords are hashed with scrypt. Session tokens are random, and only their hash is stored. Cookies are httpOnly and SameSite=Lax (plus Secure in production). Sign-in failures are throttled.
- Uploads must be real `.xlsx`/`.xlsm` packages (checked by signature), are limited to 60 MB, and are parsed one at a time.

See [`docs/completion-reports.md`](docs/completion-reports.md) for the per-dashboard completion
and reconciliation reports.
