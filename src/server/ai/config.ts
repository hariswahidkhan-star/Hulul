/**
 * AI switches (AI owner page). Stored in the settings table; defaults below follow the owner's decisions
 * (D1: attachments off until confirmed; D11: 90-day retention; D6: no money actions).
 */
import { getSettings } from '../db';

export const AI_DEFAULTS = {
  aiEnabled: 'true',
  aiAdminAgent: 'true',
  aiAgentActions: 'true',
  aiAttachments: 'false',
  aiDictation: 'true',
  aiReadAloud: 'true',
  aiVoiceCalls: 'true',
  aiCallMaxMinutes: '15',
  aiRetentionDays: '90',
  aiDisclaimer: 'Information from Hulul’s internal reports. Not financial, tax or legal advice.',
  aiTimezone: 'Asia/Riyadh',
  aiFiscalYearStart: '01',
} as const;

export type AiConfigKey = keyof typeof AI_DEFAULTS;
export const AI_BOOLEAN_KEYS: AiConfigKey[] = ['aiEnabled', 'aiAdminAgent', 'aiAgentActions', 'aiAttachments', 'aiDictation', 'aiReadAloud', 'aiVoiceCalls'];

export function aiConfig(): Record<AiConfigKey, string> {
  const s = getSettings();
  const out = { ...AI_DEFAULTS } as Record<AiConfigKey, string>;
  for (const k of Object.keys(AI_DEFAULTS) as AiConfigKey[]) if (s[k] != null && s[k] !== '') out[k] = s[k];
  return out;
}

export const on = (k: AiConfigKey) => aiConfig()[k] !== 'false';
