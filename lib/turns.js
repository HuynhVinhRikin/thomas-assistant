import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';
import { scrub } from './intent.js';

// Lượt chat của từng tenant (API key): câu khách + câu trả lời + tầng đã trả lời, để admin xem hội thoại và nối với request đã gọi model.
// Bên gọi gửi POST /v1/turns sau mỗi lượt. SĐT, email bị che trước khi lưu. Giữ 30 ngày, tối đa MAX_PER_KEY lượt mỗi key.
const file = path.join(DATA_DIR, 'turns.json');
export const RETENTION_MS = 30 * 86_400_000;
const MAX_PER_KEY = 20_000;
const LIM = { id: 80, text: 2000, source: 40, link: 300, info: 300 };
let db = {};
try { db = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { db = {}; }
let dirty = false;
const save = () => { fs.writeFileSync(file + '.tmp', JSON.stringify(db), { mode: 0o600 }); fs.renameSync(file + '.tmp', file); };
setInterval(() => { if (dirty) { dirty = false; try { purge(); save(); } catch { dirty = true; } } }, 5000).unref();

export class TurnError extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }

/** Mã hội thoại / lượt do bên gọi đặt: chỉ nhận ký tự an toàn để làm khóa và hiện lên trang. */
export const cleanId = (v) => (typeof v === 'string' || typeof v === 'number') && /^[\w.:-]{1,80}$/.test(String(v)) ? String(v) : null;

export function record(key, body) {
  const c = cleanId(body?.conversation_id), u = cleanId(body?.turn_id);
  if (!c || !u) throw new TurnError(400, 'invalid_turn', '`conversation_id` và `turn_id` bắt buộc (chữ, số, . : - _; tối đa 80 ký tự).');
  const q = typeof body.question === 'string' ? body.question : '', a = typeof body.reply === 'string' ? body.reply : '';
  if (!q.trim()) throw new TurnError(400, 'invalid_turn', '`question` không được rỗng.');
  const link = typeof body.admin_url === 'string' && /^https?:\/\//.test(body.admin_url) ? body.admin_url.slice(0, LIM.link) : undefined;
  const row = {
    t: Date.now(), c, u,
    q: scrub(q).slice(0, LIM.text), a: scrub(a).slice(0, LIM.text),
    src: typeof body.source === 'string' ? body.source.slice(0, LIM.source) : undefined,
    ms: Number.isFinite(body.ms) ? Math.round(body.ms) : undefined,
    link,
    // Tóm tắt thông tin khách bên gọi đang nhớ (vd "2 khách · 15/01 → 17/01 · Bãi Dứa · có SĐT"), cũng che SĐT/email
    info: typeof body.info === 'string' && body.info.trim() ? scrub(body.info).slice(0, LIM.info) : undefined,
  };
  const l = (db[key.id] ??= []);
  const i = l.findIndex((x) => x.c === c && x.u === u); // gửi lại cùng lượt thì ghi đè
  if (i >= 0) l[i] = row; else l.push(row);
  if (l.length > MAX_PER_KEY) l.splice(0, l.length - MAX_PER_KEY);
  dirty = true;
  return { ok: true };
}

function purge() {
  const cut = Date.now() - RETENTION_MS;
  for (const k of Object.keys(db)) { db[k] = db[k].filter((x) => x.t >= cut); if (!db[k].length) delete db[k]; }
}

export const turnsOf = (keyId, sinceMs = RETENTION_MS) => { const cut = Date.now() - sinceMs; return (db[keyId] ?? []).filter((x) => x.t >= cut); };
export const keysWithTurns = () => Object.keys(db);
export const deleteKey = (keyId) => { delete db[keyId]; dirty = true; };
export const _reset = () => { db = {}; };
