import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';
import { embedTexts, kbConfig } from './knowledge.js';
import { PRESETS } from './intent-presets.js';

/**
 * PHÂN LOẠI Ý ĐỊNH — Platform giữ bộ ý định của từng API key (câu mẫu, ngưỡng, vector câu mẫu, log).
 * Khách chỉ gọi POST /v1/intent { text } và nhận { intent, score, level, top }.
 *
 *   level = high  → đủ chắc, bên gọi làm luôn
 *           mid   → lưng chừng, bên gọi nên hỏi lại khách cho chắc
 *           low   → không khớp ý nào, đi tiếp như bình thường
 *
 * Điểm = cosine giữa câu khách và câu mẫu giống nhất của mỗi ý định (vector đã chuẩn hóa).
 * Ý đứng đầu mà sát nút ý thứ hai (cách < MARGIN) thì hạ high xuống mid.
 */

export class IntentError extends Error {
  constructor(status, code, message) { super(message); Object.assign(this, { status, code }); }
}

const MARGIN = 0.03;
const LOG_MAX = 300;
const LIMITS = { intents: 40, examples: 60, exampleChars: 200, textChars: 300, idChars: 40 };

const file = path.join(DATA_DIR, 'intents.json');
let db = {};
try { db = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* chưa có */ }
function save() { fs.writeFileSync(file + '.tmp', JSON.stringify(db), { mode: 0o600 }); fs.renameSync(file + '.tmp', file); }

const norm = (v) => { const n = Math.sqrt(v.reduce((a, x) => a + x * x, 0)) || 1; return v.map((x) => +(x / n).toFixed(5)); };
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
/** Câu khách có thể chứa SĐT, email: che đi trước khi ghi log. */
export const scrub = (t) => String(t).replace(/[^\s@]{1,64}@[^\s@]+\.[a-z]{2,}/gi, '[email]').replace(/(?:\+?84|0)(?:[\s.-]?\d){8,10}/g, '[sđt]');
const sigOf = (set) => crypto.createHash('sha1').update(kbConfig.embedModel + '|' + JSON.stringify(set.intents.map((i) => [i.id, i.examples]))).digest('hex');

/** Kiểm tra và làm sạch bộ ý định gửi lên. */
export function validateSet(body) {
  const list = body?.intents;
  if (!Array.isArray(list) || !list.length) throw new IntentError(400, 'invalid_intents', '`intents` phải là mảng ít nhất 1 ý định: [{ "id", "label", "examples": [...] }]');
  if (list.length > LIMITS.intents) throw new IntentError(413, 'too_many_intents', `Tối đa ${LIMITS.intents} ý định.`);
  const seen = new Set();
  const intents = list.map((x, i) => {
    const id = String(x?.id ?? '').trim().slice(0, LIMITS.idChars);
    if (!/^[a-z0-9_-]+$/i.test(id)) throw new IntentError(400, 'invalid_intent_id', `Ý định #${i + 1}: id chỉ gồm chữ không dấu, số, _ hoặc -.`);
    if (seen.has(id)) throw new IntentError(400, 'duplicate_intent', `Trùng id ý định: ${id}`);
    seen.add(id);
    const examples = [...new Set((Array.isArray(x.examples) ? x.examples : []).map((e) => String(e).trim().slice(0, LIMITS.exampleChars)).filter(Boolean))];
    if (!examples.length) throw new IntentError(400, 'no_examples', `Ý định ${id} chưa có câu mẫu nào.`);
    if (examples.length > LIMITS.examples) throw new IntentError(413, 'too_many_examples', `Ý định ${id}: tối đa ${LIMITS.examples} câu mẫu.`);
    const filler = String(x.filler ?? '').trim().slice(0, LIMITS.exampleChars);
    return { id, label: String(x.label ?? id).trim().slice(0, 80) || id, examples, ...(filler ? { filler } : {}) };
  });
  const t = body.thresholds ?? {};
  const high = Number(t.high ?? 0.72), mid = Number(t.mid ?? 0.6);
  if (!(high > 0 && high <= 1 && mid > 0 && mid <= high)) throw new IntentError(400, 'invalid_thresholds', 'Ngưỡng phải trong (0, 1] và mid ≤ high.');
  // Câu đệm: AI chưa ra chữ nào sau fillerAfterMs thì bên gọi hiện câu đệm theo ý định (bỏ trống = bên gọi dùng mặc định 5 giây)
  let fillerAfterMs = null;
  if (body.fillerAfterMs != null && body.fillerAfterMs !== '') {
    fillerAfterMs = Math.round(Number(body.fillerAfterMs));
    if (!(fillerAfterMs >= 1000 && fillerAfterMs <= 30000)) throw new IntentError(400, 'invalid_filler_delay', 'Thời gian chờ câu đệm phải từ 1 đến 30 giây.');
  }
  const defaultFiller = String(body.defaultFiller ?? '').trim().slice(0, LIMITS.exampleChars) || null;
  return { intents, thresholds: { high, mid }, fillerAfterMs, defaultFiller };
}

const rec = (keyId) => db[keyId];
export const getSet = (keyId) => {
  const r = rec(keyId);
  if (!r) return null;
  return { intents: r.intents, thresholds: r.thresholds, fillerAfterMs: r.fillerAfterMs ?? null, defaultFiller: r.defaultFiller ?? null, updatedAt: r.updatedAt, preset: r.preset ?? null, ready: r.vecs?.sig === sigOf(r) };
};

/** Lưu bộ ý định và vector hóa câu mẫu ngay (lỗi vector hóa thì không lưu). */
export async function putSet(keyId, body, opts = {}) {
  const set = validateSet(body);
  const vecs = await buildVecs(set, opts.embed);
  const old = rec(keyId);
  db[keyId] = { ...set, preset: body.preset ?? null, updatedAt: new Date().toISOString(), vecs, log: old?.log ?? [] };
  save();
  return getSet(keyId);
}

export async function applyPreset(keyId, presetId, opts = {}) {
  const p = PRESETS[presetId];
  if (!p) throw new IntentError(404, 'preset_not_found', 'Không có bộ mẫu này.');
  return putSet(keyId, { intents: p.intents, thresholds: p.thresholds, defaultFiller: p.defaultFiller, fillerAfterMs: p.fillerAfterMs, preset: presetId }, opts);
}

export function deleteSet(keyId) { delete db[keyId]; save(); }

async function buildVecs(set, embed) {
  const items = set.intents.flatMap((i) => i.examples.map((text) => ({ intent: i.id, text })));
  const raw = await embedTexts(items.map((x) => x.text), undefined, embed);
  return { sig: sigOf(set), model: kbConfig.embedModel, items: items.map((x, i) => ({ intent: x.intent, v: norm(raw[i]) })) };
}

/**
 * @param {{id:string}} key
 * @param {{text:string, log?:boolean}} body
 * @param {{embed?:Function}} [opts]
 */
export async function classify(key, body, opts = {}) {
  const t0 = Date.now();
  const text = typeof body?.text === 'string' ? body.text.trim() : '';
  if (!text) throw new IntentError(400, 'invalid_text', '`text` không được rỗng.');
  if (text.length > LIMITS.textChars) throw new IntentError(413, 'text_too_long', `Câu tối đa ${LIMITS.textChars} ký tự.`);
  const r = rec(key.id);
  if (!r) throw new IntentError(404, 'intent_set_not_found', 'Key này chưa có bộ ý định. Admin chọn bộ mẫu hoặc gửi PUT /v1/intent/set.');
  if (r.vecs?.sig !== sigOf(r)) { r.vecs = await buildVecs(r, opts.embed); save(); } // đổi model vector hóa thì tính lại

  const [raw] = await embedTexts([text], undefined, opts.embed);
  const q = norm(raw);
  const best = new Map();
  for (const it of r.vecs.items) { const s = dot(q, it.v); if (s > (best.get(it.intent) ?? -1)) best.set(it.intent, s); }
  const labels = new Map(r.intents.map((i) => [i.id, i.label]));
  const top = [...best.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([id, s]) => ({ intent: id, label: labels.get(id) ?? id, score: +s.toFixed(3) }));
  const first = top[0], second = top[1];
  const { high, mid } = r.thresholds;
  let level = first.score >= high ? 'high' : first.score >= mid ? 'mid' : 'low';
  if (level === 'high' && second && first.score - second.score < MARGIN) level = 'mid';
  const fillers = new Map(r.intents.map((i) => [i.id, i.filler]));
  const filler = (level !== 'low' && fillers.get(first.intent)) || r.defaultFiller || null;
  const out = { intent: level === 'low' ? null : first.intent, label: level === 'low' ? null : first.label, score: first.score, level, top, filler, filler_after_ms: r.fillerAfterMs ?? null, ms: Date.now() - t0 };

  if (body.log !== false) {
    r.log = [{ t: Date.now(), text: scrub(text).slice(0, 200), intent: first.intent, score: first.score, level }, ...(r.log ?? [])].slice(0, LOG_MAX);
    logDirty = true;
  }
  return out;
}

// Ghi log ra đĩa theo lô (mỗi câu một lần ghi thì chậm)
let logDirty = false;
setInterval(() => { if (logDirty) { logDirty = false; try { save(); } catch { /* thử lại lượt sau */ } } }, 5000).unref();

/** Log gần nhất của một key; level = 'mid' | 'low' | 'high' để lọc. */
export function logOf(keyId, level, limit = 100) {
  const l = rec(keyId)?.log ?? [];
  return (level ? l.filter((x) => x.level === level) : l).slice(0, limit).map((x) => ({ ...x, at: new Date(x.t).toISOString() }));
}

export function statsOf(keyId) {
  const l = rec(keyId)?.log ?? [];
  const c = { high: 0, mid: 0, low: 0 };
  for (const x of l) c[x.level]++;
  return { total: l.length, ...c };
}

export const allIntentKeys = () => Object.keys(db);
export const _reset = () => { db = {}; };
