import crypto from 'crypto';
import type Anthropic from '@anthropic-ai/sdk';
import { config } from '../../config';

// Lets the AI agent run on Google Gemini. The agent itself keeps working with Claude-style messages
// (text, tool_use, tool_result); this file translates them to Gemini's generateContent format and back,
// so the tools, safety rules and the Approve step are exactly the same whichever AI is used.

export class GeminiError extends Error {
  constructor(public status: number, message: string, public reason = '') { super(message); }
}

interface Part {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: { id?: string; name: string; args?: Record<string, unknown> };
  functionResponse?: { name: string; response: Record<string, unknown> };
}
interface GContent { role: 'user' | 'model'; parts: Part[] }

/** Gemini signs its own turns; the signature must go back with that turn, unchanged. Kept on our copy of the block. */
const SIG = 'gemini_signature';
const withSig = (sig: string | undefined) => (sig ? { thoughtSignature: sig } : {});

type Params = Anthropic.MessageCreateParamsNonStreaming;

/** Claude-style request -> Gemini request body. */
export function toGemini(params: Params) {
  const toolName = new Map<string, string>(); // tool_use id -> tool name (Gemini matches answers by name)
  const contents: GContent[] = [];
  for (const m of params.messages) {
    const role = m.role === 'assistant' ? 'model' : 'user';
    const blocks: any[] = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content;
    const parts: Part[] = [];
    for (const b of blocks) {
      if (b.type === 'text') { if (b.text) parts.push({ text: b.text, ...withSig(b[SIG]) }); }
      else if (b.type === 'tool_use') { toolName.set(b.id, b.name); parts.push({ functionCall: { name: b.name, args: b.input ?? {} }, ...withSig(b[SIG]) }); }
      else if (b.type === 'tool_result') {
        const text = typeof b.content === 'string' ? b.content : (b.content ?? []).map((c: any) => c.text ?? '').join('\n');
        parts.push({ functionResponse: { name: toolName.get(b.tool_use_id) ?? 'unknown', response: b.is_error ? { error: text } : { result: text } } });
      }
    }
    if (!parts.length) parts.push({ text: ' ' });
    const last = contents.at(-1);
    if (last?.role === role) last.parts.push(...parts); else contents.push({ role, parts });
  }
  const system = typeof params.system === 'string' ? params.system : (params.system ?? []).map((b) => b.text).join('\n\n');
  return {
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    contents,
    ...(params.tools?.length
      ? {
          tools: [{ functionDeclarations: (params.tools as Anthropic.Tool[]).map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.input_schema })) }],
          toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
        }
      : {}),
    generationConfig: { maxOutputTokens: params.max_tokens },
  };
}

const REFUSED = new Set(['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'RECITATION', 'IMAGE_SAFETY']);

/** Gemini answer -> Claude-style message. Only the first tool call is kept: the agent does one step at a time. */
export function fromGemini(json: any, model: string): Anthropic.Message {
  const cand = json?.candidates?.[0];
  const content: any[] = [];
  let tool = false;
  for (const p of (cand?.content?.parts ?? []) as Part[]) {
    if (p.thought) continue; // the model's private thinking is not shown
    if (p.functionCall && !tool) {
      tool = true;
      content.push({ type: 'tool_use', id: 'gm_' + crypto.randomBytes(9).toString('base64url'), name: p.functionCall.name, input: p.functionCall.args ?? {}, ...(p.thoughtSignature ? { [SIG]: p.thoughtSignature } : {}) });
    } else if (typeof p.text === 'string' && p.text) {
      const prev = content.at(-1);
      if (prev?.type === 'text') { prev.text += p.text; if (!prev[SIG] && p.thoughtSignature) prev[SIG] = p.thoughtSignature; }
      else content.push({ type: 'text', text: p.text, citations: null, ...(p.thoughtSignature ? { [SIG]: p.thoughtSignature } : {}) });
    }
  }
  const finish = String(cand?.finishReason ?? '');
  const blocked = !cand && json?.promptFeedback?.blockReason;
  const stop = tool ? 'tool_use' : blocked || REFUSED.has(finish) ? 'refusal' : finish === 'MAX_TOKENS' ? 'max_tokens' : 'end_turn';
  const u = json?.usageMetadata ?? {};
  return {
    id: 'gm_' + crypto.randomBytes(9).toString('base64url'),
    type: 'message',
    role: 'assistant',
    model,
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage: { input_tokens: u.promptTokenCount ?? 0, output_tokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) },
  } as unknown as Anthropic.Message;
}

/** One request to Gemini with the server's key. The key goes in a header, never in the link. */
export async function geminiCreate(params: Params): Promise<Anthropic.Message> {
  const model = config.GEMINI_MODEL;
  const body = JSON.stringify(toGemini(params));
  // Gemini is sometimes briefly overloaded (503 "high demand"): try once more after a short pause
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.GEMINI_API_KEY },
      body,
      signal: AbortSignal.timeout(60_000),
    });
    const json: any = await res.json().catch(() => ({}));
    if (res.ok) return fromGemini(json, model);
    if ((res.status === 503 || res.status === 500) && attempt < 2) { await new Promise((r) => setTimeout(r, 2000)); continue; }
    throw new GeminiError(res.status, String(json?.error?.message ?? `HTTP ${res.status}`), String(json?.error?.status ?? ''));
  }
}
