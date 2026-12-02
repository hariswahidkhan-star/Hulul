import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, ChevronDown, CircleSlash, Info, Loader2, X, XCircle, Download, Database } from 'lucide-react';
import type { CheckStatus } from '@shared/types';
import { useDashAccess } from '../lib/access';
import { fmtAmount, fmtCompact, fmtPct } from '@shared/util';

// ---------------------------------------------------------------- Panel
export function Panel(props: { title?: ReactNode; sub?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; flush?: boolean; foot?: ReactNode; id?: string }) {
  return (
    <section className={`panel ${props.className ?? ''}`} id={props.id}>
      {(props.title || props.actions) && (
        <div className="panel-head">
          <div style={{ minWidth: 0 }}>
            {props.title && <h2 className="panel-title">{props.title}</h2>}
            {props.sub && <div className="panel-sub">{props.sub}</div>}
          </div>
          {props.actions && <div className="panel-actions">{props.actions}</div>}
        </div>
      )}
      <div className={`panel-body ${props.flush ? 'flush' : ''}`}>{props.children}</div>
      {props.foot && <div className="panel-foot">{props.foot}</div>}
    </section>
  );
}

// ---------------------------------------------------------------- KPI card
export type DeltaSense = 'higher-better' | 'lower-better' | 'neutral';

export function Delta({ value, sense = 'neutral', format = 'pct' }: { value: number | null; sense?: DeltaSense; format?: 'pct' | 'pp' | 'amount' | 'days' }) {
  if (value == null || !Number.isFinite(value)) return <span className="delta flat">n/a</span>;
  const up = value > 0;
  const flat = Math.abs(value) < 1e-9;
  const cls = flat || sense === 'neutral' ? 'flat' : (up && sense === 'higher-better') || (!up && sense === 'lower-better') ? (up ? 'up-good' : 'down-good') : up ? 'up-bad' : 'down-bad';
  const arrow = flat ? '▬' : up ? '▲' : '▼';
  const text =
    format === 'pct' ? fmtPct(Math.abs(value)) : format === 'pp' ? `${(Math.abs(value) * 100).toFixed(1)} pp` : format === 'days' ? `${Math.abs(value).toFixed(0)} d` : fmtCompact(Math.abs(value));
  return (
    <span className={`delta ${cls}`} title={sense === 'neutral' ? 'Change vs comparison period' : undefined}>
      {arrow} {text}
    </span>
  );
}

export function KpiCard(props: {
  label: string;
  value: string;
  unit?: string;
  exact?: string;
  delta?: ReactNode;
  compare?: ReactNode;
  info?: string;
  accent?: boolean;
  onClick?: () => void;
}) {
  return (
    <div className={`panel kpi`} onClick={props.onClick} style={props.onClick ? { cursor: 'pointer' } : undefined} title={props.info}>
      {props.accent && <span className="kpi-accent" />}
      <div className="kpi-label">
        {props.label}
        {props.info && <Info size={13} className="quiet" aria-label={props.info} />}
      </div>
      <div className="kpi-value">
        {props.value}
        {props.unit && <span className="unit">{props.unit}</span>}
      </div>
      {props.exact && <div className="kpi-exact">{props.exact}</div>}
      {(props.delta || props.compare) && (
        <div className="kpi-foot">
          {props.delta}
          {props.compare}
        </div>
      )}
    </div>
  );
}

export const money = (n: number | null | undefined) => fmtCompact(n);
export const exact = (n: number | null | undefined, cur = 'SAR') => (n == null ? '' : `${cur} ${fmtAmount(n, 2)}`);

// ---------------------------------------------------------------- Selects
export function Select<T extends string>(props: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; width?: number; id?: string }) {
  return (
    <label className="field" style={{ width: props.width }}>
      <span className="field-label">{props.label}</span>
      <select className="select" value={props.value} onChange={(e) => props.onChange(e.target.value as T)} id={props.id}>
        {props.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function MultiSelect(props: {
  label: string;
  options: { value: string; label: string; sub?: string }[];
  selected: string[];
  onChange: (v: string[]) => void;
  width?: number;
  allLabel?: string;
  searchable?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  const sel = new Set(props.selected);
  const shown = q ? props.options.filter((o) => (o.label + ' ' + (o.sub ?? '') + ' ' + o.value).toLowerCase().includes(q.toLowerCase())) : props.options;
  const summary = !props.selected.length
    ? props.allLabel ?? 'All'
    : props.selected.length === 1
      ? props.options.find((o) => o.value === props.selected[0])?.label ?? props.selected[0]
      : `${props.selected.length} selected`;
  const toggle = (v: string) => props.onChange(sel.has(v) ? props.selected.filter((x) => x !== v) : [...props.selected, v]);
  return (
    <div className="field ms" ref={ref} style={{ width: props.width }}>
      <span className="field-label">{props.label}</span>
      <button type="button" className="select ms-trigger" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="listbox">
        <span>{summary}</span>
      </button>
      {open && (
        <div className="ms-pop" role="listbox" aria-multiselectable>
          {(props.searchable ?? props.options.length > 8) && (
            <div className="ms-search">
              <input className="input input-search" autoFocus placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
          )}
          <div className="ms-list">
            {shown.map((o) => (
              <label key={o.value} className="ms-item">
                <input type="checkbox" checked={sel.has(o.value)} onChange={() => toggle(o.value)} />
                <span>{o.label}</span>
                {o.sub && <span className="ms-sub">{o.sub}</span>}
              </label>
            ))}
            {!shown.length && <div className="ms-item quiet">No matches</div>}
          </div>
          <div className="ms-foot">
            <button className="btn-link" type="button" onClick={() => props.onChange(Array.from(new Set([...props.selected, ...shown.map((o) => o.value)])))}>
              Select {q ? 'matches' : 'all'}
            </button>
            <button className="btn-link" type="button" onClick={() => props.onChange([])}>
              Clear
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function Segmented<T extends string>(props: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label?: string }) {
  const seg = (
    <div className="seg" role="radiogroup" aria-label={props.label}>
      {props.options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={props.value === o.value} className={props.value === o.value ? 'on' : ''} onClick={() => props.onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
  if (!props.label) return seg;
  return (
    <div className="field">
      <span className="field-label">{props.label}</span>
      {seg}
    </div>
  );
}

// ---------------------------------------------------------------- Active filter chips
export interface ActiveFilter {
  key: string;
  label: string;
  onRemove: () => void;
}
export function FilterChips({ items, onReset }: { items: ActiveFilter[]; onReset: () => void }) {
  if (!items.length) return null;
  return (
    <div className="chips" aria-label="Active filters">
      <span className="chips-label">Filtered by</span>
      {items.map((f) => (
        <span className="chip" key={f.key}>
          {f.label}
          <button type="button" aria-label={`Remove filter ${f.label}`} onClick={f.onRemove}>
            <X size={12} />
          </button>
        </span>
      ))}
      <button type="button" className="btn-link" style={{ fontSize: 12, marginLeft: 4 }} onClick={onReset}>
        Reset all
      </button>
    </div>
  );
}

// ---------------------------------------------------------------- Status
export function StatusIcon({ status, size = 16 }: { status: CheckStatus | 'pass' | 'warn' | 'fail'; size?: number }) {
  if (status === 'pass') return <CheckCircle2 size={size} color="var(--good)" aria-label="Pass" />;
  if (status === 'warn') return <AlertTriangle size={size} color="var(--warning)" aria-label="Warning" />;
  if (status === 'fail') return <XCircle size={size} color="var(--critical)" aria-label="Fail" />;
  if (status === 'skipped') return <CircleSlash size={size} color="var(--text-quiet)" aria-label="Skipped" />;
  return <Info size={size} color="var(--info)" aria-label="Information" />;
}

export function ValidationBadge({ status }: { status: 'pass' | 'warn' | 'fail' }) {
  const map = { pass: ['badge-good', 'Reconciled'], warn: ['badge-warn', 'Reconciled · notes'], fail: ['badge-bad', 'Validation failures'] } as const;
  const [cls, label] = map[status];
  return (
    <span className={`badge ${cls}`}>
      <StatusIcon status={status} size={12} />
      {label}
    </span>
  );
}

// ---------------------------------------------------------------- Feedback
export function Loader({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="loader" role="status">
      <div className="spinner" />
      <span>{label}</span>
    </div>
  );
}

export function Empty({ title, children, icon, action }: { title: string; children?: ReactNode; icon?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon">{icon ?? <Database size={20} />}</div>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function Alert({ kind = 'info', children }: { kind?: 'info' | 'warn' | 'bad' | 'good'; children: ReactNode }) {
  const icon = kind === 'warn' ? <AlertTriangle size={16} color="var(--warning)" /> : kind === 'bad' ? <XCircle size={16} color="var(--critical)" /> : kind === 'good' ? <CheckCircle2 size={16} color="var(--good)" /> : <Info size={16} color="var(--info)" />;
  return (
    <div className={`alert alert-${kind}`} role={kind === 'bad' ? 'alert' : undefined}>
      {icon}
      <div>{children}</div>
    </div>
  );
}

// ---------------------------------------------------------------- Overlays
export function Drawer({ open, onClose, title, sub, children, actions }: { open: boolean; onClose: () => void; title: ReactNode; sub?: ReactNode; children: ReactNode; actions?: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', esc);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', esc);
      document.body.style.overflow = '';
    };
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <>
      <div className="drawer-scrim" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : 'Details'}>
        <div className="drawer-head">
          <div style={{ minWidth: 0, flex: 1 }}>
            <h2 style={{ fontSize: 17 }}>{title}</h2>
            {sub && <div className="page-sub">{sub}</div>}
          </div>
          {actions}
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>
        <div className="drawer-body">{children}</div>
      </aside>
    </>,
    document.body,
  );
}

export function Modal({ open, onClose, title, children, footer }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <>
      <div className="drawer-scrim" onClick={onClose} />
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h2 style={{ fontSize: 16 }}>{title}</h2>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </>,
    document.body,
  );
}

// ---------------------------------------------------------------- Toasts
type ToastItem = { id: number; text: string; err?: boolean };
let pushToast: (t: Omit<ToastItem, 'id'>) => void = () => {};
export const toast = (text: string, err = false) => pushToast({ text, err });
export function ToastHost() {
  const [items, setItems] = useState<ToastItem[]>([]);
  useEffect(() => {
    let n = 0;
    pushToast = (t) => {
      const id = ++n;
      setItems((x) => [...x, { ...t, id }]);
      setTimeout(() => setItems((x) => x.filter((i) => i.id !== id)), t.err ? 7000 : 3500);
    };
  }, []);
  return createPortal(
    <div className="toast-host" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={`toast ${t.err ? 'err' : ''}`}>
          {t.err ? <XCircle size={16} /> : <CheckCircle2 size={16} />}
          {t.text}
        </div>
      ))}
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------- Export button
export function ExportButton({ onExport, label = 'Download Excel', disabled }: { onExport: () => Promise<void>; label?: string; disabled?: boolean }) {
  const [busy, setBusy] = useState(false);
  const { canExport } = useDashAccess();
  if (!canExport) return null;
  return (
    <button
      className="btn btn-export"
      disabled={busy || disabled}
      onClick={async () => {
        setBusy(true);
        try {
          await onExport();
          toast('Excel workbook downloaded');
        } catch (e) {
          console.error(e);
          toast(`Export failed: ${(e as Error).message}`, true);
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? <Loader2 size={16} className="spin" style={{ animation: 'spin 0.8s linear infinite' }} /> : <Download size={16} />}
      {busy ? 'Preparing…' : label}
    </button>
  );
}

export function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className={`toggle ${on ? 'on' : ''}`} onClick={() => onChange(!on)} />;
}

export function Chevron() {
  return <ChevronDown size={14} />;
}
