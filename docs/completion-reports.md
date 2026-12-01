# Dashboard completion reports

Testing date: 1 December 2026. Source workbooks: October 2026 month-end versions supplied by Finance.

Every figure below was verified in three ways:

1. **Automated reconciliation** that runs on every upload. It compares the platform engine with the evaluated cells of the uploaded workbook's own report sheets.
2. **Unit and reconciliation tests** (`npm test`). They assert the October figures to the cent (KPIs to 12 decimal places).
3. **A browser functional suite.** It drives the production build: filters, combined filters, search, sort, drill-down, Excel downloads (re-opened and compared with the screen), the admin flow, access control and mobile layout. Result: **73 of 73 checks passed** across all six dashboards.

Unit and reconciliation tests: **35 of 35 passed** (`npm test` with `HULUL_FIXTURES`).

---

## 1. Accounts Payable Aging

| Item | Detail |
|---|---|
| Source file | `AP Aging Analysis October 2026.xlsx` |
| Worksheets reviewed | Month Wise Aging (pivot) · Vendor Wise Aging (pivot) · Account Wise Aging (2 pivots) · AP Dashboards (4 charts, KPI cards) · AP Dashboards Working (formulas) · AP Aging Jan-2025 To Jun-2026 x (source table, 5,888 rows) |
| Calculations implemented | Payables net of advances `SUMIFS(Value, Month)` · Advances `−SUMIFS(Value<0)` · Total payable OS `SUMIFS(Value>0)` · Previous month (preceding snapshot, `EOMONTH(m,−2)+1`) · 9 day-wise buckets · 5 bucket groups (≤90 / 91–180 / 181–360 / 361–720 / 721+) · G/L category split · Top 10 vendors + "Other payables (advances adjusted)" · Month-on-month total and % change · Month × bucket matrix · Bucket × G/L matrix · Over-90 balance and share |
| Filters (all tested) | As-at month · Comparison month · Category (G/L, multi) · Aging bucket (multi) · Vendor (multi, searchable) · Balance type (all / payables / advances) · Trend range from/to · Table search · Reset · Removable filter chips |
| Charts and KPIs | 5 KPI cards with comparison · Payables trend (click selects month) · Aging profile current vs comparison, grouped/detailed (click filters bucket) · Top 10 vendors (click opens drill-down) · Category breakdown (click filters) · Vendor-wise aging table · Month-on-month heat matrix · Account-wise aging · Vendor drill-down drawer (history, lines, statement export) |
| Excel export | 9 sheets: Summary, Aging by Bucket, Aging Groups, Vendor Aging, Top 10 Vendors, Month-wise Aging, Account-wise Aging, Detail (selected month), Detail (all months). Filtered export verified: key figure and Vendor Aging total both 881,895.71 for Foreign × 91–180 days, equal to the dashboard and to pivot cell D11 |
| Reconciliation | **17 checks pass, 0 fail.** All 22 monthly totals equal the pivot grand totals to the cent. Oct-26: net 17,851,183.84 · advances 748,462.56 · total 18,599,646.40 · Sep-26 net 12,965,089.15 · all 9 buckets × 2 months · 5 groups · 3 categories |
| Source-workbook issues found | (1) *Top 10* ranks distinct (vendor, bucket amount) lines, so Faris Al Reem appears twice. The platform aggregates per vendor (8 of 10 names coincide). (2) The last-month total card is captioned "LM Advances (Included)" (typo) |
| Outstanding | None |
| Status | **Complete — tested** |

## 2. Accounts Receivable Aging

| Item | Detail |
|---|---|
| Source file | `AR Aging October 26.xlsm` |
| Worksheets reviewed | AR by Customer Type · Month on Month Aging · Aging Buckets 2025 · Aging Buckets RW (hidden) · AR Dashboards (4 charts) · AR Dashboards Working (formulas, 3 charts) · AR Aging 1-2025 To 5-2026 (source, 19,808 rows) · Retention Query (unpivot) · AR Aging 1-25 To 5-26 Retention (retention table, 304 rows) · Instructions |
| Calculations implemented | Receivable incl. retention `SUMIFS(Receivables, Month)` · Retention `SUMIFS(Retention[Total Grand], month)` · Net of retention · Previous month `EOMONTH(m,−1)` · 13 buckets · 5 groups (≤90 / 91–180 / 181–270 / 271–360 / 360+) · Customer-type split · Top 10 (by customer and receivable type, as the workbook ranks) + Other · Monthly trend and % change · Retention aging by bucket · Over-360 balance and share |
| Filters (all tested) | As-at month · Comparison month · Customer type · G/L account · Aging bucket · Customer (searchable) · Trend range · Search · Reset. Retention follows the same type, G/L, customer and bucket filters |
| Charts and KPIs | 5 KPI cards · Receivable and retention trend · Aging profile with Receivable/Retention and Grouped/13-bucket toggles · Top 10 (retention entries labelled) · Customer category · Customer-wise aging table · Month-on-month matrix with retention and net · Customer drill-down drawer |
| Excel export | 10 sheets incl. Customer Aging, Retention Detail and both detail levels. Verified: key figure and Customer Aging total = 35,426,192.97; Retention Detail total = retention card 11,944,431.14 |
| Reconciliation | **15 checks pass, 0 fail.** Oct-26: 35,426,192.97 / retention 11,944,431.14 / net 23,481,761.83 · Sep-26: 29,097,526.29 / 11,080,141.67 · 22-month series · 13 buckets × 2 months · 5 groups × 2 months · 7 customer types · Top 10 positions and amounts · Other 8,601,166.56 |
| Source-workbook issues found | (1) The **retention aging block always returns 0**: it looks up the 1st of the month while the retention table stores Sep/Oct as month-end dates. The platform matches by month, so retention aging now shows the 11.94M. (2) The **customer-type pie omits INDUSTRIAL** (1,405,237) because its series stops at row 78. (3) 22 rows (Madar Foods) have no customer type and are shown as "Unclassified". (4) Some retention rows' bucket columns don't sum to Total Grand (same as the workbook's own "Column1" check); totals use Total Grand, as the workbook does |
| Outstanding | None |
| Status | **Complete — tested** |

## 3. Financial KPIs

| Item | Detail |
|---|---|
| Source file | `KPIs Dashboard October 2026.xlsx` |
| Worksheets reviewed | KPIs Dashboard · Channel Wise Rev & GP Analysis (4 charts) · Channel Wise Revenue Split (2 pies) · Workings for DB (input table, KPI matrix, channel blocks) · Source Data (budget, cumulative actuals, forecast, 2025/2024 actuals, balance sheet) |
| Calculations implemented | Revenue growth · GP% · EBIT% · ROE · ROA · ROCE · asset turnover · DSO · DPO · DIO · cash conversion cycle · current/quick/cash ratios · WC turnover · receivable and unbilled balances. Channel YTD budget vs actual (revenue, cost, GP, GP%) · remaining-period budget vs forecast · expected full-year revenue and split vs prior year · reforecast column rebuilt from the channel period |
| Filters (all tested) | KPI period (2024, 2025, Jul–Oct 2026 YTD) · Channel period (Jan–Oct 2026) · Channels (multi) · Working-capital day basis (workbook 182 d / elapsed days) · Reset |
| Charts and KPIs | 5 headline ratio cards with LY · Receivable and unbilled cards · Working-capital cycle chart vs LY · Full KPI matrix across all periods · Liquidity and statement-input panels · Channel KPI cards · 4 budget/actual/forecast charts · Revenue split chart and table · Channel detail table. The workbook's pies are replaced by paired bars, which compare 5 channels more accurately |
| Excel export | Summary (all KPIs with LY) + KPI Matrix (numeric with per-row formats) + Channel YTD + Channel Remaining + Revenue Split + Financial Inputs. Verified: GP% 36.0235% and channel YTD revenue 91,278,348.11 |
| Reconciliation | **8 checks pass, 0 fail.** **104 of 104 KPI-matrix values** match the workbook (every ratio × every period) · 30 channel YTD figures · 30 remaining-period figures · 10 revenue-split figures |
| Source-workbook issues found | YTD DSO, DPO and DIO are multiplied by a **fixed 182 days** for every 2026 YTD period (Oct YTD is 304 days). Reproduced by default; an "Elapsed days" toggle shows the time-weighted values, and a notice explains the difference |
| Outstanding | Input-table rows for 2023–2025 and Material COGS are typed-in values in the workbook. They are ingested as supplied |
| Status | **Complete — tested** |

## 4. Cash Flow

| Item | Detail |
|---|---|
| Source file | `V.3 - Cash Flow 08022026 - Copy.xlsx` (29 sheets, 13 visible) |
| Worksheets used | DB - CF 4 CEO (statement, bank position, collection and payment pipelines, unbilled and expected billing/collection schedule) · A. Receipts 2026 (554 receipts) · A. Payments_2026 (1,163 payments) |
| Worksheets reviewed, not used | The AR Ageing, Customer Ageing, Vendor Ageing and Retention tabs duplicate the AR and AP modules; the hidden working tabs (SUMMARY, Sheet1/2, projections) feed the CEO sheet only through cells that are already ingested |
| Calculations implemented | Receipts and payments by category and month (`−SUMIFS` over the ledgers) · totals · net = receipts − payments · cumulative net from January · closing = opening + net · opening = prior closing · bank position (opening + receipts − payments) · pipeline and schedule totals |
| Filters (all tested) | Month range · receipt categories · payment categories · transaction type · search · Reset. Category filters show "opening + net of selected lines" |
| Charts, KPIs, drill-down | 5 KPI cards · receipts vs payments by month (click → that month's transactions) · closing balance trend · receipts and payments by category (click → transactions and counterparties) · full statement table with clickable lines · transactions explorer · current-month bank position, collections and vendor payment pipelines · billing outlook (expected billing vs collection by period) |
| Excel export | 10 sheets: Summary, Cash Flow Statement, Monthly Summary, Receipts/Payments by Category, Transactions, Collections Pipeline, Vendor Payments Pipeline, Billing Outlook, Bank Position. Verified closing balance 3,776,686.54 |
| Reconciliation | **8 checks pass, 0 fail.** **138 of 138** ledger-sourced statement cells equal the ledgers · 12 months × 4 identities · 11 month-to-month links · bank block · collections total 11,048,935.11 · unbilled schedule 56,866,760.37 |
| Source-workbook issues found | (1) November GOSI is `=110203.54*0`, so a value is zeroed. (2) The bank block's closing balance (2,452,187.04) is 0.50 above the statement's December opening. (3) Five unbilled-schedule lines have amounts but no customer name. (4) 36 non-zero statement cells are typed or come from the pipeline and forecast blocks rather than the ledgers (by design; carried as evaluated) |
| Status | **Complete — tested** |

## 5. Unbilled Revenue Aging

| Item | Detail |
|---|---|
| Source file | `Un-billed Revenue Ageing 31 Jul 2026.xlsx` (18 MB; ledger sheet declares ~932,000 formatted rows, 1,315 contain data) |
| Worksheets reviewed | Unbilled revenue_Data Jul 26 (ledger, 41 columns, 7 aging columns) · Summary Ageing 31 Jul 2026 (pivot) |
| Ingestion | Streaming reader (1.3 s, ~70 MB) instead of a full load (3.7 GB) |
| Calculations implemented | Pivot reproduction: Σ amount and Σ each aging column by customer · unbilled balance = −ledger amount (credit convention), stated on screen and in exports · groupings ≤90 / 91–365 / 366–730 / >730 · over-365 balance · net-unbilled vs billed-ahead positions · by project (WBS) · by posting month |
| Filters (all tested) | Customer · project (WBS) · aging bucket · type · document type · posting period from/to · search · Reset |
| Charts, KPIs, drill-down | 5 KPI cards · aging profile (click filters bucket) · top 10 customers (click → drill-down) · balance by posting month (click → period) · customer / project / ledger tables · customer and project drawers with entries |
| Excel export | Summary, Customer Aging, Project Aging, Aging Buckets, By Posting Period, Ledger Detail (ledger amount, balance and per-bucket split). Verified with a customer filter: export = dashboard = 28,632,522.09 |
| Reconciliation | **7 checks pass, 0 fail.** Ledger total −53,830,275.77 = pivot grand total = footer line · 53 customer rows agree · each entry's bucket split equals its amount |
| Source-workbook issues found | (1) **The summary pivot is stale.** Its grand total agrees, but three bucket columns differ (e.g. >730 days: pivot −20.11M vs ledger −20.42M), so it wasn't refreshed after the aging columns changed. (2) "Asad Al Khalij" and "ASAD AL KHALIJ" appear as two customers. (3) The control figure under the pivot (53,830,277.33) is 1.56 off |
| Status | **Complete — tested** |

## 6. Projects & POC (portfolio and P&L performance)

| Item | Detail |
|---|---|
| Source file | `POC (31.10.2026) with Analysis.xlsx` (23 sheets) |
| Worksheets used | Project Controls Sheet_All (197 projects, 183 columns) · Summary · Varaince Analysis · Income Statement_2026 |
| Worksheets reviewed, not used | Backlog, Budget/Actual/Forecast 2026, Actual 2024/2025, projections and billing/material/timesheet working tabs. They feed the register and P&L through cells already ingested |
| Calculations implemented | Cost to date `AG+AH+AI+AJ+AK` · POC % `AL/U` · revenue recognised `IF(POC<100%, POC×M, M)` · billed `AY+AZ` · unbilled `AW−BB` · unbilled movement · revenue booked for the month (billed + unbilled movement, as the Summary and P&L use) · POC revenue movement `AW−AV` · budget and EAC margins · remaining contract value · roll-ups by status group, region and category · monthly POC revenue and cost · P&L month / YTD / full-year (budget, forecast, actual, PY, variances with the workbook's sign convention) · revenue and cost by stream · region and business segments · scenario model with adjustable percentages |
| Header mapping | Register columns are found by date-format-aware header patterns, so next month's re-labelled headers still map |
| Filters (all tested) | Status group · status · region · category · customer · POC band · search; P&L view (month / YTD / full year) · scenario −% / +% |
| Charts, KPIs, drill-down | Portfolio KPIs · revenue vs billed by region · POC distribution (click filters) · top unbilled projects (click → project) · monthly POC revenue and cost · category table · project register · project drawer (contract, cost, margins, workbook adjustments, monthly recognition, PM comments); P&L KPIs · revenue by stream · GP by stream · income statement · stream tables · segments · scenarios |
| Excel export | Portfolio: Summary, Projects, By Group/Region/Category, Monthly Recognition, Adjustments. P&L: P&L, Revenue/Cost by Stream, Segments, Scenarios. Verified open-project unbilled 52,906,014.96 in both the summary and the project sheet |
| Reconciliation | **17 checks pass, 0 fail.** 197 projects × 5 computed fields · Summary rows for all three groups (billed, unbilled, revenue, cost, accrual) · totals: unbilled 56,866,760.37, billed 237,654,428.07, cost 203,177,397.63 · revenue streams sum to total (13 measures) · scenarios 14 of 14 (−5% revenue 106,829,055.44; +5% PBZ 9,899,446.97) |
| Source-workbook issues found | (1) **P-177's unbilled formula subtracts five typed adjustments** (`=AW33−BB33−97546.34−529483.24−44237.93−277009.48−956369.33`). (2) **P-177-01's POC % is typed as 0** instead of the formula. (3) Two definitions of "revenue for the month" (Summary/P&L vs register column AX) differ by 956,369.32 because of item (1). (4) Two projects have no EAC estimate, so the formula recognises 100% of contract value. (5) Seven projects have cost above EAC. (6) Scenario operating expenses assume exactly 10 elapsed months (`YTD/10×2`). (7) The prior-year monthly "Projects" revenue is negative because 2025 data was reclassified between streams. Items 1–2 are carried as explicit, visible adjustments so the totals equal the workbook |
| Status | **Complete — tested** |

## Cross-dashboard consistency

The admin control centre compares the same figure across published workbooks:

| Figure | Period | Values | Finding |
|---|---|---|---|
| Unbilled revenue balance | Oct-2026 | KPI 56,866,979.15 · POC 56,866,760.37 · Cash Flow 56,866,760.37 | KPI workbook is **218.78 higher** than POC and Cash Flow (which agree) |
| Unbilled revenue balance | Jul-2026 | KPI 53,830,277.33 · Unbilled ledger 53,830,275.77 | KPI workbook is 1.56 higher (same as the pivot's control cell) |

---

## Platform and admin panel

| Area | Tested |
|---|---|
| Authentication | Sign-in, wrong password, throttling, sign-out, forced password change for temporary passwords, unauthenticated API → 401 |
| Roles | Viewer blocked from admin pages and admin API (403); admin cannot demote or disable themselves; at least one admin is always kept |
| Data sources | Upload via UI → parse → validation report → publish → version history (v2 Live, v1 Archived) → rollback to v1 → invalid file rejected with message; source workbook download |
| Dashboards config | Disable → removed from navigation; re-enable; rename and reorder |
| Responsiveness | 1440 px desktop and 390 px phone; no horizontal page overflow on any of the 11 pages |
| Large files | 18 MB / 932k-row workbook ingested by streaming in about 1.3 s |
| Errors | No uncaught browser errors across the full suite |

## Outstanding

None of the supplied workbooks are outstanding. Decisions for Finance:
- Whether the platform should keep its corrected logic where the source workbooks are defective (AP top 10 per vendor, AR retention aging) or mirror the Excel exactly.
- Whether the P-177 manual unbilled adjustments and the P-177-01 typed POC % are intended.
- The 218.78 difference between the KPI workbook's October contract assets and the POC register.
