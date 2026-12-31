import type { Config } from './config.js';
import { platformBase } from './kb.js';
import { traceHeaders } from './trace.js';

/** Kết quả phân loại ý định từ Platform (POST /v1/intent). Đang chạy song song: chỉ ghi lại, chưa đổi câu trả lời. */
export interface IntentShadow { intent: string | null; score: number; level: 'high' | 'mid' | 'low'; top?: { intent: string; score: number }[]; ms: number; filler?: string | null; fillerAfterMs?: number | null }

export const intentEnabled = (cfg: Config) => cfg.intentMode !== 'off' && cfg.llmMode === 'live' && !!platformBase(cfg) && !!cfg.llmApiKey;

/** Hỏi Platform câu này thuộc ý định nào. Lỗi, chậm hay chưa cấu hình đều trả null: chat không bao giờ đứng vì phần này. */
export async function classifyRemote(cfg: Config, text: string, fetchImpl: typeof fetch = fetch, timeoutMs = 1500): Promise<IntentShadow | null> {
  if (!intentEnabled(cfg)) return null;
  const t0 = Date.now();
  try {
    const res = await fetchImpl(`${platformBase(cfg)}/intent`, {
      method: 'POST', signal: AbortSignal.timeout(timeoutMs),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.llmApiKey}`, ...traceHeaders() },
      body: JSON.stringify({ text: text.slice(0, 300), ...(cfg.thomasModel ? { model: cfg.thomasModel } : {}) }),
    });
    if (!res.ok) return null;
    const j: any = await res.json();
    if (!j || typeof j.score !== 'number' || !['high', 'mid', 'low'].includes(j.level)) return null;
    return { intent: j.intent ?? null, score: j.score, level: j.level, top: Array.isArray(j.top) ? j.top.slice(0, 3).map((x: any) => ({ intent: String(x.intent), score: Number(x.score) })) : undefined, ms: Date.now() - t0,
      filler: typeof j.filler === 'string' && j.filler.trim() ? j.filler.trim().slice(0, 200) : null,
      fillerAfterMs: Number.isFinite(j.filler_after_ms) ? Number(j.filler_after_ms) : null };
  } catch { return null; }
}
