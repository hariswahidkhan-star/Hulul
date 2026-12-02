/**
 * Provider-neutral turn runner: the same tools, the same streaming events and the same usage records whichever
 * model answers. Each provider adapter keeps its own native message state for the turn (so provider-specific
 * blocks such as Claude's thinking are replayed unchanged) and exposes `step()` / `addToolResults()`.
 *
 * Fallback: if a provider fails before any text has been streamed, the next routed provider takes the turn.
 */
import { getKey } from './keys';
import { candidates } from './routing';
import { checkSpend, providerFailed, recordUsage, SpendLimited } from './usage';
import type { ProviderId } from './providers';
import type { ToolDef } from './tools';

export interface TextTurn { role: 'user' | 'assistant'; content: string }
export interface ToolCall { id: string; name: string; input: Record<string, unknown>; invalid?: string }
export interface StepResult {
  stop: 'end' | 'tool_use' | 'max_tokens' | 'refusal';
  toolCalls: ToolCall[];
  usage: { inputTokens: number; outputTokens: number; cachedTokens: number };
}
export interface TurnParams {
  model: string;
  key: string;
  baseUrl: string | null;
  /** Stable part of the system prompt (cacheable) and the per-request part. */
  system: { stable: string; dynamic: string };
  history: TextTurn[];
  tools: ToolDef[];
  maxTokens: number;
  effort: 'low' | 'medium' | 'high';
  signal: AbortSignal;
}
export interface ProviderTurn {
  step(onText: (t: string) => void): Promise<StepResult>;
  addToolResults(results: { id: string; content: string; isError?: boolean }[]): void;
}
export type ChatAdapter = (p: TurnParams) => ProviderTurn;

const adapters = new Map<ProviderId, ChatAdapter>();
export function registerChatAdapter(p: ProviderId, a: ChatAdapter) { adapters.set(p, a); }
export const chatAdapterFor = (p: ProviderId) => adapters.get(p);

export type RunEvent =
  | { type: 'text'; text: string }
  | { type: 'tool'; label: string }
  | { type: 'ui'; ui: Record<string, unknown> }
  | { type: 'done'; provider: string; model: string };

export interface RunOptions {
  feature: 'chat' | 'explain';
  userId: number;
  surface: 'user' | 'admin';
  system: { stable: string; dynamic: string };
  history: TextTurn[];
  tools: ToolDef[];
  voice: boolean;
  signal: AbortSignal;
  execute: (call: ToolCall) => Promise<{ content: string; isError?: boolean; ui?: Record<string, unknown> }>;
  maxRounds?: number;
}

/** Providers that can serve chat right now (routed, keyed, with an adapter). */
export function chatCandidates(feature: 'chat' | 'explain' = 'chat') {
  return candidates(feature).filter((c) => adapters.has(c.provider));
}

export async function* runTurn(o: RunOptions): AsyncGenerator<RunEvent> {
  const list = chatCandidates(o.feature);
  if (!list.length) throw Object.assign(new Error('No chat provider is configured.'), { status: 503, code: 'NO_PROVIDER' });
  let lastErr: unknown = null;
  for (let ci = 0; ci < list.length; ci++) {
    const c = list[ci];
    const k = getKey(c.provider);
    if (!k) continue;
    const turn = adapters.get(c.provider)!({
      model: c.model, key: k.key, baseUrl: k.baseUrl, system: o.system, history: o.history, tools: o.tools,
      maxTokens: o.voice ? 4000 : 16000, effort: o.voice ? 'low' : 'medium', signal: o.signal,
    });
    let streamed = false;
    try {
      for (let round = 0; round < (o.maxRounds ?? 10); round++) {
        checkSpend(o.userId, o.feature); // before every model call
        const t0 = Date.now();
        const queue: string[] = [];
        let wake: (() => void) | null = null;
        let finished = false;
        let result: StepResult | null = null;
        let failure: unknown = null;
        const p = turn.step((t) => { queue.push(t); wake?.(); })
          .then((r) => { result = r; }, (e) => { failure = e; })
          .finally(() => { finished = true; wake?.(); });
        while (!finished || queue.length) {
          if (queue.length) { streamed = true; yield { type: 'text', text: queue.splice(0).join('') }; continue; }
          await new Promise<void>((r) => { wake = r; });
          wake = null;
        }
        await p;
        if (failure) {
          const msg = (failure as Error).message ?? String(failure);
          recordUsage({ feature: o.feature, surface: o.surface, provider: c.provider, model: c.model, userId: o.userId, latencyMs: Date.now() - t0, status: 'error', error: o.signal.aborted ? 'aborted by user' : msg });
          throw failure;
        }
        const r = result as unknown as StepResult;
        recordUsage({ feature: o.feature, surface: o.surface, provider: c.provider, model: c.model, userId: o.userId, latencyMs: Date.now() - t0, status: ci > 0 ? 'fallback' : 'ok', ...r.usage });
        if (r.stop === 'refusal') { yield { type: 'text', text: '\n\nI can’t help with that request.' }; break; }
        if (r.stop === 'max_tokens' && !r.toolCalls.length) { yield { type: 'text', text: '\n\n(The answer was cut short. Please ask a narrower question.)' }; break; }
        if (!r.toolCalls.length) break;
        if (r.stop === 'max_tokens') { yield { type: 'text', text: '\n\n(The answer was cut short. Please ask a narrower question.)' }; break; }
        for (const call of r.toolCalls) {
          const def = o.tools.find((t) => t.name === call.name);
          yield { type: 'tool', label: def ? def.label(call.input) : 'Working' };
        }
        const results = [];
        for (const call of r.toolCalls) {
          if (call.invalid) { results.push({ id: call.id, content: JSON.stringify({ INVALID_JSON: call.invalid }), isError: true }); continue; }
          const res = await o.execute(call);
          if (res.ui) yield { type: 'ui', ui: res.ui };
          results.push({ id: call.id, content: res.content, isError: res.isError });
        }
        turn.addToolResults(results);
      }
      yield { type: 'done', provider: c.provider, model: c.model };
      return;
    } catch (e) {
      lastErr = e;
      if (o.signal.aborted) return;
      const status = (e as { status?: number }).status;
      const providerFailure = status !== 400 && status !== 404 && status !== 413 && status !== 422 && !(e instanceof SpendLimited);
      if (providerFailure) providerFailed(c.provider, (e as Error).message ?? String(e));
      // Only fall back when nothing has reached the person yet.
      if (streamed || !providerFailure) throw e;
    }
  }
  throw lastErr ?? new Error('No chat provider could answer.');
}
