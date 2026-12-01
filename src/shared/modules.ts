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
];
