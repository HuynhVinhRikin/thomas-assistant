import { createHash } from 'node:crypto';
import { traceHeaders } from './trace.js';
import type { Config } from './config.js';
import type { Db } from './db.js';
import type { Homestay } from './knowledge.js';
import { vnd } from './knowledge.js';
import { HttpError, normalize } from './util.js';

/**
 * Knowledge base qua platform: gửi tài liệu lên /v1/knowledge/dump (tốn 1 lượt hạn mức), nhận về MỘT GÓI vector và lưu ở DB này.
 * Khi khách hỏi: đổi câu hỏi thành vector qua /v1/knowledge/query-vector, so khớp tại đây, chỉ đưa vài đoạn liên quan cho AI.
 * Lỗi/chậm/chưa có gói thì trả null để chat dùng ngữ cảnh đầy đủ như trước. Dùng chung LLM_BASE_URL + LLM_API_KEY của platform.
 */
const KEY = 'kb';
const META = 'kb_meta'; // dấu vân tay của tài liệu ở lần cập nhật cuối: để biết dữ liệu homestay đã đổi chưa
const QUERY_TIMEOUT_MS = 1500;
const MIN_SCORE = 0.2;

interface RawChunk { id: string; doc: string; title?: string; text: string; v: string; s: number }
interface Pkg { index_id: string; ix: string; dim: number; created: string; count: number; chunks: RawChunk[] }
interface Loaded { pkg: Pkg; vecs: Float32Array[] }

const cache = new Map<string, Loaded>(); // theo index_id: giải mã một lần

export const platformBase = (cfg: Config) => (cfg.llmBaseUrl ? cfg.llmBaseUrl.replace(/\/+$/, '') : '');

function decode(v: string, s: number): Float32Array {
  const buf = Buffer.from(v, 'base64');
  const out = new Float32Array(buf.length);
  let n = 0;
  for (let i = 0; i < buf.length; i++) { out[i] = (buf.readInt8(i) * s) / 127; n += out[i] * out[i]; }
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < out.length; i++) out[i] /= n;
  return out;
}

function load(db: Db): Loaded | null {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(KEY) as { value: string } | undefined;
  if (!row) return null;
  let pkg: Pkg;
  try { pkg = JSON.parse(row.value); } catch { return null; }
  const hit = cache.get(pkg.index_id);
  if (hit) return hit;
  const l = { pkg, vecs: pkg.chunks.map((c) => decode(c.v, c.s)) };
  cache.clear(); cache.set(pkg.index_id, l);
  return l;
}

export function kbStatus(db: Db) {
  const l = load(db);
  return l ? { ready: true, indexId: l.pkg.index_id, createdAt: l.pkg.created, chunks: l.pkg.count, dim: l.pkg.dim } : { ready: false };
}

/** Tài liệu gửi đi: mỗi đoạn là một ý riêng, cách nhau dòng trống để platform cắt đúng chỗ. */
export function homestayDocs(h: Homestay): { id: string; title: string; text: string }[] {
  const v = (x: string | null | undefined) => (x && x.trim() ? x.trim() : '');
  const overview = [
    `${h.name}${h.address ? `, địa chỉ ${h.address}` : ''}.`, v(h.description),
    h.checkInTime || h.checkOutTime ? `Giờ nhận phòng ${h.checkInTime ?? 'chưa rõ'}, giờ trả phòng ${h.checkOutTime ?? 'chưa rõ'}.` : '',
    h.contact.phone || h.contact.zaloUrl ? `Liên hệ chủ homestay: ${[h.contact.phone && `hotline ${h.contact.phone}`, h.contact.zaloUrl && `Zalo ${h.contact.zaloUrl}`].filter(Boolean).join(', ')}.` : '',
  ].filter(Boolean).join('\n\n');
  const docs = [{ id: 'tong-quan', title: h.name, text: overview }];
  for (const r of h.rooms) {
    docs.push({ id: `phong-${r.id}`, title: r.name, text: [
      `${r.name}: ${r.maxGuests ? `tối đa ${r.maxGuests} khách` : 'sức chứa chưa có thông tin'}, ${r.priceFromVnd != null ? `giá tham khảo từ ${vnd(r.priceFromVnd)}/đêm` : 'giá chưa có thông tin xác nhận'}.`,
      r.amenities.length ? `Tiện nghi của ${r.name}: ${r.amenities.join(', ')}.` : '', v(r.description),
    ].filter(Boolean).join('\n\n') });
  }
  const p = h.policies;
  const pol = [p.cancellation && `Chính sách hủy phòng: ${p.cancellation}`, p.extraGuests && `Phụ thu khách thêm: ${p.extraGuests}`, p.children && `Trẻ em: ${p.children}`,
    p.pets && `Thú cưng: ${p.pets}`, p.deposit && `Đặt cọc: ${p.deposit}`].filter(Boolean).join('\n\n');
  if (pol) docs.push({ id: 'chinh-sach', title: 'Chính sách', text: pol });
  if (h.faq.length) docs.push({ id: 'faq', title: 'Câu hỏi thường gặp', text: h.faq.map((f) => `Hỏi: ${f.question}\nĐáp: ${f.answer}`).join('\n\n') });
  return docs.filter((d) => d.text.trim());
}

const docsHash = (docs: { id: string; title: string; text: string }[]) => createHash('sha256').update(JSON.stringify(docs)).digest('hex');

/** Các đoạn đang được nạp (kèm nội dung, bỏ vector) để chủ nhà xem trợ lý đang "biết" gì. */
export function kbChunks(db: Db): { id: string; doc: string; title: string; text: string }[] {
  const l = load(db);
  return l ? l.pkg.chunks.map((c) => ({ id: c.id, doc: c.doc, title: c.title ?? c.doc, text: c.text })) : [];
}

/** true = dữ liệu homestay đã đổi từ lần cập nhật cuối (cần cập nhật lại); false = còn khớp; null = chưa có gói hoặc gói cũ không có dấu vân tay. */
export function kbStale(db: Db, docs: { id: string; title: string; text: string }[]): boolean | null {
  if (!load(db)) return null;
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(META) as { value: string } | undefined;
  if (!row) return null;
  try { return JSON.parse(row.value).hash !== docsHash(docs); } catch { return null; }
}

const authHeaders = (cfg: Config) => ({ 'content-type': 'application/json', authorization: `Bearer ${cfg.llmApiKey}`, ...traceHeaders() });

/** Gửi tài liệu lên platform, lưu gói nhận về. Mỗi lần thành công tốn 1 lượt trong hạn mức năm của key. */
export async function dumpKnowledge(cfg: Config, db: Db, docs: { id: string; title: string; text: string }[], fetchImpl: typeof fetch = fetch) {
  const base = platformBase(cfg);
  if (!base || !cfg.llmApiKey) throw new HttpError(409, 'platform_not_configured', 'Chưa cấu hình LLM_BASE_URL và LLM_API_KEY của platform');
  let res: Response;
  try { res = await fetchImpl(`${base}/knowledge/dump`, { method: 'POST', headers: authHeaders(cfg), body: JSON.stringify({ documents: docs }), signal: AbortSignal.timeout(180_000) }); }
  catch { throw new HttpError(502, 'platform_unreachable', 'Không kết nối được platform'); }
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    // 429 dump_quota_exceeded: giữ nguyên câu "liên hệ admin" của platform
    throw new HttpError(res.status === 429 ? 429 : 502, j?.error?.code ?? 'dump_failed', j?.error?.message ?? `Platform trả HTTP ${res.status}`);
  }
  const { quota, ...pkg } = j;
  db.prepare('INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(KEY, JSON.stringify(pkg));
  db.prepare('INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(META, JSON.stringify({ hash: docsHash(docs) }));
  cache.clear();
  return { ...kbStatus(db), quota };
}

/** Còn bao nhiêu lượt dump trong năm (hỏi platform; lỗi thì null). */
export async function kbQuota(cfg: Config, fetchImpl: typeof fetch = fetch): Promise<{ limit: number; used: number; remaining: number; nextFreeAt: string | null } | null> {
  const base = platformBase(cfg);
  if (!base || !cfg.llmApiKey) return null;
  try {
    const r = await fetchImpl(`${base}/knowledge/quota`, { headers: { authorization: `Bearer ${cfg.llmApiKey}` }, signal: AbortSignal.timeout(3000) });
    return r.ok ? ((await r.json()) as any).quota ?? null : null;
  } catch { return null; }
}

const PHONE = /(?:\+?84|0)(?:[\s.\-]?\d){9,10}/g;
const EMAIL = /[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}/gi;
/** Bỏ số điện thoại, email trước khi gửi câu hỏi lên platform (không giúp tìm kiếm, lại là dữ liệu cá nhân của khách chat). */
export const scrub = (q: string) => q.replace(PHONE, ' ').replace(EMAIL, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);

/** Các đoạn liên quan nhất tới câu hỏi, hoặc null nếu chưa có gói / platform chậm hoặc lỗi (chat dùng ngữ cảnh đầy đủ). */
export async function retrieve(cfg: Config, db: Db, query: string, k = 4, fetchImpl: typeof fetch = fetch): Promise<{ text: string; score: number; doc: string }[] | null> {
  const l = load(db); const base = platformBase(cfg);
  const q = scrub(query);
  if (!l || !base || !cfg.llmApiKey || !q) return null;
  try {
    const res = await fetchImpl(`${base}/knowledge/query-vector`, { method: 'POST', headers: authHeaders(cfg), body: JSON.stringify({ index_id: l.pkg.index_id, text: q }), signal: AbortSignal.timeout(QUERY_TIMEOUT_MS) });
    if (!res.ok) return null;
    const j: any = await res.json();
    const qv = decode(j.v, j.s);
    if (qv.length !== l.pkg.dim) return null;
    const scored = l.vecs.map((v, i) => { let s = 0; for (let d = 0; d < v.length; d++) s += v[d] * qv[d]; return { s, i }; })
      .sort((a, b) => b.s - a.s).slice(0, k).filter((x) => x.s >= MIN_SCORE);
    return scored.map((x) => ({ text: l.pkg.chunks[x.i].text, score: +x.s.toFixed(3), doc: l.pkg.chunks[x.i].doc }));
  } catch { return null; }
}

const STOP = new Set(['la', 'co', 'khong', 'the', 'nao', 'bao', 'nhieu', 'cho', 'toi', 'em', 'anh', 'chi', 'minh', 'va', 'cua', 'o', 'tai', 'duoc', 'khong', 'a', 'ah', 'nhe', 'nha', 'ko', 'gi', 'vay', 'thi', 'da', 'xin', 'hoi', 'muon', 'can', 'biet', 'cac', 'nhung', 'mot']);
const words = (s: string) => normalize(s).split(/[^a-z0-9]+/).filter((w) => w.length >= 2 && !STOP.has(w));

/**
 * Tìm đoạn liên quan ngay tại máy, không cần platform hay vector: dùng khi chưa có gói knowledge base (hoặc platform chậm).
 * Chấm điểm theo số từ trùng, từ càng hiếm càng nặng. Trả [] nếu không có đoạn nào trùng từ khóa.
 */
export function localRetrieve(h: Homestay, query: string, k = 4): { text: string; score: number; doc: string }[] {
  const q = [...new Set(words(query))];
  if (!q.length) return [];
  const chunks = homestayDocs(h).flatMap((d) => d.text.split(/\n{2,}/).map((t) => t.trim()).filter(Boolean).map((t) => ({ doc: d.id, text: t, set: new Set(words(d.title + ' ' + t)) })));
  const df = (w: string) => chunks.filter((c) => c.set.has(w)).length;
  const weight = new Map(q.map((w) => [w, Math.log(1 + chunks.length / Math.max(1, df(w)))]));
  return chunks.map((c) => ({ doc: c.doc, text: c.text, score: q.reduce((a, w) => a + (c.set.has(w) ? weight.get(w)! : 0), 0) }))
    .filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, k).map((x) => ({ ...x, score: +x.score.toFixed(2) }));
}

type Hit = { text: string; score: number; doc: string };
const flat = (t: string) => normalize(t).replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Trộn nhiều danh sách kết quả (vector + từ khóa) bằng reciprocal rank fusion: đoạn nào được CẢ HAI cách cùng chọn thì lên đầu.
 * Vector giỏi hiểu ý ("hủy sớm có mất tiền không" ~ chính sách hoàn cọc), từ khóa giỏi khớp đúng tên, con số, từ lạ ("Bãi Dứa", "bồn tắm").
 * Hai danh sách có thể cắt đoạn khác nhau: đoạn nằm gọn trong đoạn kia thì gộp lại, giữ bản dài hơn.
 */
export function fuseHits(lists: Hit[][], k = 4): Hit[] {
  const merged: { hit: Hit; rrf: number; key: string }[] = [];
  for (const list of lists) list.forEach((h, rank) => {
    const key = flat(h.text), w = 1 / (60 + rank);
    const same = merged.find((m) => m.key.includes(key) || key.includes(m.key));
    if (same) { same.rrf += w; if (key.length > same.key.length) { same.key = key; same.hit = h; } } else merged.push({ hit: h, rrf: w, key });
  });
  return merged.sort((a, b) => b.rrf - a.rrf).slice(0, k).map((m) => ({ ...m.hit, score: +(m.rrf * 60).toFixed(3) }));
}

/** Tìm kết hợp: vector (nếu có gói và platform trả lời kịp) + từ khóa tại máy. Luôn trả về được dù vector hỏng. */
export async function hybridRetrieve(cfg: Config, db: Db, h: Homestay, query: string, k = 4, fetchImpl: typeof fetch = fetch): Promise<Hit[]> {
  const [vec, kw] = [await retrieve(cfg, db, query, k + 2, fetchImpl), localRetrieve(h, query, k + 2)];
  return fuseHits([vec ?? [], kw], k);
}
