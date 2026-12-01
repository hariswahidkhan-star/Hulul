# Dashboard completion reports

Testing date: 1 December 2026. Source workbooks: October 2026 month-end versions supplied by Finance.

Every figure below was verified in three ways:

1. **Automated reconciliation** that runs on every upload. It compares the platform engine with the evaluated cells of the uploaded workbook's own report sheets.
2. **Unit and reconciliation tests** (`npm test`). They assert the October figures to the cent (KPIs to 12 decimal places).
3. **A browser functional suite.** It drives the production build: filters, combined filters, search, sort, drill-down, Excel downloads (re-opened and compared with the screen), the admin flow, access control and mobile layout. Result: **46 of 46 checks passed**.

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

---

## Platform and admin panel

| Area | Tested |
|---|---|
| Authentication | Sign-in, wrong password, throttling, sign-out, forced password change for temporary passwords, unauthenticated API → 401 |
| Roles | Viewer blocked from admin pages and admin API (403); admin cannot demote or disable themselves; at least one admin is always kept |
| Data sources | Upload via UI → parse → validation report → publish → version history (v2 Live, v1 Archived) → rollback to v1 → invalid file rejected with message; source workbook download |
| Dashboards config | Disable → removed from navigation; re-enable; rename and reorder |
| Responsiveness | 1440 px desktop and 390 px phone, no horizontal page overflow on any page |
| Errors | No uncaught browser errors across the full suite |

## Queued for the next phase

Received, but not yet analysed or built: **Cash Flow (V.3)**, **Unbilled Revenue Ageing (31 Jul 2026)** and
**POC (31.10.2026) with Analysis**. Each will follow the same process: full workbook review → parser with
reconciliation → engine → dashboard → completion report.
