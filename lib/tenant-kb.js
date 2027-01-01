import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';
import { chunkDocument } from './knowledge.js';

// Kho kiến thức LƯU TRÊN PLATFORM, theo API key: cho khách không có CRM hay hệ thống riêng. Admin nạp ở /platform,
// khi khách đó chat thì các đoạn liên quan được chèn vào hướng dẫn gửi model. Khác với /v1/knowledge/dump (platform không giữ nội dung).
// Chọn đoạn bằng trùng từ (không vector hóa): kho của tiệm nhỏ chỉ vài nghìn chữ, không đáng tốn thêm thời gian CPU mỗi câu.

export const LIMITS = { docs: 20, title: 120, totalChars: 60_000, budget: 1800 };
export class TenantKbError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; this.code = 'invalid_knowledge'; }
}

const dir = () => path.join(DATA_DIR, 'tenant-kb');
const fileOf = (keyId) => { if (!/^[a-f0-9]{6,12}$/.test(keyId)) throw new TenantKbError('Mã key không hợp lệ'); return path.join(dir(), keyId + '.json'); };
const cache = new Map();

function load(keyId) {
  if (!cache.has(keyId)) {
    let v = { docs: [] };
    try { v = JSON.parse(fs.readFileSync(fileOf(keyId), 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    cache.set(keyId, v);
  }
  return cache.get(keyId);
}
function save(keyId, v) {
  fs.mkdirSync(dir(), { recursive: true });
  const f = fileOf(keyId);
  fs.writeFileSync(f + '.tmp', JSON.stringify(v), { mode: 0o600 });
  fs.renameSync(f + '.tmp', f);
  cache.set(keyId, v);
}

const sizeOf = (docs) => docs.reduce((a, d) => a + d.text.length, 0);
export const list = (keyId) => { const docs = load(keyId).docs; return { docs, chars: sizeOf(docs), limits: LIMITS }; };

/** Thêm một tài liệu; trùng tiêu đề thì thay bản cũ (nạp lại bảng giá mới không bị nhân đôi). */
export function add(keyId, { title, text } = {}) {
  const t = String(title ?? '').trim().slice(0, LIMITS.title), body = String(text ?? '').replace(/\r\n?/g, '\n').trim();
  if (!t) throw new TenantKbError('Đặt tên cho tài liệu, vd "Bảng giá"');
  if (!body) throw new TenantKbError('Nội dung đang trống');
  const docs = load(keyId).docs.filter((d) => d.title !== t);
  if (docs.length >= LIMITS.docs) throw new TenantKbError(`Tối đa ${LIMITS.docs} tài liệu mỗi khách`, 413);
  if (sizeOf(docs) + body.length > LIMITS.totalChars) throw new TenantKbError(`Tổng kiến thức tối đa ${LIMITS.totalChars.toLocaleString('vi-VN')} ký tự mỗi khách`, 413);
  docs.push({ id: crypto.randomBytes(4).toString('hex'), title: t, text: body, at: new Date().toISOString() });
  save(keyId, { docs });
  return list(keyId);
}
export function remove(keyId, docId) {
  const docs = load(keyId).docs;
  const next = docs.filter((d) => d.id !== docId);
  if (next.length === docs.length) throw new TenantKbError('Không có tài liệu này', 404);
  save(keyId, { docs: next });
  return list(keyId);
}
export function deleteKey(keyId) { cache.delete(keyId); fs.rmSync(fileOf(keyId), { force: true }); }

const words = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().match(/[a-z0-9]+/g) ?? [];

/** Các đoạn sẽ gửi cho model khi khách hỏi câu này. Kho nhỏ thì gửi hết; lớn thì lấy đoạn trùng nhiều từ nhất. */
export function pick(keyId, question, budget = LIMITS.budget) {
  const chunks = load(keyId).docs.flatMap((d) => chunkDocument(d.text).map((text) => ({ title: d.title, text })));
  if (sizeOf(chunks) <= budget) return chunks;
  const q = new Set(words(question));
  // từ xuất hiện ở ít đoạn thì đáng giá hơn ("gel", "wifi" hơn "chị", "ạ")
  const sets = chunks.map((c) => new Set(words(c.title + ' ' + c.text)));
  const weight = new Map([...q].map((w) => [w, Math.log(1 + chunks.length / (1 + sets.filter((s) => s.has(w)).length))]));
  const ranked = chunks.map((c, i) => ({ c, i, score: [...q].reduce((a, w) => a + (sets[i].has(w) ? weight.get(w) : 0), 0) })).sort((a, b) => b.score - a.score || a.i - b.i);
  const out = [];
  let used = 0;
  for (const x of ranked) if (used + x.c.text.length <= budget) { out.push(x); used += x.c.text.length; }
  return out.sort((a, b) => a.i - b.i).map((x) => x.c);
}

/** Khối chữ chèn vào system, hoặc '' nếu key chưa có kiến thức. */
export function block(keyId, question) {
  if (!/^[a-f0-9]{6,12}$/.test(keyId)) return '';
  const chunks = pick(keyId, question);
  return chunks.length ? '=== KIẾN THỨC CỦA DOANH NGHIỆP (chỉ trả lời theo đây; không có thì nói chưa rõ) ===\n' + chunks.map((c) => `[${c.title}]\n${c.text}`).join('\n\n') : '';
}
