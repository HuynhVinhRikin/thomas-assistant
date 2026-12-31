import { z } from 'zod';
import type { Db } from './db.js';

/** Kịch bản trả lời của chủ nhà. Lưu riêng khỏi cấu hình homestay (và khỏi Google Sheet) để đồng bộ Sheet không ghi đè. */
export const ScriptsSchema = z.object({
  replies: z.object({
    greeting: z.string().max(400).default(''), // trống = dùng lời chào đầu chat
    thanks: z.string().max(400).default('Dạ không có gì ạ! Anh/chị cần em hỗ trợ thêm gì cứ nhắn em nhé.'),
    bye: z.string().max(400).default('Dạ em chào anh/chị, hẹn gặp lại ạ!'),
    ack: z.string().max(400).default('Dạ vâng ạ. Anh/chị cần em hỗ trợ thêm gì không ạ?'),
    offtopic: z.string().max(400).default('Dạ em chỉ hỗ trợ các câu hỏi về homestay như phòng, giá, đặt phòng, chính sách ạ. Anh/chị cần em giúp gì về homestay không ạ?'),
    spam: z.string().max(400).default('Dạ em chưa hiểu ý anh/chị ạ. Anh/chị nhắn rõ hơn giúp em, hoặc chọn một gợi ý bên dưới nhé.'),
    unknown: z.string().max(600).default(''), // trống = câu mặc định "chưa có thông tin xác nhận" kèm liên hệ
  }).prefault({}),
  /** Giọng điệu, xưng hô, vai trò của AI. Trống = mặc định (DEFAULT_PERSONA). Lõi quy tắc do Thomas giữ, không sửa ở đây. */
  persona: z.string().max(800).default(''),
  /** Dặn thêm cho AI (chỉ dùng khi câu hỏi phải qua AI). */
  llmNotes: z.string().max(1500).default(''),
  routing: z.object({
    smalltalk: z.boolean().default(true), // chào hỏi, cảm ơn, tạm biệt, "ok" -> trả lời có sẵn, không gọi AI
    spam: z.boolean().default(true),      // tin vô nghĩa, link, lặp liên tục -> trả lời có sẵn
    data: z.boolean().default(true),      // nút gợi ý và câu ngắn hỏi giá/phòng/tiện nghi/chính sách/FAQ -> trả lời thẳng từ dữ liệu
  }).prefault({}),
});
export type Scripts = z.infer<typeof ScriptsSchema>;

export const CrmSchema = z.object({
  url: z.string().max(300).default(''),     // vd https://herevt-live-demo.v-servia.id.vn (gốc CRM, không có / ở cuối)
  apiKey: z.string().max(200).default(''),  // X-API-Key của CRM (không bắt buộc cho tra cứu phòng trống công khai)
});
export type CrmCfg = z.infer<typeof CrmSchema>;

function load<T>(db: Db, key: string, schema: z.ZodType<T>): T {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
  let raw: unknown = {};
  try { if (row) raw = JSON.parse(row.value); } catch { /* dùng mặc định */ }
  const p = schema.safeParse(raw);
  return p.success ? p.data : schema.parse({});
}
function save<T>(db: Db, key: string, v: T): void {
  db.prepare('INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(v));
}

export const getScripts = (db: Db) => load(db, 'scripts', ScriptsSchema);
export const saveScripts = (db: Db, v: Scripts) => save(db, 'scripts', v);
export const getCrm = (db: Db) => load(db, 'crm', CrmSchema);
export const saveCrm = (db: Db, v: CrmCfg) => save(db, 'crm', v);

/** Giới hạn tin nhắn/ngày chỉnh trên admin. null = dùng DAILY_CHAT_LIMIT trong .env. */
export const LimitsSchema = z.object({
  dailyChatLimit: z.number().int().min(1).max(100000).nullable().default(null),
});
export type Limits = z.infer<typeof LimitsSchema>;
export const getLimits = (db: Db) => load(db, 'limits', LimitsSchema);
export const saveLimits = (db: Db, v: Limits) => save(db, 'limits', v);
export const effectiveDailyLimit = (db: Db, envDefault: number) => getLimits(db).dailyChatLimit ?? envDefault;

/** Chế độ AI chỉnh trên admin (không cần sửa .env/restart). 'default' = giữ đúng hành vi cũ theo .env. */
export const LLM_MODES = ['default', 'fast', 'balanced', 'thinking', 'custom'] as const;
export const LlmSettingsSchema = z.object({
  mode: z.enum(LLM_MODES).default('default'),
  model: z.string().trim().max(120).default(''),      // trống = dùng LLM_MODEL trong .env
  extraBody: z.string().max(1000).default(''),        // JSON gộp thêm vào body (payload) gửi platform, vd {"enable_thinking": false}
  extraQuery: z.string().max(500).default(''),        // JSON thành query string (?a=b) trên URL gọi platform
  maxTokens: z.number().int().min(16).max(8000).nullable().default(null), // ghi đè số token trả lời tối đa
  timeoutSec: z.number().int().min(2).max(120).nullable().default(null),  // ghi đè thời gian chờ tối đa
});
export type LlmSettings = z.infer<typeof LlmSettingsSchema>;
export const getLlmSettings = (db: Db) => load(db, 'llm', LlmSettingsSchema);
export const saveLlmSettings = (db: Db, v: LlmSettings) => save(db, 'llm', v);

export interface Tuning { thinking: 'off' | 'on' | null; maxTokens?: number; timeoutMs?: number; deadlineMs?: number; model?: string; extraBody?: Record<string, unknown>; extraQuery?: Record<string, unknown> }
export const PRESETS: Record<'fast' | 'balanced' | 'thinking', Omit<Tuning, 'model' | 'extraBody'>> = {
  fast:     { thinking: 'off', maxTokens: 150, timeoutMs: 10_000, deadlineMs: 12_000 },
  balanced: { thinking: 'off', maxTokens: 300, timeoutMs: 20_000, deadlineMs: 30_000 },
  thinking: { thinking: 'on',  maxTokens: 800, timeoutMs: 45_000, deadlineMs: 60_000 },
};
export function parseExtraBody(raw: string): Record<string, unknown> | null {
  if (!raw.trim()) return null;
  try { const j = JSON.parse(raw); return j && typeof j === 'object' && !Array.isArray(j) ? j : null; } catch { return null; }
}
export function tuningOf(l: LlmSettings): Tuning | null {
  const extra = parseExtraBody(l.extraBody), query = parseExtraBody(l.extraQuery);
  if (l.mode === 'default' && !l.model && !extra && !query && !l.maxTokens && !l.timeoutSec) return null;
  const t: Tuning = { thinking: null, ...(l.mode === 'default' || l.mode === 'custom' ? {} : PRESETS[l.mode]) };
  if (l.model) t.model = l.model;
  if (extra) t.extraBody = extra;
  if (query) t.extraQuery = query;
  if (l.maxTokens) t.maxTokens = l.maxTokens;
  if (l.timeoutSec) { t.timeoutMs = l.timeoutSec * 1000; t.deadlineMs = t.timeoutMs + 2000; }
  return t;
}
