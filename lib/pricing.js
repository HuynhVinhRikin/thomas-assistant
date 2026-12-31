// Giá niêm yết để ước tính chi phí trên trang phân tích. USD / 1 triệu token (prompt ≤ 100K).
// Model chạy local (Ollama) không tính tiền token; chi phí thật là điện và máy, không đưa vào đây.
const RATES = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'claude-sonnet-5-6': { input: 2, output: 10 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-opus-5-6': { input: 4, output: 20 },
  'claude-opus-5-5': { input: 4, output: 20 },
  'claude-fable-5-2': { input: 8, output: 40 },
  'claude-haiku-4-5': { input: 1, output: 5 },
  'claude-sonnet-4-6': { input: 3, output: 15 },
};
export const USD_VND = Number(process.env.USD_VND) || 25000;

/** model dạng "anthropic:claude-haiku-5-5" hoặc "ollama:qwen3:0.6b". Trả { usd, vnd, known }. */
export function costOf(model, promptTokens, completionTokens) {
  if (!model || !model.startsWith('anthropic:')) return { usd: 0, vnd: 0, known: true };
  const r = RATES[model.slice('anthropic:'.length)];
  if (!r) return { usd: 0, vnd: 0, known: false };
  const usd = (promptTokens * r.input + completionTokens * r.output) / 1e6;
  return { usd, vnd: usd * USD_VND, known: true };
}
