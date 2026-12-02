# Hulul AI — build plan (phase 1)

This plan maps the "finance AI assistant" brief onto **this** codebase. It lists what exists today, what each
section of the brief becomes here (files, tables, endpoints), the gaps the brief exposes in the platform itself,
and the decisions needed from the owner. Phases follow §13 of the brief; each ends with a commit, tests and a report.

## 1. The codebase today (facts the plan relies on)

| Area | Today | Consequence for the assistant |
|---|---|---|
| Stack | Node 22, Express 4 (precompiled with esbuild), React 18 + Vite, ExcelJS, ECharts | Everything below is TypeScript in `src/server` / `src/client`. |
| Database | `node:sqlite` (one file on the Render disk, WAL). FTS5 is available. | New tables live in the same DB; knowledge search uses FTS5 + stored embeddings. |
| Hosting | Render **Starter**: 1 instance, 512 MB RAM, 1 GB disk, Frankfurt | Single instance today, but the brief forbids shared process-local state → all limits, locks and job state go in SQLite. 512 MB is tight for OCR/PDF extraction and voice relays (decision D8). |
| Auth | Cookie session (hashed token), roles `admin` / `viewer`; per-dashboard levels none/summary/detail/export; rights `data, users, config, audit, pay_submit, pay_review` | The assistant acts as the signed-in user through these same checks. |
| Tenancy | **Single company**, no tenant/company column | The "two companies" isolation test becomes a two-user + two-access-profile test. If multi-company is planned, say so (D10). |
| Data | Published datasets = gzipped JSON per dashboard; summary access is redacted server-side (`redact.ts`); figures are computed by shared engines (`src/shared/engines/*`) | Dashboard figures for the assistant come from the same `/api/modules/:id/data` response the browser gets (so redaction and 403s apply), then the same engines compute them. |
| Write actions | Data issues (status/assignee/note), payment requests (review/return/reject/approve/pay/cancel/resubmit), dataset publish, users, settings | These become **pending actions** (§4 of the brief); the server then calls the same functions the UI endpoints call. |
| Second factor | **None** in the platform today (no 2FA, no second approver on payments) | The brief says money-moving actions keep "whatever the platform already demands" — today that is a single approver. Recommended: add a second approver above a threshold first (D6). |
| Files | Payment request files on disk (`payment-files/`), source workbooks in the DB | Readable through the gateway as records the user may already see. |
| Background jobs | None | Add a small SQLite-backed job queue + worker loop with a DB lock (used by knowledge-base indexing and retention purge). |
| Security headers | `nosniff`, `X-Frame-Options`, `Referrer-Policy`; **no CSP on pages** | Add a page CSP (self + only the AI/voice hosts actually enabled). |
| Existing AI | `src/server/assistant.ts`: Claude only (env key), 3 read tools over the engines with access checks, streaming NDJSON, browser Web Speech for voice, audit + in-memory rate limit | Becomes the provider-neutral turn runner; the current tools move behind the data gateway. |
| Public site | None in this repository | Public mode only if a marketing site exists elsewhere (D3). |
| Privacy notice | None in the app | Needs a page and wording (D5). |

## 2. Mapping of each section

### §1 Surfaces
- **User assistant**: existing launcher → animated orb, side panel (`src/client/assistant/*`). Hidden on `/login`,
  `/account/password` (forced change) and while the user has no dashboard access; limited (no attachments, no agent
  actions) on the admin pages for non-admins.
- **Admin agent**: same panel with an "Admin" mode, shown inside `/admin/*` to users holding an admin right; admin
  tools available only for the rights the user holds.
- **Public mode**: separate endpoint `/api/public/assistant`, no session, public catalogue only, own IP rate limits —
  only if D3 = yes.

### §2 Providers, keys, routing
- Tables: `ai_provider_keys(provider, enc_key, nonce, last4, label, base_url, model_defaults_json, updated_by, updated_at)`,
  `ai_routing(feature, mode auto|provider, provider, fallback_provider, model)`, `ai_alerts`.
- Encryption: AES-256-GCM with a data key wrapped by `HULUL_SECRETS_KEY` (Render secret; owner keeps a copy outside
  Render). Keys never leave the server; UI shows `••••last4`, who/when, Test, Delete.
- Adapters `src/server/ai/providers/{anthropic,openai,gemini,xai,openaiCompatible,elevenlabs,deepgram,inworld}.ts`
  behind one interface (chat/stream with tools, transcribe, speak, embed, realtimeSession). Each protocol detail cites
  the provider's current doc URL; models are settings, never constants.
- Custom base URL guard: https only, no credentials, DNS-resolved address must not be loopback/private/link-local/
  metadata (checked at save **and** at call time).
- Turn runner `src/server/ai/runner.ts`: provider-neutral messages, tool loop, streaming events
  (`text|tool|card|action|done|error`), usage record per call, automatic fallback on quota/outage/auth errors with an
  alert that clears on recovery.
- Admin page **AI providers** (`/admin/ai/providers`) — owner only (D2).

### §3 What it can read
- **Data gateway** `src/server/ai/gateway.ts`: calls an allowlist of the platform's own GET routes **in-process through
  the Express router with the caller's own session** (no superuser path). Allowlist: `/api/platform`,
  `/api/modules/:id/data` (then engines compute the figures), `/api/modules/:id/validation`, `/api/issues/mine`,
  `/api/payments`, `/api/payments/:id`, `/api/notifications`; admin GETs only for the admin agent and only those the
  caller's rights allow. GET only, no download routes, 24 KB cap per result with paging.
- Tool schemas take **no person identifiers**; identity always from the session. Unit test scans every schema; an
  adversarial integration test with two users (different dashboard levels and rights, incl. procurement A vs B on
  payment requests) tries ids, `../`, encoded paths and query tricks.
- **Data catalogue** `src/server/ai/catalogue.ts`: every SQLite table classified (reference / own-records / excluded)
  with a reason; secret-looking columns redacted; a test fails when a table is unclassified.
- **Screen reading**: the panel sends a structured snapshot (dialogs first, tabs, tables as rows, charts as series via
  the ECharts option, forms as label: value; never passwords/hidden/file inputs or `data-private`). Short summary per
  turn; `read_current_screen(part)` for the rest.
- **App map**: generated from the router + module catalogue + admin pages, with purpose text; plus the README help
  sections as searchable text.
- **Files**: attachments on a message (PDF, Word, Excel/CSV, images) with size caps; extraction in the worker.
  Knowledge base (owner-managed) uploaded in admin, chunked, embedded, searched with `search_knowledge(query)` returning
  passages with source and page.

### §4 Finance rules
- System prompt core (fixed, versioned in code) + citations: every figure carries the dashboard/version/period or the
  record link it came from; the UI renders sources under the answer.
- **Calculator tools** in decimal arithmetic (`decimal.js`): ratio, variance, growth/CAGR, NPV, IRR, DSCR,
  amortisation schedule, FX conversion (rates only from a user-provided or platform rate — none exist today), sum.
  Inputs and formula returned.
- Money = amount + currency; reporting time zone and fiscal calendar as settings (D7).
- **Pending actions**: table `ai_pending_actions(id, user_id, kind, payload_json, diff_json, status, created_at,
  decided_at)`; the chat shows a card with the exact change; Confirm calls the same function as the UI endpoint, under
  the same permission checks and audit log. Disclaimer wording from the owner (D4).

### §5 Agent mode
- `open_page(path)` validated against the client route table + the user's rights; `fill_form` fills the visible form
  (payment request form, issue note) for review — never submits. Multi-step plans shown as a progress list; writes go
  through pending actions. Link sanitising in the markdown renderer.

### §6 Admin agent and owner instructions
- Admin read tools (users within the admin's rights, audit, datasets, consistency, AI usage) via the same gateway.
- Writes = proposals with a diff and an **Approve** button; spoken/typed "yes" never approves; approvals audited.
- **Owner instructions** per surface, versioned (`ai_instructions(surface, version, text, author, created_at)`),
  restore; appended after the safety core.

### §7 Voice
- Dictation / read-aloud through the routed provider (OpenAI, ElevenLabs, Deepgram, Gemini, Inworld) with browser
  speech as last fallback. Language hint only when known; script detection for TTS voice (Arabic, Urdu, Devanagari…).
- **Live calls** behind `RealtimeVoiceProvider.createSession()` (server) and one browser `RealtimeTransport` per
  provider with shared PCM capture/playback and barge-in. Ephemeral tokens / signed URLs where the provider offers
  them; a WebSocket relay through our server otherwise (memory/instance impact: D8).
- Read tools and `open_page` only; writes refused in voice. Max call length, per-user limits, per-minute usage.
  Transcript secret guard. CSP `connect-src` / `media-src blob:` limited to enabled voice hosts.

### §8 Chat experience
SSE streaming (replacing NDJSON), markdown + chart cards from numeric series, copy / regenerate / edit-and-resend,
stored conversations (`ai_conversations`, `ai_messages`) with search/rename/delete/export, notes
(`ai_notes`), attachments, suggested questions from the screen snapshot, shortcut (Ctrl/⌘+K), accessibility, mobile,
translated UI (D9).

### §9 Safety
Server-side scrubber (Luhn cards, CVV, passwords, OTP/PIN, API keys, IBAN) before provider calls and storage, user told
once; tool results wrapped as data; scope policy; no message bodies in logs; audit for every write/approval;
per-user and platform daily caps in SQLite; job lock; user-keyed AI tables included in a new user-erasure procedure
(the platform has user deactivation but no erasure today → added).

### §10–11 Cost, monitoring, settings
`ai_usage` ledger (feature, provider, model, tokens in/out/cached, audio seconds, latency, status, user), editable
`ai_prices`; spend guard before every call (platform + per-user daily limits, 80 %/100 % alerts, kill switch);
monitoring page (spend by provider/feature/model, top users, errors, live calls, latency); settings page for every
switch, caps, call length, retention, disclaimer.

## 3. Gaps in the platform itself that the brief exposes
1. No second factor / second approver on payments (D6).
2. No privacy notice page (D5).
3. No page CSP (added in phase 4/7).
4. No background job runner (added in phase 5).
5. No user-erasure procedure (added in phase 8).
6. Single instance, 512 MB RAM, 1 GB disk (D8).

## 4. Decisions needed

| # | Decision | Recommendation |
|---|---|---|
| D1 | **Data residency**: may dashboard figures, payment requests and attachments be sent to AI providers outside Saudi Arabia (Anthropic/OpenAI/Google process in the US/EU)? Any provider excluded? | Allow named providers only, listed in the privacy notice; keep attachments off until confirmed. |
| D2 | Who is the **"owner"** (AI keys, routing, spend, instructions)? | All full administrators, or a new "AI owner" right that only a full admin can grant. |
| D3 | **Public mode**: is there a marketing site that should get an anonymous assistant? | Not now — no public site in this repository. |
| D4 | **Disclaimer** wording. | e.g. "Information from Hulul's internal reports, not financial, tax or legal advice." |
| D5 | **Privacy notice** text and owner of it. | I draft a factual page listing providers; legal approves. |
| D6 | **Payments by the assistant**: may it propose approve / mark-paid at all? Second approver above a threshold? | Assistant may propose review/return/comment; approve/pay only with a second approver above SAR X, built first. |
| D7 | Reporting **time zone** and **fiscal year** start. | Asia/Riyadh, January. |
| D8 | **Render upgrade** for OCR, knowledge base and voice relays (Starter 512 MB / 1 GB disk). | Standard (2 GB) + 5 GB disk when phase 5/7 start. |
| D9 | **UI languages** beyond English (Arabic? Urdu?). Answers follow the user's language regardless. | English + Arabic UI. |
| D10 | Will the platform become **multi-company**? | If yes, add a company column now so isolation is built once. |
| D11 | **Daily spend limits** (platform and per user) and conversation **retention**. | Platform USD 50/day, user USD 5/day; keep conversations 90 days. |
| D12 | Which **provider keys** you will actually buy first. | Anthropic (chat) + OpenAI (voice calls, transcription); others optional. |

### Decisions taken (2 Dec 2026)
- **D1** Allowed for **named providers only**, listed in the privacy notice; **attachments stay off** until confirmed separately.
- **D2** A new **"AI owner"** right, grantable only by a full administrator.
- **D6** **No money actions** by the assistant: review / return / comment via confirm cards; approve and mark-paid stay manual.
- **D8** **Upgrade at phase 5** (Standard 2 GB + 5 GB disk); phases 2–4 on Starter.
- Pending, using the recommendation until told otherwise: D3 (no public mode), D4/D5 (drafts for approval), D7 (Asia/Riyadh,
  January), D9 (English + Arabic UI), D10 (single company), D11 (USD 50/day platform, USD 5/day per user, 90-day retention),
  D12 (Anthropic + OpenAI first).

## 5. Phases (from §13)
1. This plan. 2. Keys, routing, usage ledger, spend guard. 3. Gateway, catalogue, screen reading, isolation tests.
4. Chat panel, tools, calculators, pending actions, navigation. 5. Files and knowledge base. 6. Admin agent and owner
instructions. 7. Voice: dictation/read-aloud, then live calls per provider. 8. Monitoring, settings, privacy notice,
operator documentation. Each phase: commit, tests, report (built / tests / not done / decisions).

## Phase reports

### Phase 2 — provider keys, routing, usage ledger, spend guard (done)
**Built**
- `ai_owner` right (only a full administrator can grant it; until someone holds it, full administrators act as owner).
- `src/server/ai/secrets.ts`: envelope AES-256-GCM (per-secret data key wrapped by `HULUL_SECRETS_KEY`, provider id bound as AAD).
  Render generates the platform key (`render.yaml`, `generateValue`); the owner must copy it off-host — the page shows its fingerprint.
  A changed/missing platform key makes stored keys "unreadable" (alert, paste again) instead of breaking the site.
- `src/server/ai/providers.ts`: Anthropic, OpenAI, Gemini, xAI, OpenAI-compatible, ElevenLabs, Deepgram, Inworld — features, key-shape
  checks, Test-connection requests and seed models, each protocol detail with its documentation URL (read 2026-12-02).
- `src/server/ai/netguard.ts`: custom base URL guard (https, no credentials, no loopback/private/link-local/CGNAT/metadata; checked at save and call).
- `src/server/ai/keys.ts`: keys encrypted at rest, never logged or returned (UI shows ••••last4, who/when, last test).
- `src/server/ai/routing.ts`: per-feature Automatic / named provider + fallback + model override; `withRouting` falls back on quota,
  outage and refused-key errors (not on request errors), records every attempt, raises/clears provider alerts.
- `src/server/ai/usage.ts` + `store.ts`: usage ledger, editable price table (seeded with Claude Opus 5.5 list price), cost estimate,
  spend guard before every call (kill switch, platform and per-user daily USD limits, questions per hour — all in SQLite), alerts at
  80 %/100 %, error-rate spikes and provider failures, notified to AI owners in the platform; SQLite lease lock for future jobs.
- Admin page **AI providers & spend** (`/admin/ai`): keys, test, routing, models, limits, prices, today's usage, alerts, kill switch.
- The existing chat now takes its key and model from this configuration, checks spend before every model call and records usage.

**Tests**: `tests/ai.test.ts` 37 tests (encryption, tamper/AAD, SSRF list, key shape, encrypted storage, key test request shape,
routing/fallback/alerts, no fallback on request errors, unsupported feature, costs, user/platform limits, 80/100 % alerts, kill switch,
hourly questions, undecryptable keys). Full suite 72/72 unit + 81/81 browser checks. Live check: a dummy Anthropic key stored via the
page was refused by the real API (HTTP 401) and never appeared in any response or log.

**Not done in this phase**: chat on providers other than Anthropic (provider-neutral runner = phase 4); voice/STT/TTS/embeddings
adapters (phases 5/7); the full monitoring page (phase 8). Prices for providers other than Anthropic must be entered by the owner.

**Needs a decision**: none new. Reminder — copy `HULUL_SECRETS_KEY` from Render to a safe place outside Render.

### Phases 3–8 (done)
**Phase 3 — data gateway, catalogue, screen reading, isolation**
- `ai/gateway.ts`: allowlisted GET routes only, called with the person's own session; strict path checks (no `..`,
  encodings, double slashes, unknown query keys), secret/IP redaction, 24 KB pages. Dashboard figures come from the
  person's own `/api/modules/:id/data` response through the shared engines (`ai/dashboards.ts`).
- `ai/catalogue.ts`: every table classified (reference / own / excluded) with reasons; a test fails on new tables.
- `ai/tools.ts` + `client/assistant/screen.ts`: screen snapshot (dialogs first, tabs, KPIs, tables, chart series via
  ECharts, form fields without sensitive inputs) summarised per turn and served by `read_current_screen`.
- Tests: two users and four access profiles; path tricks; admin tools under the caller's own rights.

**Phase 4 — chat, tools, calculators, pending actions, navigation**
- Provider-neutral runner (`ai/runner.ts`) with adapters: Anthropic (SDK), OpenAI and xAI (Responses API), Gemini and
  custom endpoints (Chat Completions); fallback before the first streamed text; usage per round.
- Fixed safety core → versioned owner instructions → context (wrapped as data). Decimal calculators (`ai/calc.ts`).
- Pending actions (`ai/actions.ts`): proposal card with diff → Confirm/Approve → the platform's own endpoint with the
  person's session; no money actions (D6). `open_page` / `fill_form` / `app_map` (`ai/nav.ts`, `shared/appmap.ts`).
- Chat UI: orb, SSE streaming, sources, chart cards, copy / regenerate / edit-and-resend, history with search /
  rename / delete / export, notes, suggestions per page, Ctrl/⌘+K, English/Arabic UI (RTL), safe links, disclaimer.
- Secret scrubber (`ai/safety.ts`) before providers and storage; page CSP (`ai/csp.ts`).

**Phase 5 — files and knowledge base**: SQLite job queue + lease lock + worker; extraction (unpdf, mammoth, ExcelJS),
chunking, embeddings (routed) + FTS5, hybrid search with document/page citations; chat attachments (off by D1) with
image OCR through the chat provider's vision; Render Standard + 5 GB disk (D8).

**Phase 6 — admin agent and owner instructions**: admin mode on admin pages (read tools under the admin's own rights,
dashboard/setting/re-check proposals with Approve); instructions per surface with versions and restore.

**Phase 7 — voice**: dictation and read-aloud on the routed provider with browser fallback and script-based native
voices; live calls behind one contract (`ai/voice.ts` mints short-lived credentials — OpenAI WebRTC, xAI, Gemini Live,
ElevenLabs, Deepgram, Inworld) and one browser transport per provider (`client/assistant/voice/*`) with shared PCM
capture/playback and instant barge-in; read-only tools, max length, per-user limits, per-second usage, secret guard,
transcripts saved to the conversation history; CSP connect-src limited to configured voice hosts.

**Phase 8 — monitoring, settings, privacy, documentation**: monitoring tab, assistant settings, privacy notice
(`/privacy`, generated from configured providers — needs legal approval), retention purge job, per-user AI-data
erasure, operator guide (`docs/ai-operations.md`).

**Tests (all phases)**: 123 unit/integration tests (`tests/ai.test.ts`, `tests/ai-assistant.test.ts`,
`tests/voice-transports.test.ts` + existing), 26 assistant browser checks (`tests/e2e/assistant.cjs`), 81 platform
browser checks — all passing.

**Not done / limits**
- No live call was made against a real provider (no keys in the build environment): every provider protocol is
  implemented from its current documentation and tested against fakes; points marked "unconfirmed" in the docs
  (Deepgram JWT subprotocol `bearer`, Gemini token body field casing, ElevenLabs agent overrides/tools shape) must be
  verified with real keys — the AI page's Test connection and a first call will show it.
- OCR of scanned PDFs in the knowledge base is not supported (text PDFs, Word, Excel); images are read only as chat
  attachments, which are off (D1).
- Public mode not built (D3). Multi-company isolation not applicable (single company, D10).
- The platform still has no second approver / 2FA on payments; the assistant therefore cannot approve or pay (D6).

**Needs a decision**: D4 disclaimer and D5 privacy-notice wording (drafts in place); whether to enable attachments
(D1); prices for providers other than Anthropic.
