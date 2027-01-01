// Đồng bộ với Thomas Platform: model trả lời khách là một pipeline do Platform quản lý (gán theo API key hoặc mặc định).
// Admin Here hỏi GET /v1/model để hiện đúng model đang chạy, ai quản lý, các bước của pipeline và danh sách model được chọn.
import type { Config } from './config.js';
import { platformBase } from './kb.js';

export interface ThomasStep { id: string; name: string; type: string; when: string | null }
export interface ThomasModel { model: string; name: string; version: number; description: string; steps: ThomasStep[] }
export interface ThomasInfo {
  reply: (ThomasModel & { managedBy: 'key' | 'default' }) | { model: null; managedBy: null };
  assigned: string | null; assignedLive: boolean; options: ThomasModel[];
}

let cache: { at: number; key: string; v: ThomasInfo | null } | null = null;
const TTL = 30_000;

/** Model trả lời khách theo Platform. Chưa nối Platform, Platform cũ (chưa có /v1/model) hay lỗi: null, admin vẫn chạy bình thường. */
export async function thomasInfo(cfg: Config, fetchImpl: typeof fetch = fetch, fresh = false): Promise<ThomasInfo | null> {
  const base = platformBase(cfg);
  if (!base || !cfg.llmApiKey || cfg.llmMode !== 'live') return null;
  const key = base + '|' + cfg.llmApiKey.slice(-6);
  if (!fresh && cache && cache.key === key && Date.now() - cache.at < TTL) return cache.v;
  let v: ThomasInfo | null = null;
  try {
    const r = await fetchImpl(`${base}/model`, { signal: AbortSignal.timeout(3000), headers: { authorization: `Bearer ${cfg.llmApiKey}` } });
    if (r.ok) { const j: any = await r.json(); if (j && j.reply && Array.isArray(j.options)) v = j as ThomasInfo; }
  } catch { /* Platform không trả lời: coi như chưa nối */ }
  cache = { at: Date.now(), key, v };
  return v;
}

/**
 * Model thật sự viết câu trả lời cho khách (nhóm "AI viết"):
 * Platform gán theo key thì luôn là model đó; không thì model chọn ở trang Chế độ AI; không nữa thì THOMAS_MODEL / model mặc định của Platform.
 */
export function effectiveReplyModel(t: ThomasInfo | null, chosen: string, envModel: string): { model: string | null; by: 'thomas' | 'admin' | 'default' | 'env' } {
  if (t?.reply.model && t.reply.managedBy === 'key') return { model: t.reply.model, by: 'thomas' };
  if (chosen) return { model: chosen, by: 'admin' };
  // Platform 1.13: model mặc định chỉ áp cho lời gọi không ghi model; Here luôn ghi tên nên chỉ rơi vào đây khi .env để trống
  if (t?.reply.model && t.reply.managedBy === 'default' && !envModel) return { model: t.reply.model, by: 'default' };
  return { model: envModel || null, by: 'env' };
}
