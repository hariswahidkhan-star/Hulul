# Hulul AI — operator guide

For the AI owner and platform administrators. The build plan, the decisions and the per-phase reports are in
[`ai-assistant-plan.md`](ai-assistant-plan.md).

## 1. First-time setup

1. **Platform encryption key.** `HULUL_SECRETS_KEY` encrypts the provider keys stored in the database (AES-256-GCM).
   On Render it is generated automatically (`render.yaml`). **Copy it from the Render dashboard (service → Environment)
   to a password manager or vault outside Render.** The AI page shows the key's fingerprint so you can check that
   your copy matches. If the key is lost or changed, stored provider keys become unreadable (the platform keeps
   working and raises an alert); paste the provider keys again.
2. **Give yourself the AI owner right.** Users & access → edit your user → *AI owner* (only a full administrator can
   grant it). Until someone holds it, every full administrator acts as AI owner.
3. **Add provider keys.** Administration → *AI providers & spend* → *Providers & keys* → Add key. Each key is checked
   for shape, encrypted, tested against the provider and never shown again (only `••••last4`).
   Minimum: one chat provider (Anthropic, OpenAI, Gemini, xAI or an OpenAI-compatible endpoint).
4. **Routing.** *Routing & models*: leave features on *Automatic* or pick a provider and a fallback per feature.
   Model names are settings; the defaults are seeds from each provider's documentation (Dec 2026).
5. **Prices and limits.** *Limits, prices & usage*: set the platform and per-user daily USD limits and add list prices
   for every model you use (only Claude Opus 5.5 is pre-filled). Calls without a price are counted but not costed.
6. **Privacy notice.** `/privacy` lists the providers actually configured. Have legal approve the wording before
   enabling the assistant for all users, and update it before adding a new provider (decision D1).

## 2. Features and which providers serve them

| Feature | Providers | Without a provider |
|---|---|---|
| Chat / long answers | Anthropic, OpenAI, xAI, Gemini, OpenAI-compatible | assistant shows "not configured" |
| Dictation | OpenAI, ElevenLabs, Deepgram | browser speech recognition |
| Read-aloud | ElevenLabs, Inworld, Gemini, Deepgram (OpenAI's speech models shut down 2027-01-06) | browser speech |
| Live voice calls | OpenAI (WebRTC), xAI, Gemini Live, ElevenLabs Agents, Deepgram Voice Agent, Inworld | browser speech loop |
| Document search | OpenAI, Gemini, OpenAI-compatible embeddings | full-text search only |

Voice specifics (AI page → *Voices*): ElevenLabs calls need an **agent id** — create the agent in ElevenLabs with
client tools named like the platform's tools (`list_dashboards`, `get_dashboard`, `search_records`, `get_validation`,
`read_platform`, `calculate`, `app_map`, `open_page`, `search_knowledge`) and enable prompt overrides in its Security
settings. Deepgram calls need the "think" LLM JSON. Native voices per language (Arabic, Urdu, Hindi) can be set for
read-aloud.

## 3. What the assistant can and cannot do

- Reads only through the platform's own read routes with the person's own session (`src/server/ai/gateway.ts`):
  dashboard access levels, summary redaction, payment-request visibility and admin rights apply unchanged.
- Never changes anything by itself. Proposed changes appear as cards; only the person's click runs the platform's own
  endpoint, recorded in the audit log (`ai.action-confirmed`). Money actions (approve, mark paid) are not available
  (decision D6). Voice calls are read-only.
- Every figure must come from a tool result with its source; calculations use the decimal calculator.
- Passwords, codes, card/IBAN numbers and API keys are removed before anything is sent to a provider or stored.

## 4. Switches (AI page → *Assistant settings*)

Assistant on/off, admin agent, agent actions, file attachments (**off** — decision D1), dictation, read-aloud,
voice calls, maximum call length, conversation retention (default 90 days), reporting time zone and fiscal year,
disclaimer. *Pause assistant* (top of the page) is the kill switch.

## 5. Monitoring and alerts

*Monitoring* shows spend per day, by provider, feature and model, top users, latency, live calls and recent errors.
Alerts (bell icon for AI owners, and a banner on the AI page) are raised at 80 % and 100 % of the daily platform
limit, on error-rate spikes, when a provider fails (cleared automatically when it recovers) and when a stored key
cannot be decrypted.

## 6. Knowledge base

AI page → *Knowledge base*: upload PDF (text), Word, Excel/CSV or text files (25 MB). A background worker extracts,
splits and indexes them (full-text, plus embeddings when a document-search provider is configured). Re-index after
changing the embeddings provider. Answers cite documents as "(Title, p. N)".

## 7. Privacy, retention and erasure

- Conversations, notes and attachments are visible only to their owner; conversations idle longer than the retention
  period are deleted by a background job; attachment text is kept 7 days.
- Users & access → *Erase AI data* removes a user's conversations, notes, attachments, pending actions and voice
  records and anonymises their usage rows (audit `ai.erase-user-data`).
- Message bodies are never written to the server log.

## 8. Hosting

`render.yaml` runs the **Standard** instance (2 GB RAM, `NODE_HEAP_MB=1400`) with a **5 GB** disk (decision D8).
The background worker and scheduled purge hold a lease lock in SQLite, so they run once even with several instances
(SQLite on a single disk still means one instance today).

## 9. Tests

- `npm test` — unit and integration tests (providers, routing, spend guard, gateway isolation, catalogue, tool
  schemas, scrubber, calculators, prompt composition, pending actions, chat endpoint, knowledge base, adapters and
  voice-session shapes against fake HTTP, browser voice transports against fake WebSocket/WebRTC).
- `npm run test:e2e:ai` — browser checks of the assistant UI against a server whose chat provider is a mock.
- `npm run test:e2e` — the platform's 81 browser checks.
