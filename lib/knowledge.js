import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config, DATA_DIR } from './config.js';
import { tune } from './tuning.js';
import * as load from './load.js';

/**
 * KNOWLEDGE DUMP — chủ doanh nghiệp (chủ API key) gửi tài liệu lên, platform cắt đoạn + vector hóa rồi trả
 * về MỘT GÓI để họ lưu ở hệ thống của họ. Platform KHÔNG giữ nội dung: chỉ ghi key nào dump lúc nào, bao nhiêu đoạn.
 *
 *   POST /v1/knowledge/dump          gói tài liệu → gói vector (mỗi lần thành công tính 1 trong hạn mức/năm)
 *   POST /v1/knowledge/query-vector  đổi câu hỏi thành vector (chỉ cho gói thuộc đúng key đó)
 *   GET  /v1/knowledge/quota         còn bao nhiêu lần dump
 *
 * Giấu: tên model, cách cắt đoạn, tiền tố gắn vào văn bản khi vector hóa. Gói chỉ ghi mã nội bộ `ix`.
 * Chia sẻ: số chiều (dim), định dạng, nội dung từng đoạn (vốn là dữ liệu của chủ).
 */

const env = process.env;
const int = (v, d) => (Number.isFinite(+v) && +v > 0 ? Math.floor(+v) : d);
export const kbConfig = {
  embedModel: env.EMBED_MODEL || 'qwen3-embedding:0.6b',
  dumpsPerYear: int(env.KB_DUMPS_PER_YEAR, 10),
  windowDays: 365,
  maxBodyBytes: int(env.KB_MAX_BYTES, 512 * 1024),
  maxDocs: int(env.KB_MAX_DOCS, 50),
  maxChunks: int(env.KB_MAX_CHUNKS, 800),
  maxQueryChars: int(env.KB_MAX_QUERY_CHARS, 300),
  chunkChars: 520,
  batch: 16,
};
// Mã nội bộ -> model thật. Đổi model thì thêm mã mới (ix-2), gói cũ vẫn hỏi được bằng mã cũ.
const IX = { 'ix-1': () => kbConfig.embedModel };
const CURRENT_IX = 'ix-1';

export class KbError extends Error {
  constructor(status, code, message, extra = {}) { super(message); Object.assign(this, { status, code, extra }); }
}

// ---------- hạn mức + lịch sử (data/dumps.json, không chứa nội dung) ----------
const file = path.join(DATA_DIR, 'dumps.json');
let db = {};
try { db = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* chưa có */ }
function save() { fs.writeFileSync(file + '.tmp', JSON.stringify(db), { mode: 0o600 }); fs.renameSync(file + '.tmp', file); }
const rec = (keyId) => (db[keyId] ||= { quota: null, history: [] });
const DAY = 86_400_000;

export function quotaOf(keyId, now = Date.now()) {
  const r = db[keyId] || { quota: null, history: [] };
  const limit = r.quota ?? kbConfig.dumpsPerYear;
  const inWin = r.history.filter((h) => now - h.t < kbConfig.windowDays * DAY).sort((a, b) => a.t - b.t);
  const used = inWin.length;
  return {
    limit, used, remaining: Math.max(limit - used, 0), custom: r.quota != null,
    // khi nào có lượt mới: lúc lần dump cũ nhất rời cửa sổ 12 tháng (chỉ có nghĩa khi đã hết lượt)
    nextFreeAt: used >= limit && inWin[used - limit] ? new Date(inWin[used - limit].t + kbConfig.windowDays * DAY).toISOString() : null,
  };
}
export function setQuota(keyId, n) {
  if (!Number.isInteger(n) || n < 0 || n > 1000) throw new KbError(400, 'invalid_quota', 'Hạn mức phải là số nguyên từ 0 đến 1000');
  rec(keyId).quota = n; save();
  return quotaOf(keyId);
}
export const historyOf = (keyId, limit = 30) => (db[keyId]?.history || []).slice(-limit).reverse()
  .map((h) => ({ at: new Date(h.t).toISOString(), indexId: h.indexId, docs: h.docs, chunks: h.chunks, bytes: h.bytes, ms: h.ms }));
export const allDumpKeys = () => Object.keys(db);

// ---------- cắt đoạn ----------
/** Tách theo dòng trống/tiêu đề, gộp tới ~chunkChars, câu quá dài thì cắt ở dấu câu. Văn bản gốc giữ nguyên (không thêm gì vào đoạn trả về). */
export function chunkDocument(text, max = kbConfig.chunkChars) {
  const blocks = String(text).replace(/\r\n?/g, '\n').split(/\n{2,}|\n(?=#{1,6}\s)/).map((b) => b.trim()).filter(Boolean);
  const pieces = [];
  for (const b of blocks) {
    if (b.length <= max * 1.4) { pieces.push(b); continue; }
    let cur = '';
    for (const s of b.split(/(?<=[.!?…。])\s+|\n/)) {
      if (cur && (cur + ' ' + s).length > max) { pieces.push(cur); cur = s; } else cur = cur ? cur + ' ' + s : s;
    }
    if (cur) pieces.push(cur);
  }
  const out = [];
  let cur = '';
  for (const p of pieces) {
    if (cur && (cur + '\n' + p).length > max) { out.push(cur); cur = p; } else cur = cur ? cur + '\n' + p : p;
  }
  if (cur) out.push(cur);
  return out;
}

// ---------- vector hóa (Ollama /api/embed), tối đa EMBED_CONCURRENCY việc cùng lúc ----------
let active = 0; const waiters = [];
const limit = int(env.EMBED_CONCURRENCY, 1);
const acquire = () => (active < limit ? (active++, Promise.resolve()) : new Promise((r) => waiters.push(r)));
const release = () => { const n = waiters.shift(); n ? n() : active--; };

/** @param {(texts:string[])=>Promise<number[][]>} [impl] thay được khi test */
export async function embedTexts(texts, ix = CURRENT_IX, impl) {
  if (impl) return impl(texts);
  const model = IX[ix]?.();
  if (!model) throw new KbError(400, 'unknown_index_version', 'Phiên bản gói không còn được hỗ trợ, cần dump lại.');
  await acquire();
  const op = load.begin('embed');
  try {
    const out = [];
    for (let i = 0; i < texts.length; i += kbConfig.batch) {
      let r;
      try {
        r = await fetch(config.ollamaUrl + '/api/embed', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          // keep_alive giống model trả lời: không gửi thì Ollama tắt model vector sau 5 phút, lượt sau phải nạp lại 6–13 giây
          body: JSON.stringify({ model, input: texts.slice(i, i + kbConfig.batch), truncate: true, keep_alive: tune.keepAlive }),
          signal: AbortSignal.timeout(120_000),
        });
      } catch { throw new KbError(503, 'embed_unavailable', 'Dịch vụ vector hóa chưa sẵn sàng, thử lại sau.'); }
      if (r.status === 404) throw new KbError(503, 'embed_model_missing', 'Model vector hóa chưa được cài trên server. Liên hệ admin.');
      if (!r.ok) throw new KbError(502, 'embed_failed', `Vector hóa lỗi (${r.status}).`);
      const j = await r.json();
      if (!Array.isArray(j.embeddings) || j.embeddings.length !== Math.min(kbConfig.batch, texts.length - i)) throw new KbError(502, 'embed_failed', 'Kết quả vector hóa không hợp lệ.');
      out.push(...j.embeddings);
    }
    return out;
  } finally { load.end(op); release(); }
}

export async function embedInfo() {
  try {
    const j = await (await fetch(config.ollamaUrl + '/api/tags', { signal: AbortSignal.timeout(3000) })).json();
    const m = (j.models || []).find((x) => x.name === kbConfig.embedModel || x.name === kbConfig.embedModel + ':latest');
    return { model: kbConfig.embedModel, installed: !!m, size: m?.size ?? null };
  } catch { return { model: kbConfig.embedModel, installed: false, size: null }; }
}

/** Tải model vector hóa (fire-and-forget, xem trạng thái qua embedInfo). */
export const embedPull = { state: 'idle', error: null };
export function startEmbedPull() {
  if (embedPull.state === 'running') return embedPull;
  Object.assign(embedPull, { state: 'running', error: null });
  fetch(config.ollamaUrl + '/api/pull', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: kbConfig.embedModel, stream: false }) })
    .then(async (r) => { if (!r.ok) throw new Error(`Ollama ${r.status}: ${await r.text()}`); embedPull.state = 'done'; })
    .catch((e) => Object.assign(embedPull, { state: 'error', error: e.message }));
  return embedPull;
}

// ---------- nén vector: chuẩn hóa L2, int8 + hệ số, base64 ----------
export function quantize(vec) {
  const norm = Math.sqrt(vec.reduce((a, x) => a + x * x, 0)) || 1;
  const u = vec.map((x) => x / norm);
  const s = Math.max(...u.map(Math.abs)) || 1;
  const buf = Buffer.alloc(u.length);
  u.forEach((x, i) => buf.writeInt8(Math.max(-127, Math.min(127, Math.round((x / s) * 127))), i));
  return { v: buf.toString('base64'), s: +s.toFixed(6) };
}

// ---------- dump ----------
const running = new Set();

export function validateDocs(docs) {
  if (!Array.isArray(docs) || !docs.length) throw new KbError(400, 'invalid_documents', '`documents` phải là mảng ít nhất 1 tài liệu: [{ "id", "title", "text" }]');
  if (docs.length > kbConfig.maxDocs) throw new KbError(413, 'too_many_documents', `Tối đa ${kbConfig.maxDocs} tài liệu mỗi lần dump.`);
  return docs.map((d, i) => {
    const text = typeof d?.text === 'string' ? d.text.trim() : '';
    if (!text) throw new KbError(400, 'invalid_documents', `Tài liệu #${i + 1} không có \`text\`.`);
    return { id: String(d.id ?? `doc${i + 1}`).slice(0, 80), title: String(d.title ?? '').slice(0, 120), text };
  });
}

/**
 * @param {{id:string,name?:string}} key
 * @param {{embed?:(texts:string[])=>Promise<number[][]>, now?:number}} [opts]
 */
export async function dump(key, rawDocs, opts = {}) {
  const now = opts.now ?? Date.now();
  const docs = validateDocs(rawDocs);
  const q = quotaOf(key.id, now);
  if (q.remaining <= 0) {
    throw new KbError(429, 'dump_quota_exceeded', `Đã dùng ${q.used}/${q.limit} lần dump trong ${kbConfig.windowDays / 30 | 0} tháng gần nhất. Liên hệ admin để tăng hạn mức.`,
      { quota: q });
  }
  if (running.has(key.id)) throw new KbError(409, 'dump_in_progress', 'Đang có một lần dump khác của key này, đợi nó xong.');
  running.add(key.id);
  const t0 = Date.now();
  try {
    const items = [];
    for (const d of docs) for (const text of chunkDocument(d.text)) items.push({ doc: d.id, title: d.title, text });
    if (items.length > kbConfig.maxChunks) throw new KbError(413, 'too_many_chunks', `Tài liệu cắt ra ${items.length} đoạn, vượt giới hạn ${kbConfig.maxChunks}. Hãy chia nhỏ hoặc liên hệ admin.`);
    // tiền tố (tên tài liệu) chỉ dùng lúc vector hóa, không nằm trong đoạn trả về
    const vecs = await embedTexts(items.map((c) => (c.title ? `${c.title}\n${c.text}` : c.text)), CURRENT_IX, opts.embed);
    const dim = vecs[0]?.length ?? 0;
    const chunks = items.map((c, i) => ({ id: `c${i + 1}`, doc: c.doc, ...(c.title ? { title: c.title } : {}), text: c.text, ...quantize(vecs[i]) }));
    const indexId = 'ix_' + crypto.randomBytes(12).toString('base64url');
    const checksum = crypto.createHash('sha256').update(chunks.map((c) => c.text).join('\n')).digest('hex');
    const pkg = { format: 'thomas-kb/1', index_id: indexId, ix: CURRENT_IX, dim, created: new Date(now).toISOString(), count: chunks.length, checksum, chunks };
    const bytes = Buffer.byteLength(JSON.stringify(pkg));
    const r = rec(key.id);
    r.history.push({ t: now, indexId, docs: docs.length, chunks: chunks.length, bytes, ms: Date.now() - t0, ix: CURRENT_IX });
    if (r.history.length > 200) r.history.splice(0, r.history.length - 200);
    save(); // chỉ ghi khi thành công: lần lỗi không tốn lượt
    return { ...pkg, quota: quotaOf(key.id, now) };
  } finally { running.delete(key.id); }
}

// ---------- đổi câu hỏi thành vector ----------
export function findIndex(keyId, indexId, now = Date.now()) {
  const h = (db[keyId]?.history || []).find((x) => x.indexId === indexId);
  if (!h || now - h.t > (kbConfig.windowDays + 30) * DAY) throw new KbError(404, 'index_not_found', 'Mã gói không thuộc key này hoặc đã quá cũ. Hãy dump lại.');
  return h;
}

export async function queryVector(key, body, opts = {}) {
  const text = typeof body?.text === 'string' ? body.text.trim() : '';
  if (!text) throw new KbError(400, 'invalid_text', '`text` không được rỗng.');
  if (text.length > kbConfig.maxQueryChars) throw new KbError(413, 'text_too_long', `Câu hỏi tối đa ${kbConfig.maxQueryChars} ký tự.`);
  const h = findIndex(key.id, String(body.index_id ?? ''), opts.now);
  const [vec] = await embedTexts([text], h.ix, opts.embed);
  return { index_id: h.indexId, ix: h.ix, dim: vec.length, ...quantize(vec) };
}
