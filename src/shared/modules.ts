import type { ModuleMeta } from './types';

/** Catalogue of reporting modules (shared by API and client). */
export const MODULES: ModuleMeta[] = [
  {
    id: 'ap-aging',
    title: 'Accounts Payable Aging',
    shortTitle: 'AP Aging',
    category: 'Working Capital',
    description: 'Vendor payables, advances and aging profile across monthly snapshots.',
    icon: 'ArrowUpRight',
    sourceHint: 'AP Aging Analysis workbook (.xlsx) containing the AP aging extract table (Vendor, Customer Name, G/L Account, G/L Acc Text, Total Open Items, Local Currency, Month, Days Outstanding, Value).',
  },
  {
    id: 'ar-aging',
    title: 'Accounts Receivable Aging',
    shortTitle: 'AR Aging',
    category: 'Working Capital',
    description: 'Customer receivables, retention and collection risk by aging bucket.',
    icon: 'ArrowDownLeft',
    sourceHint: 'AR Aging workbook (.xlsx/.xlsm) containing the AR aging extract (Customer, Name 1, General Ledger Account, Customer Type 1 Desctiption, Month, Aging Buckets, Receivables, Rec. Type) and the retention table.',
  },
  {
    id: 'financial-kpis',
    title: 'Financial KPIs',
    shortTitle: 'Financial KPIs',
    category: 'Performance',
    description: 'Profitability, returns, liquidity, working-capital cycle and channel budget vs actual.',
    icon: 'Gauge',
    sourceHint: 'KPIs Dashboard workbook (.xlsx) containing "Workings for DB" (Input Table) and "Source Data" (budget, actual, forecast and balance sheet).',
  },
  {
    id: 'cash-flow',
    title: 'Cash Flow',
    shortTitle: 'Cash Flow',
    category: 'Treasury',
    description: 'Monthly receipts, payments and cash position, collection and payment pipelines, and billing outlook.',
    icon: 'Wallet',
    sourceHint: 'Cash Flow workbook (.xlsx) containing the "DB - CF 4 CEO" sheet and the receipts/payments transaction sheets ("A. Receipts 2026", "A. Payments_2026").',
  },
  {
    id: 'unbilled-revenue',
    title: 'Unbilled Revenue Aging',
    shortTitle: 'Unbilled Revenue',
    category: 'Revenue',
    description: 'Accrued (unbilled) revenue by customer, project and age, with the underlying ledger entries.',
    icon: 'FileClock',
    sourceHint: 'Unbilled Revenue Ageing workbook (.xlsx) containing the ledger extract (Account, Amount in Local Currency, Customer Name/Proj Name, WBS Element, aging bucket columns) and the summary pivot.',
  },
  {
    id: 'projects-poc',
    title: 'Projects & POC',
    shortTitle: 'Projects & POC',
    category: 'Performance',
    description: 'Project portfolio with percentage-of-completion revenue, billing and cost, plus P&L performance against budget.',
    icon: 'Briefcase',
    sourceHint: 'POC workbook (.xlsx) containing "Project Controls Sheet_All", "Summary", "Varaince Analysis" and "Income Statement_2026".',
  },
];
