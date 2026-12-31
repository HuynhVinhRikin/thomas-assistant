import Anthropic from '@anthropic-ai/sdk';
import { config } from './config.js';
import { tune } from './tuning.js';

// Backend Anthropic: cùng giao diện chat() với lib/ollama.js để pipeline không cần biết bên dưới là model nào.
let client = null;
const getClient = () => {
  if (!config.anthropicApiKey) throw Object.assign(new Error('Chưa cài ANTHROPIC_API_KEY trong file .env'), { status: 503, code: 'anthropic_no_key' });
  return (client ||= new Anthropic({ apiKey: config.anthropicApiKey, maxRetries: 1 }));
};

/** Gộp các lượt cùng vai trò và bỏ lượt assistant đứng đầu (API yêu cầu bắt đầu bằng user). */
export function toAnthropic(messages) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const out = [];
  for (const m of messages) {
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    const last = out[out.length - 1];
    if (last && last.role === m.role) last.content += '\n' + m.content;
    else out.push({ role: m.role, content: m.content });
  }
  while (out.length && out[0].role !== 'user') out.shift();
  return { system, messages: out };
}

// Opus 5.5/5.6 và Sonnet 5.6 không cho tắt suy nghĩ: chỉ hạ effort xuống low.
const cannotDisableThinking = (model) => /opus-5-[56]|sonnet-5-6/.test(model);

/** Nhanh = tắt suy nghĩ + effort low. Suy nghĩ = adaptive + effort high. Không gửi temperature (Haiku 5.5 / Opus 5.x từ chối giá trị khác mặc định). */
export function modeParams(model, think) {
  if (think) return { thinking: { type: 'adaptive' }, output_config: { effort: 'high' } };
  return { ...(cannotDisableThinking(model) ? {} : { thinking: { type: 'disabled' } }), output_config: { effort: 'low' } };
}

export const info = () => ({ backend: 'anthropic', model: config.anthropicModel, ready: !!config.anthropicApiKey });

export async function chat(messages, { maxTokens = 512, think = false, onDelta, signal } = {}) {
  const { system, messages: msgs } = toAnthropic(messages);
  const model = config.anthropicModel;
  try {
    const stream = getClient().messages.stream({
      model, system: system || undefined, messages: msgs,
      max_tokens: maxTokens + (think ? tune.thinkBudget : 0),
      ...modeParams(model, think),
    }, signal ? { signal } : undefined);
    if (onDelta) stream.on('text', onDelta);
    const r = await stream.finalMessage();
    if (r.stop_reason === 'refusal') throw Object.assign(new Error('Model từ chối trả lời câu này'), { status: 422, code: 'refused' });
    const text = r.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
    return { text, usage: { prompt_tokens: r.usage.input_tokens, completion_tokens: r.usage.output_tokens }, truncated: r.stop_reason === 'max_tokens' };
  } catch (e) {
    if (e instanceof Anthropic.APIError) {
      // Không lộ chi tiết nhà cung cấp cho khách: chỉ báo lỗi chung của platform
      console.error('[anthropic]', e.status, e.message);
      throw Object.assign(new Error(e.status === 429 ? 'Hệ thống đang quá tải, thử lại sau' : 'Model tạm thời không phản hồi'), { status: e.status === 429 ? 429 : 502, code: 'upstream_error' });
    }
    throw e;
  }
}
