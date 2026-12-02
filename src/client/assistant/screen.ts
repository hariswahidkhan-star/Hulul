/**
 * "Read the screen": a structured snapshot of what the person sees — open dialogs first, tabs, tables as rows,
 * charts as their underlying series and labels, forms as label: value. Never password, card, PIN/OTP, hidden or
 * file inputs, nor anything inside [data-private]. The assistant panel itself is excluded.
 */
import * as echarts from 'echarts/core';

export interface ScreenPart { kind: string; title: string; content: string }
export interface ScreenSnapshot { path: string; title: string; parts: ScreenPart[] }

const SENSITIVE = /pass(word|code)|pin\b|otp|one[- ]time|cvv|cvc|card number|secret|token|api key/i;
const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
const excluded = (el: Element) => !!el.closest('[data-private], .ai-panel, .ai-fab, .notif-pop, .toast-host');

function labelFor(input: HTMLElement): string {
  const id = input.getAttribute('id');
  const byFor = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null;
  const wrap = input.closest('label');
  const fieldLabel = wrap?.querySelector('.field-label') ?? byFor;
  return clean(fieldLabel?.textContent || input.getAttribute('aria-label') || input.getAttribute('placeholder') || input.getAttribute('name') || '');
}

export function formFields(root: ParentNode): { label: string; value: string }[] {
  const out: { label: string; value: string }[] = [];
  root.querySelectorAll('input, textarea, select').forEach((el) => {
    const e = el as HTMLInputElement;
    if (excluded(e)) return;
    const type = (e.getAttribute('type') || '').toLowerCase();
    if (['password', 'hidden', 'file', 'submit', 'button'].includes(type)) return;
    const label = labelFor(e);
    if (!label || SENSITIVE.test(label) || /cc-|one-time-code/.test(e.autocomplete || '')) return;
    const value = el instanceof HTMLSelectElement ? clean(el.selectedOptions[0]?.textContent) : type === 'checkbox' || e.getAttribute('role') === 'switch' ? (e.checked ? 'on' : 'off') : e.value;
    out.push({ label, value: clean(value).slice(0, 500) });
  });
  return out;
}

function tableText(t: HTMLTableElement): string {
  const rows: string[] = [];
  t.querySelectorAll('tr').forEach((tr, i) => {
    if (i > 300) return;
    const cells = [...tr.querySelectorAll('th, td')].map((c) => clean(c.textContent));
    if (cells.some(Boolean)) rows.push(cells.join(' | '));
  });
  return rows.join('\n');
}

function chartText(el: HTMLElement): string | null {
  const inst = echarts.getInstanceByDom(el);
  if (!inst) return null;
  const opt = inst.getOption() as { xAxis?: { data?: unknown[] }[]; yAxis?: { data?: unknown[] }[]; series?: { name?: string; data?: unknown[] }[] };
  const cats = (opt.xAxis?.[0]?.data ?? opt.yAxis?.[0]?.data ?? []) as unknown[];
  const lines: string[] = [];
  for (const s of opt.series ?? []) {
    const vals = (s.data ?? []).map((d) => (d && typeof d === 'object' ? (d as { value?: unknown; name?: unknown }).value ?? '' : d));
    const names = (s.data ?? []).map((d, i) => (d && typeof d === 'object' && (d as { name?: unknown }).name ? String((d as { name: unknown }).name) : String(cats[i] ?? i + 1)));
    lines.push(`${s.name ?? 'Series'}: ${vals.slice(0, 200).map((v, i) => `${names[i]}=${typeof v === 'number' ? Math.round(v * 100) / 100 : v}`).join('; ')}`);
  }
  return lines.join('\n');
}

const titleOf = (el: Element) => clean(el.closest('.panel')?.querySelector('.panel-title, h2, h3')?.textContent || el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || '');

export function snapshot(): ScreenSnapshot {
  const parts: ScreenPart[] = [];
  // Dialogs first (drawers, modals).
  document.querySelectorAll('.drawer, .modal').forEach((d) => {
    if (excluded(d)) return;
    const title = clean(d.querySelector('h2, .modal-head')?.textContent) || 'Dialog';
    const text = clean((d as HTMLElement).innerText).slice(0, 12_000);
    parts.push({ kind: 'dialog', title, content: text });
    d.querySelectorAll('table').forEach((t) => parts.push({ kind: 'table', title: `${title} — ${titleOf(t) || 'table'}`, content: tableText(t) }));
    const f = formFields(d);
    if (f.length) parts.push({ kind: 'form', title: `${title} — form`, content: f.map((x) => `${x.label}: ${x.value}`).join('\n') });
  });
  const main = document.querySelector('main') ?? document.body;
  const tabs = [...main.querySelectorAll('[role="tab"]')].filter((t) => !excluded(t)).map((t) => `${clean(t.textContent)}${t.getAttribute('aria-selected') === 'true' ? ' (selected)' : ''}`);
  if (tabs.length) parts.push({ kind: 'tabs', title: 'Tabs', content: tabs.join(' · ') });
  const kpis = [...main.querySelectorAll('.kpi')].filter((k) => !excluded(k)).map((k) => clean((k as HTMLElement).innerText));
  if (kpis.length) parts.push({ kind: 'kpis', title: 'Key figures', content: kpis.join('\n') });
  main.querySelectorAll('[role="img"]').forEach((el) => {
    if (excluded(el)) return;
    const t = chartText(el as HTMLElement);
    if (t) parts.push({ kind: 'chart', title: clean(el.getAttribute('aria-label')) || titleOf(el) || 'Chart', content: t });
  });
  main.querySelectorAll('table').forEach((t) => {
    if (excluded(t) || t.closest('.drawer, .modal')) return;
    parts.push({ kind: 'table', title: titleOf(t) || clean(t.querySelector('caption')?.textContent) || 'Table', content: tableText(t) });
  });
  const f = formFields(main);
  if (f.length) parts.push({ kind: 'form', title: 'Filters and form fields', content: f.map((x) => `${x.label}: ${x.value}`).join('\n') });
  const head = clean(main.querySelector('.page-title')?.textContent) || document.title;
  return { path: location.pathname + location.search, title: head, parts: parts.slice(0, 40).map((p) => ({ ...p, content: p.content.slice(0, 30_000) })) };
}

/** Fill visible form fields by label for review — never submits. Returns labels that could not be found. */
export function fillForm(fields: { label: string; value: string }[]): { filled: string[]; missing: string[] } {
  const root = document.querySelector('.drawer, .modal') ?? document.querySelector('main') ?? document.body;
  const inputs = [...root.querySelectorAll('input, textarea, select')].filter((e) => !excluded(e)) as (HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement)[];
  const filled: string[] = [];
  const missing: string[] = [];
  for (const f of fields) {
    const want = f.label.toLowerCase().replace(/\*/g, '').trim();
    const el = inputs.find((i) => labelFor(i).toLowerCase().replace(/\*/g, '').trim() === want) ?? inputs.find((i) => labelFor(i).toLowerCase().includes(want));
    const type = (el?.getAttribute('type') || '').toLowerCase();
    if (!el || ['password', 'hidden', 'file'].includes(type) || SENSITIVE.test(labelFor(el))) { missing.push(f.label); continue; }
    if (el instanceof HTMLSelectElement) {
      const opt = [...el.options].find((o) => o.value === f.value || clean(o.textContent).toLowerCase() === f.value.toLowerCase());
      if (!opt) { missing.push(f.label); continue; }
      el.value = opt.value;
    } else {
      // React tracks the value; use the native setter so onChange fires.
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, f.value);
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.classList.add('ai-filled');
    setTimeout(() => el.classList.remove('ai-filled'), 4000);
    filled.push(f.label);
  }
  return { filled, missing };
}
