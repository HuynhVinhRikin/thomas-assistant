import { rowsSince } from './metrics.js';
import { costOf, USD_VND } from './pricing.js';

// Phân tích sâu theo model: tốc độ (p50/p90/p95/p99), chữ đầu tiên, tốc độ sinh chữ, token, chi phí, lỗi, bị cắt cụt.
// Chỉ dựa trên số đo trong data/metrics.json; không có nội dung câu hỏi/trả lời.
export const RANGES = { '15m': 15 * 60_000, '1h': 3600_000, '6h': 6 * 3600_000, '24h': 86400_000, '7d': 7 * 86400_000, '30d': 30 * 86400_000 };
export const HIST_EDGES = [500, 1000, 2000, 4000, 8000, 16000]; // ms; cột cuối = lớn hơn mốc cuối
const LEN_EDGES = [50, 150, 300]; // token trả lời

const sorted = (a) => [...a].sort((x, y) => x - y);
const pct = (s, p) => (s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] : null);
const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const round = (n, d = 0) => (n == null ? null : Math.round(n * 10 ** d) / 10 ** d);
const dist = (a) => { const s = sorted(a); return { n: s.length, avg: round(avg(s)), p50: pct(s, 50), p90: pct(s, 90), p95: pct(s, 95), p99: pct(s, 99), max: s.length ? s[s.length - 1] : null }; };
const bucketOf = (v, edges) => { let i = 0; while (i < edges.length && v >= edges[i]) i++; return i; };

/** Token/giây lúc sinh chữ: ưu tiên số Ollama báo (eval_duration); không có thì lấy (tổng - chữ đầu tiên). */
function decodeTps(r) {
  if (!r.ct) return null;
  if (r.dm > 0) return r.ct / (r.dm / 1000);
  if (r.f != null && r.ms - r.f > 200 && r.ct >= 5) return r.ct / ((r.ms - r.f) / 1000);
  return null;
}
const modelLabel = (m) => (m ? (m.startsWith('anthropic:') ? 'Anthropic · ' + m.slice(10) : 'Local · ' + m.replace(/^ollama:/, '')) : '(không rõ)');

function modelStats(model, rows) {
  const ok = rows.filter((r) => r.st < 400);
  const lat = ok.map((r) => r.ms);
  const ttfb = ok.filter((r) => r.f != null).map((r) => r.f);
  const tps = ok.map(decodeTps).filter((v) => v != null);
  const pt = rows.reduce((a, r) => a + (r.pt || 0), 0), ct = rows.reduce((a, r) => a + (r.ct || 0), 0);
  const cost = costOf(model, pt, ct);
  const withTok = ok.filter((r) => r.ct != null);
  const hist = Array(HIST_EDGES.length + 1).fill(0);
  for (const v of lat) hist[bucketOf(v, HIST_EDGES)]++;
  const byLen = [];
  for (let i = 0; i <= LEN_EDGES.length; i++) {
    const g = withTok.filter((r) => bucketOf(r.ct, LEN_EDGES) === i);
    if (g.length) byLen.push({ bucket: i, n: g.length, avgMs: round(avg(g.map((r) => r.ms))), avgTps: round(avg(g.map(decodeTps).filter((v) => v != null)), 1) });
  }
  const failed = rows.length - ok.length;
  const trunc = ok.filter((r) => r.tr).length;
  return {
    model, label: modelLabel(model), backend: model && model.startsWith('anthropic:') ? 'anthropic' : 'ollama',
    requests: rows.length, errors: failed, errorRate: rows.length ? failed / rows.length : 0,
    truncated: trunc, truncatedRate: ok.length ? trunc / ok.length : 0,
    latency: dist(lat), ttfb: dist(ttfb), decodeTps: { n: tps.length, p50: round(pct(sorted(tps), 50), 1), p10: round(pct(sorted(tps), 10), 1), avg: round(avg(tps), 1) },
    tokens: { prompt: pt, completion: ct, avgPrompt: withTok.length ? Math.round(avg(withTok.map((r) => r.pt || 0))) : null, avgCompletion: withTok.length ? Math.round(avg(withTok.map((r) => r.ct))) : null },
    cost: { usd: round(cost.usd, 4), vnd: Math.round(cost.vnd), perRequestVnd: rows.length ? round(cost.vnd / rows.length, 1) : null, per1000Vnd: rows.length ? Math.round((cost.vnd / rows.length) * 1000) : null, known: cost.known },
    hist, byLen,
  };
}

function insights(models, pipeline) {
  const out = [];
  const big = models.filter((m) => m.latency.n >= 20);
  for (const m of models) if (m.requests < 20) out.push({ level: 'info', text: `${m.label}: mới ${m.requests} mẫu, số đo chưa đủ tin cậy (nên từ 20 trở lên).` });
  if (big.length >= 2) {
    const [a, b] = [...big].sort((x, y) => x.latency.p50 - y.latency.p50);
    out.push({ level: 'info', text: `${a.label} nhanh hơn ${b.label} khoảng ${(b.latency.p50 / Math.max(1, a.latency.p50)).toFixed(1)} lần (trung vị ${a.latency.p50} ms so với ${b.latency.p50} ms).` });
  }
  for (const m of models) {
    if (m.latency.n >= 20 && m.latency.p95 > 3 * m.latency.p50 && m.latency.p95 > 5000) out.push({ level: 'warn', text: `${m.label}: p95 (${m.latency.p95} ms) gấp hơn 3 lần trung vị (${m.latency.p50} ms): thỉnh thoảng rất chậm, thường do hàng đợi hoặc model bị nhả khỏi bộ nhớ.` });
    if (m.truncatedRate >= 0.05) out.push({ level: 'warn', text: `${m.label}: ${(m.truncatedRate * 100).toFixed(0)}% câu bị cắt cụt vì hết max_tokens. Nâng max_tokens (hoặc preset nhanh của Here Stay).` });
    if (m.backend === 'ollama' && m.decodeTps.p50 != null && m.decodeTps.p50 < 10) out.push({ level: 'warn', text: `${m.label}: chỉ sinh ${m.decodeTps.p50} token/giây, thường là đang chạy CPU. Chạy bên "Đo tốc độ model" để xem CPU hay GPU.` });
    if (m.errorRate >= 0.03) out.push({ level: 'bad', text: `${m.label}: tỉ lệ lỗi ${(m.errorRate * 100).toFixed(1)}%.` });
    if (m.ttfb.n >= 20 && m.latency.p50 && m.ttfb.p50 / m.latency.p50 > 0.7) out.push({ level: 'info', text: `${m.label}: phần lớn thời gian là chờ chữ đầu tiên (${m.ttfb.p50} ms), không phải sinh chữ. Prompt/dữ liệu gửi kèm có thể quá dài.` });
  }
  if (pipeline.llm && pipeline.savedRequests > 0) out.push({ level: 'good', text: `${pipeline.savedRequests} request (${(pipeline.savedRate * 100).toFixed(0)}%) được trả lời bởi rules/faq/cache/coalesce, không tốn gọi model.` });
  if (!out.length) out.push({ level: 'info', text: 'Chưa có gì bất thường trong khoảng này.' });
  return out;
}

/** filters: { key, model, mode } */
export function analyze(rangeMs, filters = {}) {
  const all = rowsSince(rangeMs);
  const options = { models: [...new Set(all.map((r) => r.md).filter(Boolean))], modes: [...new Set(all.map((r) => r.m).filter(Boolean))], keys: [...new Map(all.map((r) => [r.k, r.n])).entries()].filter(([k]) => k !== 'admin').map(([id, name]) => ({ id, name })) };
  const rows = all.filter((r) => (!filters.key || r.k === filters.key) && (!filters.mode || r.m === filters.mode) && (!filters.model || r.md === filters.model || !r.md));
  // Dòng chạm tới model: tầng llm và lỗi 5xx có ghi model
  const modelRows = rows.filter((r) => (r.s === 'llm' || r.s === 'step' || (r.s === 'error' && r.md)) && (!filters.model || r.md === filters.model));
  const byModel = new Map();
  for (const r of modelRows) (byModel.get(r.md || '') || byModel.set(r.md || '', []).get(r.md || '')).push(r);
  const models = [...byModel].map(([m, rs]) => modelStats(m, rs)).sort((a, b) => b.requests - a.requests);

  const reqRows = rows.filter((r) => r.s !== 'step'); // bước bên trong pipeline không tính là request riêng
  const llmRows = reqRows.filter((r) => r.s === 'llm' || r.s === 'pipeline').length, total = reqRows.length;
  const stageCount = {}; for (const r of reqRows) stageCount[r.s] = (stageCount[r.s] || 0) + 1;
  const saved = (stageCount.rules || 0) + (stageCount.faq || 0) + (stageCount.cache || 0) + (stageCount.coalesce || 0);
  const pipeline = { total, llm: llmRows, stages: stageCount, savedRequests: saved, savedRate: total ? saved / total : 0 };

  // xu hướng: mỗi model một đường (40 cột)
  const N = 40, now = Date.now(), start = now - rangeMs, size = rangeMs / N;
  const trend = models.map((m) => {
    const cols = Array.from({ length: N }, () => []);
    for (const r of byModel.get(m.model) || []) if (r.st < 400) cols[Math.min(N - 1, Math.max(0, Math.floor((r.t - start) / size)))].push(r.ms);
    return { model: m.model, label: m.label, points: cols.map((c, i) => ({ t: Math.round(start + i * size), n: c.length, p50: c.length ? pct(sorted(c), 50) : null, p95: c.length ? pct(sorted(c), 95) : null })) };
  });
  // scatter: độ dài câu trả lời (token) so với thời gian
  const scatter = models.map((m) => {
    const pts = (byModel.get(m.model) || []).filter((r) => r.st < 400 && r.ct != null);
    const step = Math.max(1, Math.ceil(pts.length / 250));
    return { model: m.model, label: m.label, points: pts.filter((_, i) => i % step === 0).map((r) => [r.ct, r.ms]) };
  });
  // model × chế độ
  const matrix = [];
  for (const m of models) for (const mode of new Set((byModel.get(m.model) || []).map((r) => r.m || '—'))) {
    const rs = (byModel.get(m.model) || []).filter((r) => (r.m || '—') === mode && r.st < 400);
    if (rs.length) matrix.push({ model: m.model, label: m.label, mode, n: rs.length, p50: pct(sorted(rs.map((r) => r.ms)), 50), p95: pct(sorted(rs.map((r) => r.ms)), 95), avgCompletion: Math.round(avg(rs.map((r) => r.ct || 0))) });
  }
  // lỗi theo model và mã
  const errors = [];
  for (const [m, rs] of byModel) { const g = {}; for (const r of rs) if (r.st >= 400) g[r.st] = (g[r.st] || 0) + 1; for (const [st, n] of Object.entries(g)) errors.push({ model: m, label: modelLabel(m), status: +st, n }); }
  // chi phí theo key × model
  const costByKey = new Map();
  for (const r of modelRows) { if (r.s !== 'llm') continue; const c = costOf(r.md, r.pt || 0, r.ct || 0), e = costByKey.get(r.k) || { keyId: r.k, keyName: r.n, requests: 0, usd: 0, vnd: 0, pt: 0, ct: 0 }; e.requests++; e.usd += c.usd; e.vnd += c.vnd; e.pt += r.pt || 0; e.ct += r.ct || 0; costByKey.set(r.k, e); }
  const keysCost = [...costByKey.values()].map((e) => ({ ...e, usd: round(e.usd, 4), vnd: Math.round(e.vnd) })).sort((a, b) => b.vnd - a.vnd || b.requests - a.requests);
  const totalCost = models.reduce((a, m) => a + m.cost.vnd, 0);

  return { rangeMs, filters, options, usdVnd: USD_VND, histEdges: HIST_EDGES, lenEdges: LEN_EDGES, models, pipeline, trend, scatter, matrix, errors, keysCost, totalCostVnd: totalCost, insights: insights(models, pipeline) };
}

const csvCell = (v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
/** Bản ghi thô dạng CSV để phân tích thêm bằng Excel/Sheets. */
export function toCsv(rangeMs) {
  const head = ['time', 'key', 'stage', 'model', 'mode', 'status', 'total_ms', 'first_token_ms', 'prompt_tokens', 'completion_tokens', 'decode_ms', 'prefill_ms', 'load_ms', 'truncated', 'decode_tps'];
  const lines = [head.join(',')];
  for (const r of rowsSince(rangeMs)) lines.push([new Date(r.t).toISOString(), r.n, r.s, r.md, r.m, r.st, r.ms, r.f, r.pt, r.ct, r.dm, r.pm, r.lm, r.tr ? 1 : 0, decodeTps(r)?.toFixed(1)].map(csvCell).join(','));
  return lines.join('\n') + '\n';
}
