import { AsyncLocalStorage } from 'node:async_hooks';
import type { Config } from './config.js';
import { platformBase } from './kb.js';

/**
 * Mã hội thoại + mã lượt của tin đang xử lý. Mọi request gửi Thomas Platform (ý định, vector, model) gắn hai mã này vào header
 * để trang "Khách hàng" trên Platform nối từng lượt chat với các request nó gây ra (token, thời gian đọc prompt, tốc độ).
 */
export interface Trace { conv: string; turn: string }
export const traceStore = new AsyncLocalStorage<Trace>();
export const traceHeaders = (): Record<string, string> => {
  const t = traceStore.getStore();
  return t ? { 'x-thomas-conversation': t.conv, 'x-thomas-turn': t.turn } : {};
};

export const turnLogEnabled = (cfg: Config) => cfg.turnLog !== 'off' && cfg.llmMode === 'live' && !!platformBase(cfg) && !!cfg.llmApiKey;

export interface TurnReport { conversation_id: string; turn_id: string; question: string; reply: string; source: string; ms: number; admin_url?: string; info?: string /* tóm tắt thông tin khách, tên/SĐT chỉ ghi có/chưa */ }

/** Gửi tóm tắt một lượt chat sang Platform (POST /v1/turns). Không chờ, lỗi thì bỏ qua: chat không bao giờ chậm hay hỏng vì phần này. */
export async function reportTurn(cfg: Config, t: TurnReport, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  if (!turnLogEnabled(cfg)) return false;
  try {
    const r = await fetchImpl(`${platformBase(cfg)}/turns`, {
      method: 'POST', signal: AbortSignal.timeout(3000),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.llmApiKey}` },
      body: JSON.stringify({ ...t, question: t.question.slice(0, 2000), reply: t.reply.slice(0, 2000) }),
    });
    return r.ok;
  } catch { return false; }
}
