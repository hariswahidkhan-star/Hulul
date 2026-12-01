import type { ValidationCheck, ValidationReport } from '@shared/types';
import { fmtAmount } from '@shared/util';
import { StatusIcon } from './ui';

const GROUPS: { key: ValidationCheck['category']; title: string; sub: string }[] = [
  { key: 'reconciliation', title: 'Reconciliation to source workbook', sub: 'Platform calculations compared with the figures in the uploaded workbook' },
  { key: 'source-issue', title: 'Issues found in the source workbook', sub: 'Logic problems in the original Excel file and how the platform handles them' },
  { key: 'structure', title: 'Structure', sub: 'Required sheets, tables and columns' },
  { key: 'completeness', title: 'Completeness & integrity', sub: 'Missing, inconsistent or unusual data' },
];

const fig = (v: number | string | null | undefined) => (v == null ? '—' : typeof v === 'number' ? fmtAmount(v, Math.abs(v) < 1000 && v % 1 !== 0 ? 4 : 2) : v);

export function ValidationReportView({ report }: { report: ValidationReport }) {
  const s = report.summary;
  return (
    <div className="stack" style={{ gap: 18 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <span className="badge badge-good">
          <StatusIcon status="pass" size={12} /> {s.pass} passed
        </span>
        <span className="badge badge-warn">
          <StatusIcon status="warn" size={12} /> {s.warn} warnings
        </span>
        <span className="badge badge-bad">
          <StatusIcon status="fail" size={12} /> {s.fail} failed
        </span>
        <span className="badge badge-info">
          <StatusIcon status="info" size={12} /> {s.info + s.skipped} notes
        </span>
      </div>
      {GROUPS.map((g) => {
        const checks = report.checks.filter((c) => c.category === g.key);
        if (!checks.length) return null;
        return (
          <section key={g.key}>
            <h3 style={{ fontSize: 13.5 }}>{g.title}</h3>
            <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>
              {g.sub}
            </div>
            <div>
              {checks.map((c) => (
                <div className="check-row" key={c.id}>
                  <StatusIcon status={c.status} />
                  <div style={{ minWidth: 0 }}>
                    <div className="check-label">{c.label}</div>
                    {c.detail && <div className="check-detail">{c.detail}</div>}
                    {c.source && <div className="check-src">{c.source}</div>}
                  </div>
                  {(c.expected != null || c.actual != null) && (
                    <div className="check-fig">
                      {c.expected != null && (
                        <div>
                          <span className="quiet">Workbook</span> {fig(c.expected)}
                        </div>
                      )}
                      {c.actual != null && (
                        <div>
                          <span className="quiet">Platform</span> {fig(c.actual)}
                        </div>
                      )}
                      {c.difference != null && (
                        <div>
                          <span className="quiet">Diff</span> {fig(c.difference)}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
