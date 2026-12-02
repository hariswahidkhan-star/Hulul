/**
 * Data issues register: every validation finding on the published source workbooks, plus figures
 * that disagree between workbooks, turned into actionable issues for the finance team — where it is,
 * what is wrong, how to fix it in the file — with a tracked status and notes.
 *
 * An issue is identified by `<dashboard>:<check id>` (or `cross:<figure>`), so its status and notes
 * carry over to the next upload. When a corrected workbook is uploaded and published and the check no
 * longer fires, the issue is reported as cleared by that version.
 */
import type { CrossCheck, ModuleId, ValidationCheck } from '../shared/types';
import { MODULES } from '../shared/modules';
import { db, nowIso } from './db';
import { getReport, publishedCrossChecks, publishedFor } from './datasets';
import { mentioned, notify, postTeams, resolvePerson } from './notify';

export type IssueSeverity = 'error' | 'warning' | 'note';
export type IssueStatus = 'open' | 'in_progress' | 'resolved' | 'accepted';
export const ISSUE_STATUSES: IssueStatus[] = ['open', 'in_progress', 'resolved', 'accepted'];

export interface DataIssue {
  key: string;
  moduleId: ModuleId | 'cross';
  workbook: string;
  fileName: string;
  version: number | null;
  severity: IssueSeverity;
  category: string;
  title: string;
  problem: string;
  location: string;
  items: { ref: string; note: string }[];
  expected: number | string | null;
  actual: number | string | null;
  difference: number | null;
  fix: string[];
  impact: string;
  status: IssueStatus;
  assignee: string | null;
  firstSeenAt: string;
  updatedAt: string | null;
  updatedBy: string | null;
  notes: { at: string; user: string; text: string }[];
}

export interface ClearedIssue {
  key: string;
  workbook: string;
  title: string;
  clearedBy: string;
  status: IssueStatus;
}

interface Guide {
  location?: string;
  fix: string[];
  impact: string;
  /** Override severity, e.g. a "note" that still needs a correction in the file. */
  severity?: IssueSeverity;
}

/** How to resolve each known finding in the source workbook. */
const GUIDE: Record<string, Guide> = {
  // ---------------------------------------------------------------- AP
  'ap-aging:source.top10': {
    location: 'Sheet "AP Dashboards Working", cells A4:B13 (Top 10 vendors block)',
    fix: [
      'The current formula ranks each vendor × aging-bucket line separately (SORT(UNIQUE(FILTER(name, value)))), so a vendor with balances in several buckets appears more than once and smaller vendors are pushed out.',
      'Replace it with a ranking of the total per vendor, e.g. build a helper list of UNIQUE vendors for the month, total each with SUMIFS(Value, Vendor, vendor, Month, month), then SORTBY that list by the total descending and TAKE the first 10.',
      'Check that every vendor appears only once and that the 10 amounts agree with the platform’s AP dashboard (Top 10 vendors chart).',
    ],
    impact: 'Top 10 vendors chart on the AP dashboard. The platform already ranks by vendor; the workbook shows a different list.',
  },
  'ap-aging:source.label': {
    location: 'Sheet "AP Dashboards", cell S10',
    fix: ['Change the caption "LM Advances (Included)" to "Total payable OS — last month" (the card shows last month’s total payables, not advances).'],
    impact: 'Presentation only — no figure changes.',
  },
  // ---------------------------------------------------------------- AR
  'ar-aging:completeness.custType': {
    location: 'AR aging extract — column "Customer Type 1 Desctiption" (rows listed below)',
    fix: [
      'Populate the customer type for the listed customers (Madar Foods / Madar Foods Co.) in the customer master in SAP so the extract carries it.',
      'If the extract cannot be re-run, fill the "Customer Type 1 Desctiption" cell on each listed row with the correct type.',
    ],
    impact: 'These balances appear as "Unclassified" in the AR customer-type split instead of their real category.',
  },
  'ar-aging:completeness.retentionBuckets': {
    location: 'Retention table — row(s) listed below; compare the aging bucket columns with "Total Grand" (the workbook’s own "Column1" check column flags the same row)',
    fix: [
      'For the listed row, the aging bucket columns add up to less than "Total Grand". Re-age the retention balance so every amount sits in a bucket, or correct "Total Grand" if it is the bucket split that is right.',
      'After the fix, the "Column1" check column on that row should show 0.',
    ],
    impact: 'Retention aging by bucket on the AR dashboard is understated by the gap; retention totals use "Total Grand" and are not affected.',
  },
  'ar-aging:source.retentionAging': {
    location: 'Sheet "AR Dashboards Working", retention aging block from B49 (lookup formulas)',
    fix: [
      'The formulas look the month up as the 1st of the month (EOMONTH(B2,-1)+1) but the retention table stores the month as a month-end date (e.g. 31-Oct-2026), so nothing matches and every bucket returns 0.',
      'Change the lookup key to the month-end date (EOMONTH(B2,0)), or convert the retention table’s Month column to 1st-of-month dates — use the same convention in both places.',
      'The block total should then equal the retention total for the month (see “Platform figure” below).',
    ],
    impact: 'The workbook’s retention aging shows zero; the platform shows the correct aged retention.',
  },
  'ar-aging:source.piRange': {
    location: 'Sheet "AR Dashboards Working", pie chart series C73:C78',
    fix: ['Extend the customer-type pie chart’s data range to include every customer-type row (INDUSTRIAL is below row 78), or base the chart on a dynamic range / table.'],
    impact: 'The workbook’s customer-type pie chart leaves out INDUSTRIAL; the platform shows every type.',
  },
  // ---------------------------------------------------------------- KPIs
  'financial-kpis:source.dayBasis': {
    location: 'Sheet "Workings for DB", cells F43:I44 and F50:I50 (DSO, DPO, DIO for the YTD periods)',
    fix: [
      'The YTD formulas multiply by a fixed 182 days whatever the period (Oct YTD has 304 days), which understates DSO, DPO and DIO from July onwards.',
      'Replace 182 with the days elapsed in the period, e.g. (period end date − DATE(year,1,1) + 1), or confirm with Finance that a fixed half-year basis is intended and label it on the dashboard.',
      'Once decided, tell the platform administrator so the dashboard’s default day basis matches (toggle "Working-capital day basis").',
    ],
    impact: 'DSO, DPO, DIO and the cash conversion cycle for YTD periods.',
  },
  // ---------------------------------------------------------------- Cash flow
  'cash-flow:source.zeroed': {
    location: 'Sheet "DB - CF 4 CEO" — cell(s) listed below',
    fix: [
      'The cell multiplies a typed amount by zero (e.g. =110203.54*0), so the payment is removed from the forecast while the amount stays hidden in the formula.',
      'If the payment is not expected, clear the cell (enter 0) and add a comment explaining why. If it is expected, remove “*0” so it is included.',
    ],
    impact: 'Payments and closing cash for the month concerned on the Cash Flow dashboard.',
  },
  'cash-flow:source.bankVsStatement': {
    location: 'Sheet "DB - CF 4 CEO" — bank position block and the statement opening balance (cells listed below)',
    fix: [
      'The bank position closing balance and the statement’s opening balance for the first forecast month should be the same figure but differ slightly.',
      'Link the statement opening cell to the bank block’s "Closing balance 1" (or vice versa) instead of typing it, so they cannot drift apart.',
    ],
    impact: 'Opening and closing cash for the forecast months (small difference).',
  },
  'cash-flow:source.unnamed': {
    location: 'Sheet "DB - CF 4 CEO" — unbilled schedule, customer column (cells listed below)',
    fix: ['Enter the customer name for each listed schedule line.'],
    impact: 'These lines appear as "(unnamed)" in the billing outlook on the Cash Flow dashboard.',
  },
  'cash-flow:info.nonLedger': {
    location: 'Sheet "DB - CF 4 CEO" — statement months not derived from the receipts/payments ledgers',
    fix: ['No correction required. For transparency, consider marking typed adjustments in the statement (e.g. cell comment or colour) so reviewers can tell them from ledger figures.'],
    impact: 'None — information only.',
  },
  // ---------------------------------------------------------------- Unbilled
  'unbilled-revenue:source.pivotStale': {
    location: 'Sheet "Summary Ageing …" — the summary pivot table (bucket columns)',
    fix: [
      'The pivot was not refreshed after the ledger’s aging columns were updated, so three bucket columns differ from the ledger (the grand total agrees).',
      'Click inside the pivot → PivotTable Analyze → Refresh (or Data → Refresh All) and save the workbook.',
      'Consider enabling "Refresh data when opening the file" in the PivotTable options.',
    ],
    impact: 'The workbook’s summary by age bucket; the platform ages from the ledger and is not affected.',
  },
  'unbilled-revenue:info.control': {
    location: 'Sheet "Summary Ageing …", the typed control balance below the pivot',
    fix: ['Replace the typed control figure with a formula (e.g. =GETPIVOTDATA or =SUM of the ledger amount column) so it always equals the ledger.'],
    impact: 'Control figure only; also the source of the small difference in the cross-workbook unbilled balance.',
    severity: 'note',
  },
  'unbilled-revenue:source.nameVariants': {
    location: 'Unbilled ledger — column "Customer Name/Proj Name" (rows listed below)',
    fix: [
      'The same customer is entered with two spellings, so it is reported as two customers.',
      'Correct the name in the source (SAP customer/project master or the extract) to one spelling, then re-run the extract; or correct the listed cells directly.',
    ],
    impact: 'Customer ranking and customer totals on the Unbilled Revenue dashboard.',
  },
  // ---------------------------------------------------------------- POC
  'projects-poc:source.overrides': {
    location: 'Sheet "Project Controls Sheet_All" — cell(s) listed below',
    fix: [
      'These cells do not use the standard POC formula used on every other project: manual deductions are typed into the unbilled formula, and/or a POC % is typed in.',
      'Confirm with the project controller whether each adjustment is intended. If not, restore the standard formula shown for each cell.',
      'If intended, keep the adjustment but document it (cell comment with reason and approver), or move it to a separate adjustment column so it is visible.',
    ],
    impact: 'Unbilled balance, revenue recognised and the month’s revenue for the affected projects (Projects & POC dashboard; also flows into the unbilled balance used in the KPI and Cash Flow workbooks).',
  },
  'projects-poc:source.noEstimate': {
    location: 'Sheet "Project Controls Sheet_All" — "EAC Cost" column (cells listed below)',
    fix: ['Enter the estimate-at-completion cost for each listed project. Without it the POC formula shows "No Estimation" and recognises 100% of the contract value as revenue.'],
    impact: 'Revenue recognised and unbilled for the listed projects.',
    severity: 'warning',
  },
  'projects-poc:info.over100': {
    location: 'Sheet "Project Controls Sheet_All" — rows listed below',
    fix: ['Review the EAC cost for each listed project: cost to date has reached or passed the estimate. Update the EAC if the project is expected to cost more, and assess whether a loss provision is required.'],
    impact: 'Revenue is capped at contract value; margin on these projects may be overstated if EAC is out of date.',
  },
  'projects-poc:info.revenueMonth': {
    location: 'Sheet "Summary" vs the register’s monthly revenue recognition block',
    fix: ['No separate correction — this difference is caused by the manual adjustments listed under “Project cells that deviate from the standard POC formulas”. Resolving those removes the difference.'],
    impact: 'Revenue for the month (booked vs POC movement).',
  },
  'projects-poc:source.pyMonthly': {
    location: 'Sheet "Income Statement_2026" — prior-year month column for the stream(s) named',
    fix: ['No correction in the 2026 file. If single-month comparisons are needed, restate the 2025 monthly figures by stream after the reclassification.'],
    impact: 'Prior-year single-month comparison for the stream(s) named.',
  },
  'projects-poc:source.scenarioOpex': {
    location: 'Sheet "Income Statement_2026", cells H10:L11 (scenario S&D and G&A)',
    fix: ['Replace the fixed “÷ 10 × 2” with the actual months elapsed and remaining (e.g. ÷ MONTH(reporting date) × (12 − MONTH(reporting date))), so the scenario stays right as the year progresses.'],
    impact: 'Full-year operating expense in the scenario analysis.',
  },
};

const CROSS_GUIDE: Record<string, Guide> = {
  'unbilled-balance': {
    fix: [
      'The unbilled revenue (contract assets) balance for the month is reported with different values by the workbooks listed below. They should all show the same balance.',
      'Treat the POC project register / unbilled ledger as the source of truth unless Finance decides otherwise, and update the other workbook(s) — typically the typed contract-assets input in the KPI workbook ("Source Data" balance sheet) — to that figure.',
      'Where the difference is a few riyals, it is rounding in a typed figure: link the cell to the source instead of typing it.',
    ],
    impact: 'Unbilled revenue KPI and DSO (KPI dashboard), unbilled balance on the POC, Cash Flow and Unbilled dashboards.',
  },
};

const GENERIC: Record<string, Guide> = {
  completeness: { fix: ['Complete the missing or inconsistent values in the source rows described, then upload the corrected workbook.'], impact: 'Figures on the related dashboard.' },
  reconciliation: { fix: ['Find why the workbook’s own figure differs from the recomputed one (typed value, broken link or formula range) and correct it, then upload the corrected workbook.'], impact: 'Figures on the related dashboard.' },
  structure: { fix: ['Restore the expected sheet/column layout (see the detail), then upload the corrected workbook.'], impact: 'The dashboard cannot be fully built from this file.' },
  'source-issue': { fix: ['Review the workbook logic described and correct it, or confirm it is intended (set status to “Accepted” with a note).'], impact: 'See detail.' },
};

const severityOf = (c: ValidationCheck): IssueSeverity => (c.status === 'fail' ? 'error' : c.status === 'warn' ? 'warning' : 'note');
const SEV_RANK: Record<IssueSeverity, number> = { error: 0, warning: 1, note: 2 };
const fmt = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

interface StateRow { issue_key: string; status: IssueStatus; assignee: string | null; first_seen_at: string; last_seen_dataset: number | null; updated_at: string | null; updated_by: string | null }

function crossIssues(): Omit<DataIssue, 'status' | 'assignee' | 'firstSeenAt' | 'updatedAt' | 'updatedBy' | 'notes'>[] {
  const all = publishedCrossChecks();
  const byKey = new Map<string, (CrossCheck & { moduleId: string; version: number })[]>();
  for (const c of all) {
    if (!byKey.has(c.key)) byKey.set(c.key, []);
    byKey.get(c.key)!.push(c);
  }
  const out: ReturnType<typeof crossIssues> = [];
  for (const [key, items] of byKey) {
    if (items.length < 2) continue;
    const values = items.map((i) => i.value);
    const spread = Math.max(...values) - Math.min(...values);
    if (spread <= 0.005) continue;
    const g = CROSS_GUIDE[key.split('@')[0]] ?? GENERIC.reconciliation;
    const names = items.map((i) => MODULES.find((m) => m.id === i.moduleId)?.shortTitle ?? i.moduleId);
    out.push({
      key: `cross:${key}`,
      moduleId: 'cross',
      workbook: names.join(' vs '),
      fileName: items.map((i) => `${publishedFor(i.moduleId)?.fileName ?? i.moduleId} (v${i.version})`).join(' · '),
      version: null,
      severity: spread > 1 ? 'warning' : 'note',
      category: 'cross-workbook',
      title: `${items[0].label} differs between workbooks — ${items[0].period}`,
      problem: `The same figure is reported with different values; the largest difference is ${fmt(spread)}.`,
      location: 'See the workbooks and cells listed below',
      items: items.map((i) => ({ ref: `${MODULES.find((m) => m.id === i.moduleId)?.shortTitle ?? i.moduleId}: ${i.source}`, note: fmt(i.value) })),
      expected: null,
      actual: null,
      difference: spread,
      fix: g.fix,
      impact: g.impact,
    });
  }
  return out;
}

/** Build the register from the published datasets, merging tracked status and notes. */
export function listIssues(): { issues: DataIssue[]; cleared: ClearedIssue[]; checkedAt: string } {
  const base: ReturnType<typeof crossIssues> = [];
  const seenDataset = new Map<string, number>();
  for (const m of MODULES) {
    const meta = publishedFor(m.id);
    if (!meta) continue;
    const report = getReport(meta.id);
    if (!report) continue;
    for (const c of report.checks) {
      if (c.status === 'pass' || c.status === 'skipped') continue;
      const key = `${m.id}:${c.id}`;
      const g = GUIDE[key] ?? GENERIC[c.category] ?? GENERIC['source-issue'];
      seenDataset.set(key, meta.id);
      base.push({
        key,
        moduleId: m.id,
        workbook: m.title,
        fileName: meta.fileName,
        version: meta.version,
        severity: g.severity && c.status !== 'fail' ? g.severity : severityOf(c),
        category: c.category,
        title: c.label,
        problem: c.detail ?? '',
        location: g.location ?? (c.source ? `Workbook reference: ${c.source}` : 'See detail'),
        items: c.items ?? (c.source ? [{ ref: c.source, note: c.label }] : []),
        expected: c.expected ?? null,
        actual: c.actual ?? null,
        difference: c.difference ?? null,
        fix: g.fix,
        impact: g.impact,
      });
    }
  }
  base.push(...crossIssues());

  // Track first-seen and the dataset the issue was last seen in.
  const now = nowIso();
  const ins = db.prepare('INSERT OR IGNORE INTO issue_state (issue_key, status, first_seen_at, last_seen_dataset) VALUES (?, \'open\', ?, ?)');
  const upd = db.prepare('UPDATE issue_state SET last_seen_dataset = ? WHERE issue_key = ?');
  for (const b of base) {
    ins.run(b.key, now, seenDataset.get(b.key) ?? null);
    if (seenDataset.has(b.key)) upd.run(seenDataset.get(b.key)!, b.key);
  }
  const states = new Map((db.prepare('SELECT * FROM issue_state').all() as unknown as StateRow[]).map((r) => [r.issue_key, r]));
  const notes = db.prepare('SELECT issue_key, at, user_email, text FROM issue_notes ORDER BY id').all() as { issue_key: string; at: string; user_email: string; text: string }[];
  const notesBy = new Map<string, DataIssue['notes']>();
  for (const n of notes) {
    if (!notesBy.has(n.issue_key)) notesBy.set(n.issue_key, []);
    notesBy.get(n.issue_key)!.push({ at: n.at, user: n.user_email, text: n.text });
  }

  const issues: DataIssue[] = base
    .map((b) => {
      const s = states.get(b.key)!;
      return { ...b, status: s.status, assignee: s.assignee, firstSeenAt: s.first_seen_at, updatedAt: s.updated_at, updatedBy: s.updated_by, notes: notesBy.get(b.key) ?? [] };
    })
    .sort((a, b) => SEV_RANK[a.severity] - SEV_RANK[b.severity] || a.workbook.localeCompare(b.workbook));

  // Previously tracked issues that no longer fire on the published data → cleared by a newer upload.
  const current = new Set(base.map((b) => b.key));
  const cleared: ClearedIssue[] = [];
  for (const s of states.values()) {
    if (current.has(s.issue_key)) continue;
    const [mod] = s.issue_key.split(':');
    const meta = mod !== 'cross' ? publishedFor(mod) : null;
    if (mod !== 'cross' && (!meta || meta.id === s.last_seen_dataset)) continue; // unpublished, not superseded
    cleared.push({
      key: s.issue_key,
      workbook: mod === 'cross' ? 'Cross-workbook' : MODULES.find((m) => m.id === mod)?.title ?? mod,
      title: s.issue_key.split(':').slice(1).join(':'),
      clearedBy: meta ? `${meta.fileName} (v${meta.version})` : 'current published data',
      status: s.status,
    });
  }
  return { issues, cleared, checkedAt: now };
}

const displayName = (a: string) => a.replace(/\s*<[^>]+>\s*$/, '');

export interface Actor { id: number; email: string; name: string }

/** Issues assigned to a user (by email or name). */
export function issuesFor(userId: number) {
  const r = listIssues();
  return { issues: r.issues.filter((i) => resolvePerson(i.assignee)?.id === userId), cleared: [], checkedAt: r.checkedAt };
}

export function isAssignee(key: string, userId: number): boolean {
  const s = db.prepare('SELECT assignee FROM issue_state WHERE issue_key = ?').get(key) as { assignee: string | null } | undefined;
  return !!s && resolvePerson(s.assignee)?.id === userId;
}

function issueCard(i: DataIssue, headline: string) {
  return {
    title: headline,
    subtitle: `${i.workbook} · ${i.fileName}${i.version != null ? ` (v${i.version})` : ''}`,
    text: i.problem.slice(0, 600),
    facts: [
      { title: 'Issue', value: i.title },
      { title: 'Severity', value: i.severity },
      { title: 'Where', value: [i.location, ...i.items.slice(0, 4).map((x) => x.ref)].join(' · ') },
      { title: 'Fix', value: i.fix[0] ?? '' },
      { title: 'Status', value: i.status.replace('_', ' ') },
      { title: 'Assigned to', value: i.assignee ? displayName(i.assignee) : 'Unassigned' },
    ],
    link: `/issues?focus=${encodeURIComponent(i.key)}`,
    linkTitle: 'Open the issue',
    accent: (i.severity === 'error' ? 'attention' : i.severity === 'warning' ? 'warning' : 'accent') as 'attention' | 'warning' | 'accent',
  };
}

export async function shareIssueToTeams(key: string, actor: Actor, message?: string) {
  const i = listIssues().issues.find((x) => x.key === key);
  if (!i) return { ok: false, error: 'Issue not found.' };
  const card = issueCard(i, `Data issue: ${i.title}`);
  if (message) card.text = `${actor.name}: ${message}\n\n${card.text}`;
  const r = await postTeams('issues', card);
  if (r.ok) db.prepare('INSERT INTO issue_notes (issue_key, at, user_email, text) VALUES (?, ?, ?, ?)').run(key, nowIso(), actor.email, `Shared to the Teams channel${message ? ` — ${message}` : ''}`);
  return r;
}

export function updateIssue(key: string, actor: Actor, patch: { status?: IssueStatus; assignee?: string | null; note?: string }) {
  const before = db.prepare('SELECT * FROM issue_state WHERE issue_key = ?').get(key) as StateRow | undefined;
  if (!before) return false;
  const now = nowIso();
  const user = actor.email;
  if (patch.status) db.prepare('UPDATE issue_state SET status = ?, updated_at = ?, updated_by = ? WHERE issue_key = ?').run(patch.status, now, user, key);
  if (patch.assignee !== undefined) db.prepare('UPDATE issue_state SET assignee = ?, updated_at = ?, updated_by = ? WHERE issue_key = ?').run(patch.assignee || null, now, user, key);
  const auto: string[] = [];
  const statusChanged = patch.status && patch.status !== before.status;
  const assigneeChanged = patch.assignee !== undefined && (patch.assignee || null) !== before.assignee;
  if (statusChanged) auto.push(`Status → ${patch.status!.replace('_', ' ')}`);
  if (assigneeChanged) auto.push(patch.assignee ? `Assigned to ${patch.assignee}` : 'Unassigned');
  const text = [auto.join(' · '), patch.note?.trim()].filter(Boolean).join(' — ');
  if (text) db.prepare('INSERT INTO issue_notes (issue_key, at, user_email, text) VALUES (?, ?, ?, ?)').run(key, now, user, text);

  // Tell the people involved: the assignee, everyone who has written on the issue, and anyone @mentioned.
  const issue = listIssues().issues.find((x) => x.key === key);
  if (issue && text) {
    const link = `/issues?focus=${encodeURIComponent(key)}`;
    const ids = new Set<number>();
    const assignee = resolvePerson(issue.assignee);
    if (assignee) ids.add(assignee.id);
    const writers = db.prepare('SELECT DISTINCT user_email FROM issue_notes WHERE issue_key = ?').all(key) as { user_email: string }[];
    for (const w of writers) { const p = resolvePerson(w.user_email); if (p) ids.add(p.id); }
    const ment = patch.note ? mentioned(patch.note) : [];
    for (const m of ment) ids.add(m.id);
    if (assigneeChanged && assignee) notify([assignee.id], actor.id, { title: `${actor.name} assigned you a data issue: ${issue.title}`, body: `${issue.workbook} — ${issue.location}`, link });
    for (const m of ment) notify([m.id], actor.id, { title: `${actor.name} mentioned you on: ${issue.title}`, body: patch.note!.slice(0, 300), link });
    const rest = [...ids].filter((id) => !(assigneeChanged && assignee && id === assignee.id) && !ment.some((m) => m.id === id));
    notify(rest, actor.id, { title: `${actor.name} updated: ${issue.title}`, body: text.slice(0, 300), link });
    if (assigneeChanged && issue.assignee) void postTeams('issues', issueCard(issue, `Data issue assigned to ${displayName(issue.assignee)} by ${actor.name}`));
    else if (statusChanged && (patch.status === 'resolved' || patch.status === 'accepted')) void postTeams('issues', issueCard(issue, `Data issue ${patch.status === 'resolved' ? 'fixed in the file' : 'accepted'} by ${actor.name}`));
  }
  return true;
}

// ------------------------------------------------------------------ Excel issue log

const SEV_LABEL: Record<IssueSeverity, string> = { error: 'Error', warning: 'Warning', note: 'Note' };
const SEV_FILL: Record<IssueSeverity, string> = { error: 'FFF8D7D7', warning: 'FFFFF1CC', note: 'FFE3EDFB' };
const STATUS_LABEL: Record<IssueStatus, string> = { open: 'Open', in_progress: 'In progress', resolved: 'Resolved', accepted: 'Accepted (no change)' };

export async function issuesWorkbook(company: string, user: string): Promise<Buffer> {
  const ExcelJS = (await import('exceljs')).default;
  const { issues, cleared } = listIssues();
  const wb = new ExcelJS.Workbook();
  wb.creator = `${company} Financial Intelligence`;
  wb.created = new Date();
  const navy = 'FF0D1320';
  const head = (ws: import('exceljs').Worksheet, row: number) => {
    const r = ws.getRow(row);
    r.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    r.alignment = { vertical: 'middle', wrapText: true };
    r.height = 30;
    r.eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: navy } }; });
  };
  const num = (v: number | string | null) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v ?? '');

  // Summary
  const s = wb.addWorksheet('Summary', { views: [{ showGridLines: false }] });
  s.columns = [{ width: 34 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 14 }];
  s.getCell('A1').value = `${company} — Source workbook issue log`;
  s.getCell('A1').font = { bold: true, size: 16 };
  s.getCell('A2').value = `Generated ${new Date().toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })} by ${user}. Findings from validating the published source workbooks against their own figures and against each other.`;
  s.getCell('A2').alignment = { wrapText: true };
  s.mergeCells('A2:E2');
  s.getRow(2).height = 32;
  s.addRow([]);
  s.addRow(['Workbook', 'Errors', 'Warnings', 'Notes', 'Still open']);
  head(s, 4);
  const books = Array.from(new Set(issues.map((i) => i.workbook)));
  for (const b of books) {
    const xs = issues.filter((i) => i.workbook === b);
    s.addRow([b, xs.filter((i) => i.severity === 'error').length, xs.filter((i) => i.severity === 'warning').length, xs.filter((i) => i.severity === 'note').length, xs.filter((i) => i.status === 'open' || i.status === 'in_progress').length]);
  }
  const tr = s.addRow(['Total', issues.filter((i) => i.severity === 'error').length, issues.filter((i) => i.severity === 'warning').length, issues.filter((i) => i.severity === 'note').length, issues.filter((i) => i.status === 'open' || i.status === 'in_progress').length]);
  tr.font = { bold: true };
  tr.eachCell((c) => { c.border = { top: { style: 'thin' } }; });
  s.addRow([]);
  for (const line of [
    'How to use this log',
    '1. Work through the "Issue log" sheet from the top (errors and warnings first). Each row says where the problem is, what is wrong and how to fix it in the source file.',
    '2. The "Cells to fix" sheet lists every individual cell or row involved, so the person correcting the file can go straight to it.',
    '3. Record progress in the platform (Administration → Data issues) or in the Status / Assigned to columns here.',
    '4. Upload the corrected workbook in Data sources and publish it; issues that no longer occur are marked as cleared automatically.',
  ]) {
    const r = s.addRow([line]);
    s.mergeCells(`A${r.number}:E${r.number}`);
    r.alignment = { wrapText: true, vertical: 'top' };
    r.height = line.startsWith('How') ? 18 : 30;
    if (line.startsWith('How')) r.font = { bold: true };
  }

  // Issue log
  const ws = wb.addWorksheet('Issue log', { views: [{ state: 'frozen', ySplit: 1, xSplit: 2 }] });
  ws.columns = [
    { header: 'No.', key: 'n', width: 6 },
    { header: 'Severity', key: 'sev', width: 11 },
    { header: 'Status', key: 'status', width: 16 },
    { header: 'Workbook', key: 'wb', width: 24 },
    { header: 'File (version)', key: 'file', width: 22 },
    { header: 'Issue', key: 'title', width: 38 },
    { header: 'Where in the file', key: 'loc', width: 40 },
    { header: 'What is wrong', key: 'problem', width: 60 },
    { header: 'Workbook / expected', key: 'exp', width: 16 },
    { header: 'Platform / actual', key: 'act', width: 16 },
    { header: 'Difference', key: 'diff', width: 14 },
    { header: 'How to fix', key: 'fix', width: 70 },
    { header: 'Impact on dashboards', key: 'impact', width: 40 },
    { header: 'Assigned to', key: 'who', width: 18 },
    { header: 'Latest note', key: 'note', width: 40 },
  ];
  head(ws, 1);
  issues.forEach((i, idx) => {
    const last = i.notes[i.notes.length - 1];
    const r = ws.addRow({
      n: idx + 1, sev: SEV_LABEL[i.severity], status: STATUS_LABEL[i.status], wb: i.workbook,
      file: i.version != null ? `${i.fileName} (v${i.version})` : i.fileName,
      title: i.title, loc: i.location + (i.items.length ? `\n${i.items.slice(0, 6).map((x) => '• ' + x.ref).join('\n')}${i.items.length > 6 ? `\n… ${i.items.length - 6} more on "Cells to fix"` : ''}` : ''),
      problem: i.problem, exp: num(i.expected), act: num(i.actual), diff: i.difference ?? '',
      fix: i.fix.map((f, k) => `${k + 1}. ${f}`).join('\n'), impact: i.impact, who: i.assignee ?? '',
      note: last ? `${last.text} (${last.user}, ${last.at.slice(0, 10)})` : '',
    });
    r.alignment = { wrapText: true, vertical: 'top' };
    r.getCell('sev').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SEV_FILL[i.severity] } };
    r.getCell('sev').font = { bold: true };
    for (const k of ['exp', 'act', 'diff']) if (typeof r.getCell(k).value === 'number') r.getCell(k).numFmt = '#,##0.00;[Red](#,##0.00)';
    r.getCell('status').dataValidation = { type: 'list', allowBlank: false, formulae: [`"${Object.values(STATUS_LABEL).join(',')}"`] };
    r.eachCell((c) => { c.border = { bottom: { style: 'hair', color: { argb: 'FFCFD4DC' } } }; });
  });
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columns.length } };

  // Cells to fix
  const cs = wb.addWorksheet('Cells to fix', { views: [{ state: 'frozen', ySplit: 1 }] });
  cs.columns = [
    { header: 'Issue no.', key: 'n', width: 9 },
    { header: 'Workbook', key: 'wb', width: 24 },
    { header: 'File', key: 'file', width: 22 },
    { header: 'Sheet / cell / row', key: 'ref', width: 46 },
    { header: 'What to check', key: 'note', width: 90 },
    { header: 'Issue', key: 'title', width: 40 },
    { header: 'Done', key: 'done', width: 8 },
  ];
  head(cs, 1);
  issues.forEach((i, idx) => {
    for (const it of i.items) {
      const r = cs.addRow({ n: idx + 1, wb: i.workbook, file: i.fileName, ref: it.ref, note: it.note, title: i.title, done: '' });
      r.alignment = { wrapText: true, vertical: 'top' };
      r.getCell('done').dataValidation = { type: 'list', allowBlank: true, formulae: ['"Yes,No"'] };
    }
  });
  cs.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cs.columns.length } };

  if (cleared.length) {
    const cl = wb.addWorksheet('Cleared');
    cl.columns = [{ header: 'Workbook', key: 'wb', width: 26 }, { header: 'Check', key: 't', width: 40 }, { header: 'Cleared by upload', key: 'by', width: 34 }];
    head(cl, 1);
    for (const c of cleared) cl.addRow({ wb: c.workbook, t: c.title, by: c.clearedBy });
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
