import { describe, it, expect } from 'vitest';
import { fromGemini, toGemini } from '../src/modules/agent/agent.gemini';

// The Gemini translator: Claude-style messages in, Gemini request out, and Gemini answers back. No network.

const tools = [{ name: 'crm_get', description: 'Read', input_schema: { type: 'object' as const, properties: { path: { type: 'string' } }, required: ['path'] } }];

describe('Gemini translation', () => {
  it('sends the instructions, tools and the whole conversation in Gemini form', () => {
    const body: any = toGemini({
      model: 'x', max_tokens: 800, system: 'Be kind.', tools,
      messages: [
        { role: 'user', content: 'how many leads?' },
        { role: 'assistant', content: [{ type: 'text', text: 'Checking.' }, { type: 'tool_use', id: 'gm_1', name: 'crm_get', input: { path: '/leads' }, gemini_signature: 'SIG1' } as any] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'gm_1', content: 'HTTP 200\n{"meta":{"total":11}}' }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'gm_1', content: 'HTTP 403', is_error: true }] },
      ],
    });
    expect(body.systemInstruction).toEqual({ parts: [{ text: 'Be kind.' }] });
    expect(body.tools[0].functionDeclarations[0]).toEqual({ name: 'crm_get', description: 'Read', parametersJsonSchema: tools[0].input_schema });
    expect(body.generationConfig.maxOutputTokens).toBe(800);
    expect(body.contents.map((c: any) => c.role)).toEqual(['user', 'model', 'user']); // two user turns in a row are joined
    // Gemini's signature goes back with its own call
    expect(body.contents[1].parts[1]).toEqual({ functionCall: { name: 'crm_get', args: { path: '/leads' } }, thoughtSignature: 'SIG1' });
    // tool answers are matched to the tool by name
    expect(body.contents[2].parts[0]).toEqual({ functionResponse: { name: 'crm_get', response: { result: 'HTTP 200\n{"meta":{"total":11}}' } } });
    expect(body.contents[2].parts[1]).toEqual({ functionResponse: { name: 'crm_get', response: { error: 'HTTP 403' } } });
  });

  it('turns a tool call into one tool_use step, keeping its signature and skipping thoughts', () => {
    const m: any = fromGemini({
      candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [
        { text: 'secret thinking', thought: true },
        { text: 'Let me ' }, { text: 'check.' },
        { functionCall: { name: 'crm_get', args: { path: '/leads' } }, thoughtSignature: 'SIG2' },
        { functionCall: { name: 'open_page', args: { path: '/leads' } } },
      ] } }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
    }, 'gemini-flash-latest');
    expect(m.stop_reason).toBe('tool_use');
    expect(m.content).toHaveLength(2); // one joined text, only the first tool call
    expect(m.content[0]).toMatchObject({ type: 'text', text: 'Let me check.' });
    expect(m.content[1]).toMatchObject({ type: 'tool_use', name: 'crm_get', input: { path: '/leads' }, gemini_signature: 'SIG2' });
    expect(m.content[1].id).toMatch(/^gm_/);
    expect(m.usage).toEqual({ input_tokens: 10, output_tokens: 5 });
  });

  it('reports the end of an answer, a cut answer and a blocked one', () => {
    const one = (finishReason: string) => fromGemini({ candidates: [{ finishReason, content: { parts: [{ text: 'Hi' }] } }] }, 'm').stop_reason;
    expect(one('STOP')).toBe('end_turn');
    expect(one('MAX_TOKENS')).toBe('max_tokens');
    expect(one('SAFETY')).toBe('refusal');
    expect(fromGemini({ promptFeedback: { blockReason: 'SAFETY' } }, 'm').stop_reason).toBe('refusal');
  });
});
