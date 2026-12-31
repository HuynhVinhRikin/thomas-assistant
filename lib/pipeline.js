import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config, DATA_DIR } from './config.js';
import * as llm from './llm.js';

/**
 * PIPELINE — mỗi câu hỏi đi qua các tầng rẻ → đắt, tầng nào trả lời được thì dừng:
 *   1. validate   : rỗng / quá dài / sai định dạng  → từ chối ngay
 *   (2–3 chỉ chạy khi request không có system prompt)
 *   2. rules      : chào hỏi, cảm ơn, tạm biệt, phép tính, giờ/ngày → trả lời bằng code
 *   3. faq        : khớp câu hỏi thường gặp (data/faq.json)          → trả lời có sẵn
 *   4. cache      : đã từng hỏi câu y hệt (LRU + TTL)                 → trả lại kết quả cũ
 *   5. coalesce   : đang có request giống hệt chạy → chờ chung kết quả (không gọi LLM 2 lần)
 *   6. llm        : Qwen3 0.6B qua Ollama (có hàng đợi giới hạn song song)
 */

export const stats = { total: 0, validate: 0, rules: 0, faq: 0, cache: 0, coalesce: 0, llm: 0, errors: 0, startedAt: Date.now() };

// ---------- chuẩn hoá ----------
const fold = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');
export const norm = (s) => fold(s).toLowerCase().replace(/[^\p{L}\p{N}+\-*/().%\s]/gu, ' ').replace(/\s+/g, ' ').trim();

// ---------- 2. rules ----------
const GREET = /^(hi|hello|hey|alo|chao|xin chao|chao ban|good (morning|afternoon|evening)|yo)( .{0,12})?$/;
const THANKS = /^(cam on|thanks|thank you|thx|tks|cảm ơn)( .{0,20})?$/;
const BYE = /^(bye|goodbye|tam biet|hen gap lai|see you)( .{0,12})?$/;
const MATH = /^[\d\s+\-*/().%,]+$/;

function safeMath(expr) {
  const e = expr.replace(/,/g, '.').replace(/%/g, '/100');
  if (!/\d/.test(e) || !/[+\-*/]/.test(e) || e.length > 60 || /[*/+\-]{3,}|\*\*/.test(e)) return null;
  try {
    const v = Function(`"use strict";return (${e})`)();
    return Number.isFinite(v) ? String(Math.round(v * 1e9) / 1e9) : null;
  } catch { return null; }
}

function rules(q) {
  if (GREET.test(q)) return 'Xin chào! Mình là trợ lý AI của Thomas. Bạn cần mình giúp gì?';
  if (THANKS.test(q)) return 'Không có gì! Cần gì cứ hỏi mình nhé.';
  if (BYE.test(q)) return 'Tạm biệt, hẹn gặp lại bạn!';
  if (MATH.test(q)) { const v = safeMath(q); if (v !== null) return `${q.replace(/\s+/g, ' ')} = ${v}`; }
  if (/^(may gio|bay gio la may gio|what time is it|time now)/.test(q))
    return 'Bây giờ là ' + new Date().toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }) + ' (GMT+7).';
  if (/^(hom nay la ngay may|ngay may|what is today|today date)/.test(q))
    return 'Hôm nay là ' + new Date().toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'full' }) + '.';
  return null;
}

// ---------- 3. faq ----------
function loadFaq() {
  try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'faq.json'), 'utf8')); } catch { return []; }
}
let faq = loadFaq();
export const reloadFaq = () => (faq = loadFaq());
function faqLookup(q) {
  for (const f of faq) for (const m of f.match) if (q === m || q.includes(m)) return f.answer;
  return null;
}

// ---------- 4. cache (LRU + TTL) ----------
const cache = new Map();
const CACHE_MAX = 1000;
const cacheKey = (msgs, opts) =>
  crypto.createHash('sha256').update(JSON.stringify([llm.modelName(), opts.temperature ?? 0.7, opts.maxTokens ?? 512, !!opts.think, msgs.map((m) => [m.role, norm(m.content)])])).digest('hex');
function cacheGet(k) {
  const e = cache.get(k);
  if (!e) return null;
  if (Date.now() > e.exp) { cache.delete(k); return null; }
  cache.delete(k); cache.set(k, e); // đẩy lên đầu LRU
  return e.val;
}
function cacheSet(k, val) {
  cache.set(k, { val, exp: Date.now() + config.cacheTtlMs });
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
}
export const cacheSize = () => cache.size;
export const clearCache = () => cache.clear();

// ---------- 5. coalesce ----------
const inflight = new Map();

// ---------- chạy pipeline ----------
export class PipelineError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

function validate(messages) {
  if (!Array.isArray(messages) || !messages.length || messages.length > 40) throw new PipelineError(400, 'invalid_messages', '`messages` phải là mảng 1–40 phần tử');
  let total = 0;
  for (const m of messages) {
    if (!m || !['system', 'user', 'assistant'].includes(m.role) || typeof m.content !== 'string') throw new PipelineError(400, 'invalid_messages', 'Mỗi message cần role (system|user|assistant) và content dạng chuỗi');
    total += m.content.length;
  }
  if (total > config.maxInputChars) throw new PipelineError(413, 'too_long', `Tổng độ dài vượt ${config.maxInputChars} ký tự`);
  const last = messages[messages.length - 1];
  if (last.role !== 'user' || !last.content.trim()) throw new PipelineError(400, 'invalid_messages', 'Message cuối phải là của user và không rỗng');
}

/**
 * @returns {Promise<{text:string, stage:string, usage:object, ms:number}>}
 * onDelta chỉ được gọi ở tầng llm (stream thật). Các tầng khác trả nguyên văn 1 lần.
 */
export async function run(messages, opts = {}, onDelta) {
  const t0 = Date.now();
  stats.total++;
  const done = (stage, text, usage = { prompt_tokens: 0, completion_tokens: 0 }, extra = {}) => {
    stats[stage]++;
    return { text, stage, usage, ms: Date.now() - t0, ...extra };
  };
  try {
    validate(messages);
    const q = norm(messages[messages.length - 1].content);
    // rules/faq là nội dung của Thomas: chỉ áp dụng cho câu đơn, KHÔNG có system prompt.
    // Có system prompt = agent của khách đang dùng API, không được trả lời thay bằng câu chữ của mình.
    const single = messages.length === 1;
    if (single) {
      const r = rules(q);
      if (r) return done('rules', r);
      const f = faqLookup(q);
      if (f) return done('faq', f);
    }
    const key = cacheKey(messages, opts);
    const hit = cacheGet(key);
    if (hit) return done('cache', hit.text, hit.usage);

    const model = llm.modelName();
    if (inflight.has(key)) {
      const r = await inflight.get(key);
      return done('coalesce', r.text, r.usage, { model });
    }
    const p = llm.chat(messages, { ...opts, onDelta });
    inflight.set(key, p);
    try {
      const r = await p;
      if (r.text) cacheSet(key, r);
      return done('llm', r.text, r.usage, { model, timing: r.timing, truncated: r.truncated });
    } finally {
      inflight.delete(key);
    }
  } catch (e) {
    if (!(e instanceof PipelineError)) {
      stats.errors++;
      if (e.code === 'model_missing' || e.code === 'ollama_down') throw new PipelineError(503, e.code, e.message + '. Hãy kích hoạt tải model trong /platform.');
    } else stats.validate++;
    throw e;
  }
}
