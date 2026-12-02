/**
 * Server-side redaction for the "summary" access level: record-level data is removed before the
 * dataset leaves the server, so a summary user cannot obtain it from the API either.
 * Aggregate figures (and therefore every KPI and chart) are unchanged.
 */
import type { AnyDataset, CashFlowDataset, PocDataset, UnbilledDataset, UnbilledRow } from '../shared/types';

export function redactForSummary(ds: AnyDataset): AnyDataset {
  switch (ds.kind) {
    case 'cash-flow': {
      const d: CashFlowDataset = { ...ds, transactions: [], collections: null, vendorPayments: null };
      return d;
    }
    case 'unbilled-revenue': {
      // Collapse ledger entries to customer × project × type × document type × posting month.
      const m = new Map<string, UnbilledRow>();
      for (const r of ds.rows) {
        const k = [r.customer, r.wbs, r.project, r.type, r.subType, r.docType, r.period].join('\u0001');
        const e = m.get(k);
        if (!e) {
          m.set(k, { ...r, docNumber: '', text: '', postingDate: r.period ? `${r.period}-01` : null, buckets: { ...r.buckets } });
        } else {
          e.amount += r.amount;
          for (const [b, v] of Object.entries(r.buckets)) e.buckets[b] = (e.buckets[b] ?? 0) + v;
        }
      }
      const d: UnbilledDataset = { ...ds, rows: Array.from(m.values()) };
      return d;
    }
    case 'projects-poc': {
      const d: PocDataset = { ...ds, projects: ds.projects.map((p) => ({ ...p, pmComments: '', overrides: p.overrides.map((o) => ({ ...o, formula: '' })) })) };
      return d;
    }
    default:
      return ds; // AP, AR and KPI datasets hold aggregated balances only
  }
}
