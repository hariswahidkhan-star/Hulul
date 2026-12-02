/**
 * Anthropic (Claude) chat adapter — official SDK, Messages API with streaming, adaptive thinking, effort and
 * server-side refusal fallback. Native content (including thinking blocks) is appended unchanged on each round.
 * API reference: https://platform.claude.com/docs/en/api/overview
 */
import Anthropic from '@anthropic-ai/sdk';
import type { ChatAdapter, ProviderTurn, StepResult, ToolCall, TurnParams } from '../runner';

const clients = new Map<string, Anthropic>();
function client(apiKey: string): Anthropic {
  let c = clients.get(apiKey);
  if (!c) {
    if (clients.size > 4) clients.clear();
    c = new Anthropic({ apiKey, maxRetries: 2, timeout: 120_000 });
    clients.set(apiKey, c);
  }
  return c;
}

export const anthropicAdapter: ChatAdapter = (p: TurnParams): ProviderTurn => {
  const messages: Anthropic.Beta.BetaMessageParam[] = p.history.map((t) => ({ role: t.role, content: t.content }));
  const system: Anthropic.Beta.BetaTextBlockParam[] = [
    { type: 'text', text: p.system.stable, cache_control: { type: 'ephemeral' } },
    { type: 'text', text: p.system.dynamic },
  ];
  const tools: Anthropic.Beta.BetaTool[] = p.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema as Anthropic.Beta.BetaTool.InputSchema, eager_input_streaming: true }));
  let retries = 0;

  return {
    async step(onText) {
      for (;;) {
        const stream = client(p.key).beta.messages.stream(
          {
            model: p.model,
            max_tokens: p.maxTokens,
            betas: ['server-side-fallback-2026-07-01'],
            fallbacks: 'default',
            thinking: { type: 'adaptive' },
            output_config: { effort: p.effort },
            system,
            tools,
            messages,
          },
          { signal: p.signal },
        );
        stream.on('text', onText);
        let m: Anthropic.Beta.BetaMessage;
        try {
          m = await stream.finalMessage();
        } catch (e) {
          // Unparseable streamed tool input or dropped connection: re-issue (API errors are rethrown).
          if (e instanceof Anthropic.APIError || p.signal.aborted || retries++ >= 2) throw e;
          continue;
        }
        retries = 0;
        if (m.stop_reason === 'pause_turn') { messages.push({ role: 'assistant', content: m.content }); continue; }
        const calls: ToolCall[] = m.content
          .filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use')
          .map((b) => (b.input && typeof b.input === 'object' ? { id: b.id, name: b.name, input: b.input as Record<string, unknown> } : { id: b.id, name: b.name, input: {}, invalid: JSON.stringify(b.input) }));
        if (calls.length && m.stop_reason !== 'max_tokens' && m.stop_reason !== 'refusal') messages.push({ role: 'assistant', content: m.content });
        const r: StepResult = {
          stop: m.stop_reason === 'refusal' ? 'refusal' : m.stop_reason === 'max_tokens' ? 'max_tokens' : calls.length ? 'tool_use' : 'end',
          toolCalls: m.stop_reason === 'refusal' ? [] : calls,
          usage: { inputTokens: (m.usage.input_tokens ?? 0) + (m.usage.cache_creation_input_tokens ?? 0), outputTokens: m.usage.output_tokens ?? 0, cachedTokens: m.usage.cache_read_input_tokens ?? 0 },
        };
        return r;
      }
    },
    addToolResults(results) {
      messages.push({ role: 'user', content: results.map((r) => ({ type: 'tool_result' as const, tool_use_id: r.id, content: r.content, ...(r.isError ? { is_error: true } : {}) })) });
    },
  };
};
