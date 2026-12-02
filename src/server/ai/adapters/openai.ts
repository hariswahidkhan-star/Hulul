/**
 * OpenAI-style chat adapters (plain fetch + SSE).
 *
 * 1. Responses API — OpenAI and xAI (both recommend it over Chat Completions):
 *    POST {base}/responses, stream:true, store:false — https://developers.openai.com/api/reference/resources/responses
 *    xAI: same API and event names — https://docs.grok.com/developers/model-capabilities/text/streaming.md
 *    Events: response.output_text.delta {delta}; response.output_item.done {item: function_call{call_id,name,arguments}};
 *            response.completed {response.usage{input_tokens, input_tokens_details.cached_tokens, output_tokens}};
 *            response.failed / response.incomplete / error.
 *    Tool results: input items {type:"function_call_output", call_id, output} after the model's function_call items.
 *    Function tools: {type:"function", name, description, parameters, strict} — strict:false because our schemas
 *    have optional fields (https://developers.openai.com/api/docs/guides/function-calling).
 *
 * 2. Chat Completions — Gemini OpenAI-compatibility (https://aistudio.google.com/docs/openai) and custom
 *    OpenAI-compatible endpoints: POST {base}/chat/completions, stream:true, stream_options.include_usage,
 *    max_completion_tokens; deltas in choices[0].delta.content and choices[0].delta.tool_calls[{index,id,function}]
 *    accumulated by index; tool results as {role:"tool", tool_call_id, content}
 *    (https://developers.openai.com/api/reference/resources/chat).
 */
import type { ChatAdapter, ProviderTurn, StepResult, ToolCall, TurnParams } from '../runner';
import type { ProviderId } from '../providers';

export const BASE_URLS: Partial<Record<ProviderId, string>> = {
  openai: 'https://api.openai.com/v1',
  xai: 'https://api.x.ai/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
};

class HttpError extends Error {
  constructor(message: string, public readonly status: number) { super(message); }
}

/** Parse a text/event-stream body into JSON events. */
async function* sse(res: Response, signal: AbortSignal): AsyncGenerator<Record<string, unknown>> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      if (signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i).replace(/^\r?\n\r?\n/, '');
        const data = chunk.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
        if (!data || data === '[DONE]') continue;
        try { yield JSON.parse(data); } catch { /* ignore keep-alives / partial */ }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

async function post(url: string, key: string, body: unknown, signal: AbortSignal): Promise<Response> {
  const res = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' }, body: JSON.stringify(body), signal, redirect: 'error' });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try { const j = (await res.json()) as { error?: { message?: string } | string }; msg = typeof j.error === 'string' ? j.error : j.error?.message ?? msg; } catch { /* not JSON */ }
    throw new HttpError(msg, res.status);
  }
  return res;
}

function parseArgs(id: string, name: string, raw: string): ToolCall {
  try {
    const v = raw ? JSON.parse(raw) : {};
    if (v && typeof v === 'object' && !Array.isArray(v)) return { id, name, input: v as Record<string, unknown> };
  } catch { /* fall through */ }
  return { id, name, input: {}, invalid: raw };
}

// ------------------------------------------------------------------ Responses API (OpenAI, xAI)

export function responsesAdapter(provider: ProviderId): ChatAdapter {
  return (p: TurnParams): ProviderTurn => {
    const base = (p.baseUrl ?? BASE_URLS[provider] ?? '').replace(/\/+$/, '');
    const input: unknown[] = p.history.map((t) => ({ role: t.role, content: t.content }));
    const tools = p.tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.input_schema, strict: false }));
    return {
      async step(onText): Promise<StepResult> {
        const res = await post(`${base}/responses`, p.key, {
          model: p.model,
          instructions: `${p.system.stable}\n\n${p.system.dynamic}`,
          input,
          tools,
          tool_choice: 'auto',
          stream: true,
          store: false,
          max_output_tokens: p.maxTokens,
        }, p.signal);
        const calls: ToolCall[] = [];
        const items: unknown[] = [];
        let usage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
        let stop: StepResult['stop'] = 'end';
        for await (const ev of sse(res, p.signal)) {
          const type = ev.type as string;
          if (type === 'response.output_text.delta' && typeof ev.delta === 'string') onText(ev.delta);
          else if (type === 'response.output_item.done') {
            const item = ev.item as { type?: string; call_id?: string; name?: string; arguments?: string };
            if (item?.type === 'function_call') {
              items.push(item);
              calls.push(parseArgs(item.call_id ?? '', item.name ?? '', item.arguments ?? ''));
            } else if (item?.type === 'message' || item?.type === 'reasoning') items.push(item);
          } else if (type === 'response.completed' || type === 'response.incomplete') {
            const r = ev.response as { usage?: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number } }; incomplete_details?: { reason?: string } };
            const cached = r.usage?.input_tokens_details?.cached_tokens ?? 0;
            usage = { inputTokens: (r.usage?.input_tokens ?? 0) - cached, outputTokens: r.usage?.output_tokens ?? 0, cachedTokens: cached };
            if (type === 'response.incomplete') stop = r.incomplete_details?.reason === 'content_filter' ? 'refusal' : 'max_tokens';
          } else if (type === 'response.failed' || type === 'error') {
            const e = (ev.response as { error?: { message?: string } } | undefined)?.error ?? (ev as { message?: string });
            throw new HttpError(e.message ?? 'The provider reported an error.', 502);
          }
        }
        if (calls.length && stop === 'end') stop = 'tool_use';
        if (calls.length) input.push(...items);
        return { stop, toolCalls: calls, usage };
      },
      addToolResults(results) {
        for (const r of results) input.push({ type: 'function_call_output', call_id: r.id, output: r.isError ? `ERROR: ${r.content}` : r.content });
      },
    };
  };
}

// ------------------------------------------------------------------ Chat Completions (Gemini compat, custom)

export function chatCompletionsAdapter(provider: ProviderId): ChatAdapter {
  return (p: TurnParams): ProviderTurn => {
    const base = (p.baseUrl ?? BASE_URLS[provider] ?? '').replace(/\/+$/, '');
    const messages: unknown[] = [{ role: 'system', content: `${p.system.stable}\n\n${p.system.dynamic}` }, ...p.history.map((t) => ({ role: t.role, content: t.content }))];
    const tools = p.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } }));
    return {
      async step(onText): Promise<StepResult> {
        const res = await post(`${base}/chat/completions`, p.key, {
          model: p.model, messages, tools, tool_choice: 'auto', stream: true, stream_options: { include_usage: true }, max_completion_tokens: p.maxTokens,
        }, p.signal);
        const acc = new Map<number, { id: string; name: string; args: string }>();
        let text = '';
        let finish = '';
        let usage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
        for await (const ev of sse(res, p.signal)) {
          const ch = (ev.choices as { delta?: { content?: string; tool_calls?: { index: number; id?: string; function?: { name?: string; arguments?: string } }[] }; finish_reason?: string }[] | undefined)?.[0];
          if (ch?.delta?.content) { text += ch.delta.content; onText(ch.delta.content); }
          for (const tc of ch?.delta?.tool_calls ?? []) {
            const cur = acc.get(tc.index) ?? { id: '', name: '', args: '' };
            if (tc.id) cur.id = tc.id;
            if (tc.function?.name) cur.name = tc.function.name;
            if (tc.function?.arguments) cur.args += tc.function.arguments;
            acc.set(tc.index, cur);
          }
          if (ch?.finish_reason) finish = ch.finish_reason;
          const u = ev.usage as { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } } | undefined;
          if (u) {
            const cached = u.prompt_tokens_details?.cached_tokens ?? 0;
            usage = { inputTokens: (u.prompt_tokens ?? 0) - cached, outputTokens: u.completion_tokens ?? 0, cachedTokens: cached };
          }
        }
        const calls = [...acc.entries()].sort((a, b) => a[0] - b[0]).map(([i, c]) => parseArgs(c.id || `call_${i}`, c.name, c.args));
        if (calls.length) messages.push({ role: 'assistant', content: text || null, tool_calls: calls.map((c, i) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: [...acc.values()][i]?.args ?? '{}' } })) });
        const stop: StepResult['stop'] = finish === 'length' ? 'max_tokens' : finish === 'content_filter' ? 'refusal' : calls.length ? 'tool_use' : 'end';
        return { stop, toolCalls: calls, usage };
      },
      addToolResults(results) {
        for (const r of results) messages.push({ role: 'tool', tool_call_id: r.id, content: r.isError ? `ERROR: ${r.content}` : r.content });
      },
    };
  };
}
