/**
 * Data catalogue — every database table classified for the assistant:
 *   reference : platform data the assistant may read (through the gateway, within the person's access)
 *   own       : records readable only as the person's own (or as the platform routes already scope them)
 *   excluded  : never readable by the assistant
 * `secretColumns` are always redacted wherever they could appear. A test fails when a table exists that is not
 * listed here, so a new table cannot silently become readable.
 */
export type TableClass = 'reference' | 'own' | 'excluded';

export interface TableEntry { table: string; cls: TableClass; reason: string; route?: string; secretColumns?: string[] }

export const CATALOGUE: TableEntry[] = [
  { table: 'dashboards', cls: 'reference', reason: 'Dashboard names and status; visible per access level.', route: '/api/platform' },
  { table: 'datasets', cls: 'reference', reason: 'Published dashboard data, served by the dashboard data route with access levels and summary redaction.', route: '/api/modules/:id/data' },
  { table: 'settings', cls: 'reference', reason: 'Platform name and switches; the Teams webhook is stripped by the route.', route: '/api/platform', secretColumns: ['teamsWebhookUrl'] },
  { table: 'issue_state', cls: 'own', reason: 'Data-issue status; non-administrators see only issues assigned to them.', route: '/api/issues/mine' },
  { table: 'issue_notes', cls: 'own', reason: 'Messages on data issues, scoped as issue_state.', route: '/api/issues/mine' },
  { table: 'notifications', cls: 'own', reason: 'The person’s own notifications only.', route: '/api/notifications' },
  { table: 'payment_requests', cls: 'own', reason: 'Requesters see their own; finance reviewers see all (route rule).', route: '/api/payments' },
  { table: 'payment_events', cls: 'own', reason: 'Timeline of a visible payment request.', route: '/api/payments/:id' },
  { table: 'payment_files', cls: 'own', reason: 'File names of a visible request; file contents never through the text gateway.', route: '/api/payments/:id', secretColumns: ['sha256', 'stored_name'] },
  { table: 'users', cls: 'own', reason: 'Only names and e-mails for assigning (people route); the full list only for user managers via the admin agent.', route: '/api/people', secretColumns: ['password_hash'] },
  { table: 'audit_log', cls: 'own', reason: 'Admin agent only, for holders of the audit right; IP addresses redacted.', route: '/api/admin/audit' },
  { table: 'sessions', cls: 'excluded', reason: 'Session tokens.', secretColumns: ['token_hash'] },
  { table: 'ai_provider_keys', cls: 'excluded', reason: 'Encrypted provider keys.', secretColumns: ['enc_dek', 'enc_value'] },
  { table: 'ai_routing', cls: 'excluded', reason: 'AI configuration (AI owner page only).' },
  { table: 'ai_models', cls: 'excluded', reason: 'AI configuration.' },
  { table: 'ai_prices', cls: 'excluded', reason: 'AI configuration.' },
  { table: 'ai_usage', cls: 'excluded', reason: 'Usage ledger (AI owner monitoring only).' },
  { table: 'ai_alerts', cls: 'excluded', reason: 'Operational alerts.' },
  { table: 'ai_locks', cls: 'excluded', reason: 'Job locks.' },
  { table: 'ai_conversations', cls: 'own', reason: 'The person’s own conversations (chat history).', route: '/api/assistant/conversations' },
  { table: 'ai_messages', cls: 'own', reason: 'Messages of the person’s own conversations.', route: '/api/assistant/conversations/:id' },
  { table: 'ai_notes', cls: 'own', reason: 'The person’s saved notes.', route: '/api/assistant/notes' },
  { table: 'ai_pending_actions', cls: 'own', reason: 'Actions proposed to this person, awaiting their confirmation.' },
  { table: 'ai_attachments', cls: 'own', reason: 'Files the person attached to their own messages (extracted text only).' },
  { table: 'ai_instructions', cls: 'excluded', reason: 'Owner instructions — part of the system prompt, not data.' },
  { table: 'ai_kb_docs', cls: 'reference', reason: 'Owner-managed knowledge base documents, searchable by everyone.', route: 'search_knowledge' },
  { table: 'ai_kb_chunks', cls: 'reference', reason: 'Knowledge base passages.', route: 'search_knowledge' },
  { table: 'ai_kb_fts', cls: 'reference', reason: 'Full-text index of knowledge base passages.', route: 'search_knowledge' },
  { table: 'ai_jobs', cls: 'excluded', reason: 'Background job queue.' },
  { table: 'ai_voice_sessions', cls: 'excluded', reason: 'Voice call accounting.' },
];

/** SQLite internal / FTS shadow tables that need no classification. */
export const IGNORED_TABLE = /^(sqlite_|ai_kb_fts_)/;
