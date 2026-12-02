import { Link } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Clock, Database } from 'lucide-react';
import type { Headline } from '@shared/types';
import { fmtCompact, fmtPct } from '@shared/util';
import { useSession } from '../lib/session';
import { ModuleIcon } from '../components/Shell';
import { Empty, ValidationBadge } from '../components/ui';

const fmtHeadline = (h: Headline, cur: string) =>
  h.value == null ? '—' : h.format === 'pct' ? fmtPct(h.value) : h.format === 'days' ? `${h.value.toFixed(0)} d` : h.format === 'ratio' ? `${h.value.toFixed(2)}×` : `${cur} ${fmtCompact(h.value)}`;

export default function Home() {
  const { platform, user } = useSession();
  if (!platform || !user) return null;
  const cur = platform.settings.reportingCurrency;
  const list = platform.dashboards.filter((d) => d.enabled);
  const live = list.filter((d) => d.dataset).length;
  const hour = new Date().getHours();
  const greet = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';

  return (
    <>
      <div className="hero">
        <img src="/hulul-mark.png" alt="" style={{ position: 'absolute', right: 28, top: '50%', transform: 'translateY(-50%)', height: 96, opacity: 0.9, zIndex: 1 }} className="hide-sm" />
        <div style={{ position: 'relative', zIndex: 1 }}>
          <div style={{ fontSize: 12, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#8fa6d6', fontWeight: 600 }}>{platform.settings.companyName} · {platform.settings.platformName}</div>
          <h1 style={{ marginTop: 6 }}>{greet}, {user.name.split(' ')[0]}</h1>
          <p>{live} of {list.length} dashboards are live on reconciled data. Select a dashboard to analyse balances, drill into vendors and customers, and download Excel reports.</p>
        </div>
      </div>

      {!list.length ? (
        <div className="panel"><Empty title="No dashboards are enabled">An administrator can enable dashboards from the admin panel.</Empty></div>
      ) : (
        <div className="grid grid-3">
          {list.map((d) => (
            <Link key={d.moduleId} to={`/d/${d.moduleId}`} className="panel module-card">
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <div className="module-icon"><ModuleIcon name={d.icon} size={19} /></div>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: 15 }}>{d.title}</div>
                  <div className="muted" style={{ fontSize: 12 }}>{d.category}</div>
                </div>
                <ArrowRight size={16} className="quiet" style={{ marginLeft: 'auto' }} />
              </div>
              <div className="muted" style={{ fontSize: 13, minHeight: 38 }}>{d.description}</div>
              {d.dataset ? (
                <>
                  <div className="grid grid-2" style={{ gap: 12 }}>
                    {d.dataset.headline.map((h) => (
                      <div key={h.label}>
                        <div className="muted" style={{ fontSize: 12 }}>{h.label}</div>
                        <div className="module-metric">{fmtHeadline(h, cur)}</div>
                        <div className="quiet" style={{ fontSize: 11.5 }}>{h.caption}</div>
                      </div>
                    ))}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, borderTop: '1px solid var(--hairline)', paddingTop: 12, flexWrap: 'wrap' }} className="muted">
                    <Clock size={13} /> {d.dataset.periodLabel}
                    <span style={{ marginLeft: 'auto' }}><ValidationBadge status={d.dataset.validationStatus} /></span>
                  </div>
                </>
              ) : (
                <div className="muted" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, borderTop: '1px solid var(--hairline)', paddingTop: 12 }}>
                  <Database size={14} /> Awaiting published data
                </div>
              )}
            </Link>
          ))}
        </div>
      )}
      <div className="muted" style={{ marginTop: 18, fontSize: 12, display: 'flex', gap: 6, alignItems: 'center' }}>
        <CheckCircle2 size={13} color="var(--good)" /> Each dashboard shows the source workbook version it was built from and its reconciliation report.
      </div>
    </>
  );
}
