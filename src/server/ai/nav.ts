/**
 * Navigation tools ("agent mode"): open a page the person may open, and fill the visible form for them to
 * review. The assistant never submits a form — the person presses the page's own Save / Submit.
 */
import { APP_PAGES, canOpen } from '../../shared/appmap';
import type { ToolDef } from './tools';

export const NAV_TOOLS: ToolDef[] = [
  {
    name: 'app_map',
    description: 'Lists every page of the platform and what it is for, marking the ones this person can open. Use it to explain the platform or find where something is.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    label: () => 'Looking at the platform map',
    run: async (ctx) => ({ content: JSON.stringify(APP_PAGES.map((p) => ({ path: p.path, title: p.title, purpose: p.purpose, canOpen: !!canOpen(ctx.user, p.path, ctx.aiOwner) }))) }),
  },
  {
    name: 'open_page',
    description: 'Opens a page of the platform for the person (only pages they may open; see app_map). Say which page you are opening. The conversation continues on that page.',
    input_schema: { type: 'object', properties: { path: { type: 'string', description: 'App path such as /d/ap-aging, /payments or /issues' } }, required: ['path'], additionalProperties: false },
    label: (i) => `Opening ${String(i.path ?? '')}`,
    run: async (ctx, i) => {
      const page = canOpen(ctx.user, String(i.path ?? ''), ctx.aiOwner);
      if (!page) return { content: 'That page does not exist or the person may not open it.', isError: true };
      return { content: `Opened "${page.title}" (${page.path}) in the person’s browser.`, ui: { navigate: page.path, title: page.title } };
    },
  },
  {
    name: 'fill_form',
    description: 'Fills fields of the form currently visible on screen (for example the New payment request form or a message box) so the person can review them. It never submits: tell the person to check the fields and press the page’s own button. Fields are matched by their visible label.',
    input_schema: {
      type: 'object',
      properties: { fields: { type: 'array', maxItems: 20, items: { type: 'object', properties: { label: { type: 'string' }, value: { type: 'string' } }, required: ['label', 'value'], additionalProperties: false } } },
      required: ['fields'],
      additionalProperties: false,
    },
    label: () => 'Filling the form for your review',
    run: async (_ctx, i) => {
      const fields = (Array.isArray(i.fields) ? i.fields : []).slice(0, 20).map((f) => ({ label: String((f as { label?: unknown }).label ?? '').slice(0, 80), value: String((f as { value?: unknown }).value ?? '').slice(0, 4000) })).filter((f) => f.label);
      if (!fields.length) return { content: 'No fields given.', isError: true };
      return { content: `Asked the browser to fill ${fields.length} field(s) for review. The form has NOT been submitted; the browser reports any field it could not find.`, ui: { fillForm: fields } };
    },
  },
];
