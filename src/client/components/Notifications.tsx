import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bell, CheckCheck } from 'lucide-react';
import { api } from '../lib/api';

interface Note { id: number; at: string; title: string; body: string | null; link: string | null; readAt: string | null }

const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
};

/** Bell with unread count; polls every 45 s and when the tab regains focus. */
export function NotificationBell() {
  const [data, setData] = useState<{ items: Note[]; unread: number }>({ items: [], unread: 0 });
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const nav = useNavigate();
  const load = useCallback(() => void api.get<{ items: Note[]; unread: number }>('/api/notifications').then(setData).catch(() => undefined), []);
  useEffect(() => {
    load();
    const t = setInterval(load, 45_000);
    const f = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', f);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', f); };
  }, [load]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  const read = async (id?: number) => setData(await api.send('POST', '/api/notifications/read', id ? { id } : {}));
  return (
    <div className="notif" ref={ref}>
      <button className="icon-btn notif-btn" onClick={() => { setOpen(!open); if (!open) load(); }} aria-label={`Notifications${data.unread ? `, ${data.unread} unread` : ''}`} title="Notifications">
        <Bell size={18} />
        {data.unread > 0 && <span className="notif-count">{data.unread > 99 ? '99+' : data.unread}</span>}
      </button>
      {open && (
        <div className="notif-pop" role="dialog" aria-label="Notifications">
          <div className="notif-head">
            <b>Notifications</b>
            {data.unread > 0 && <button className="btn btn-sm btn-ghost" onClick={() => void read()}><CheckCheck size={14} /> Mark all read</button>}
          </div>
          <div className="notif-list">
            {!data.items.length && <div className="muted" style={{ padding: 18, fontSize: 13 }}>Nothing yet. You will be notified here when someone assigns you an issue, mentions you, or a payment request needs you.</div>}
            {data.items.map((n) => (
              <button key={n.id} className={`notif-item ${n.readAt ? '' : 'unread'}`} onClick={() => { void read(n.id); setOpen(false); if (n.link) nav(n.link); }}>
                <span className="notif-title">{n.title}</span>
                {n.body && <span className="notif-body">{n.body}</span>}
                <span className="notif-at">{ago(n.at)}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
