// E2E kbase qua Platform, đóng vai hệ thống của khách:
//   1) POST /v1/knowledge/dump  (gửi kbase, nhận gói đoạn + vector)  — TỐN 1 LƯỢT DUMP CỦA KEY
//   2) POST /v1/knowledge/query-vector cho từng câu hỏi, so với vector các đoạn (cosine) như bên khách làm
//   3) Chấm: câu hỏi có ra đúng tài liệu ở hạng 1 / trong 3 hạng đầu không
//
// Chạy:
//   THOMAS_KEY=sk-... node kb-e2e/e2e.mjs --dump                 # dump mới rồi chấm, lưu gói vào kb-e2e/out/
//   THOMAS_KEY=sk-... node kb-e2e/e2e.mjs --package kb-e2e/out/package-....json   # chấm lại gói cũ, không tốn lượt dump
// Tùy chọn: --base https://thomas.v-servia.id.vn  --kb file  --questions file
// Nên dùng một key riêng để test (mỗi key chỉ có vài lượt dump một năm), đừng dùng key của khách thật.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const here = (p) => new URL(p, import.meta.url);
const BASE = (arg('--base', process.env.THOMAS_BASE || 'https://thomas.v-servia.id.vn')).replace(/\/$/, '');
const KEY = process.env.THOMAS_KEY;
if (!KEY) { console.error('Cần THOMAS_KEY (API key Platform, nên là key test riêng).'); process.exit(1); }
const H = { authorization: 'Bearer ' + KEY, 'content-type': 'application/json' };
const call = async (path, body) => {
  const t0 = Date.now();
  const r = await fetch(BASE + path, { method: body ? 'POST' : 'GET', headers: H, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${path} → ${r.status} ${j.error?.code ?? ''}: ${j.error?.message ?? ''}`);
  return { ...j, _ms: Date.now() - t0 };
};
const vec = ({ v, s }) => { const b = Buffer.from(v, 'base64'); const a = new Float32Array(b.length); for (let i = 0; i < b.length; i++) a[i] = (b.readInt8(i) / 127) * s; return a; };
const cos = (a, b) => { let d = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; } return d / (Math.sqrt(x * y) || 1); };

mkdirSync(here('./out/'), { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
let pkg;
if (process.argv.includes('--dump')) {
  const q = await call('/v1/knowledge/quota');
  console.log(`Lượt dump của key: còn ${q.quota.remaining}/${q.quota.limit}`);
  const kb = JSON.parse(readFileSync(arg('--kb', here('./here-vt-kbase.json')), 'utf8'));
  pkg = await call('/v1/knowledge/dump', kb);
  const f = here(`./out/package-${stamp}.json`);
  writeFileSync(f, JSON.stringify(pkg));
  console.log(`Dump xong ${pkg._ms} ms: ${kb.documents.length} tài liệu → ${pkg.count} đoạn, ix ${pkg.ix}, ${pkg.dim} chiều, index ${pkg.index_id}. Còn ${pkg.quota.remaining} lượt. Gói: ${f.pathname}`);
} else if (arg('--package')) {
  pkg = JSON.parse(readFileSync(arg('--package'), 'utf8'));
  console.log(`Dùng gói cũ ${pkg.index_id}: ${pkg.count} đoạn, ix ${pkg.ix}`);
} else { console.error('Chọn --dump (tốn 1 lượt) hoặc --package <file>.'); process.exit(1); }

// Kiểm gói: đủ trường, số chiều khớp
const bad = pkg.chunks.filter((c) => !c.text || !c.v || Buffer.from(c.v, 'base64').length !== pkg.dim);
if (bad.length) console.log(`⚠ ${bad.length} đoạn thiếu nội dung hoặc sai số chiều`);
const chunks = pkg.chunks.map((c) => ({ ...c, e: vec(c) }));

const { questions } = JSON.parse(readFileSync(arg('--questions', here('./here-vt-questions.json')), 'utf8'));
const rows = [];
for (const it of questions) {
  const qv = await call('/v1/knowledge/query-vector', { text: it.q, index_id: pkg.index_id });
  const e = vec(qv);
  // điểm của tài liệu = đoạn khớp nhất của nó
  const best = new Map();
  for (const c of chunks) { const s = cos(e, c.e); if (!best.has(c.doc) || s > best.get(c.doc).s) best.set(c.doc, { s, text: c.text }); }
  const ranked = [...best.entries()].sort((a, b) => b[1].s - a[1].s);
  const rank = ranked.findIndex(([d]) => it.expect.includes(d)) + 1;
  rows.push({ q: it.q, expect: it.expect, rank, ms: qv._ms, top: ranked.slice(0, 3).map(([d, x]) => ({ doc: d, score: +x.s.toFixed(3) })) });
  process.stdout.write(rank === 1 ? '✓' : rank && rank <= 3 ? '~' : '✗');
}
const n = rows.length, top1 = rows.filter((r) => r.rank === 1).length, top3 = rows.filter((r) => r.rank && r.rank <= 3).length;
const mrr = rows.reduce((a, r) => a + (r.rank ? 1 / r.rank : 0), 0) / n;
const msAvg = Math.round(rows.reduce((a, r) => a + r.ms, 0) / n);
console.log(`\n\nĐúng hạng 1: ${top1}/${n} (${Math.round((top1 / n) * 100)}%) · trong top 3: ${top3}/${n} (${Math.round((top3 / n) * 100)}%) · MRR ${mrr.toFixed(3)} · query-vector TB ${msAvg} ms`);
const miss = rows.filter((r) => r.rank !== 1);
if (miss.length) {
  console.log('\nCâu chưa ra đúng ở hạng 1:');
  for (const r of miss) console.log(`  ${r.rank ? '#' + r.rank : 'không thấy'}  "${r.q}"  cần ${r.expect.join('/')}  → ra ${r.top.map((t) => `${t.doc} ${t.score}`).join(', ')}`);
}
const rep = here(`./out/report-${stamp}.json`);
writeFileSync(rep, JSON.stringify({ base: BASE, index_id: pkg.index_id, ix: pkg.ix, chunks: pkg.count, top1, top3, n, mrr, msAvg, rows }, null, 1));
console.log(`\nBáo cáo: ${rep.pathname}`);
