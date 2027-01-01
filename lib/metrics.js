import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';

// Nhật ký request để theo dõi tốc độ theo từng API key. Giữ MAX bản ghi gần nhất (vòng tròn), lưu ra đĩa để không mất khi restart.
// Không lưu nội dung câu hỏi/trả lời, chỉ lưu số đo.
const file = path.join(DATA_DIR, 'metrics.json');
const MAX = 50000;
let log = [];
try { log = JSON.parse(fs.readFileSync(file, 'utf8')); if (!Array.isArray(log)) log = []; } catch {}
let dirty = false;

/** r: { keyId, keyName, stage, ms, status, tokens, ttfb, mode, backend, model, promptTokens, completionTokens, timing, truncated } — stage: rules|faq|cache|coalesce|llm|error */
export function record(r) {
  log.push({ t: Date.now(), k: r.keyId, n: r.keyName || r.keyId, s: r.stage, ms: Math.round(r.ms), st: r.status || 200, tk: r.tokens || 0, f: r.ttfb == null ? undefined : Math.round(r.ttfb), m: r.mode, b: r.backend, md: r.model, pt: r.promptTokens || undefined, ct: r.completionTokens || undefined, dm: r.timing?.decodeMs ? Math.round(r.timing.decodeMs) : undefined, pm: r.timing?.prefillMs ? Math.round(r.timing.prefillMs) : undefined, lm: r.timing?.loadMs ? Math.round(r.timing.loadMs) : undefined, tr: r.truncated ? 1 : undefined, d: r.domain || undefined, c: r.conv || undefined, u: r.turn || undefined, sp: r.step || undefined, qm: r.timing?.queueMs == null ? undefined : Math.round(r.timing.queueMs), bs: r.timing?.busyAtStart ?? undefined, bp: r.timing?.busyPeak ?? undefined, mg: r.moneyFlag?.length || undefined, mb: r.moneyBlocked ? 1 : undefined });
  if (log.length > MAX) log.splice(0, log.length - MAX);
  dirty = true;
}

/** Tên tầng kèm model đã trả lời: llm · local / llm · anthropic (chỉ tầng llm và coalesce mới có model). */
const label = (r) => r.s + (r.b ? ' · ' + (r.b === 'anthropic' ? 'anthropic' : 'local') : '');
const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : 0);
function summarize(rows) {
  const ms = rows.map((r) => r.ms).sort((a, b) => a - b);
  const llm = rows.filter((r) => r.s === 'llm').map((r) => r.ms).sort((a, b) => a - b);
  const errors = rows.filter((r) => r.st >= 400).length;
  return {
    requests: rows.length,
    errors,
    errorRate: rows.length ? errors / rows.length : 0,
    avg: ms.length ? Math.round(ms.reduce((a, b) => a + b, 0) / ms.length) : 0,
    p50: pct(ms, 50), p95: pct(ms, 95), p99: pct(ms, 99), max: ms.length ? ms[ms.length - 1] : 0,
    llmRequests: llm.length, llmAvg: llm.length ? Math.round(llm.reduce((a, b) => a + b, 0) / llm.length) : 0, llmP95: pct(llm, 95),
    tokens: rows.reduce((a, r) => a + r.tk, 0),
  };
}

/** @param rangeMs cửa sổ thời gian; keyId tuỳ chọn để lọc một key */
/** Dòng "step" là một bước bên trong model pipeline: không tính là một request riêng. */
export const isStep = (r) => r.s === 'step';

/** Theo model Thomas (model domain và model pipeline): request, thời gian, lỗi, và từng bước của pipeline. */
export function byModel(rows) {
  const out = new Map();
  for (const r of rows) {
    if (!r.d) continue;
    const m = out.get(r.d) || { model: r.d, req: [], steps: new Map() };
    if (isStep(r)) { const s = m.steps.get(r.sp) || []; s.push(r); m.steps.set(r.sp, s); } else m.req.push(r);
    out.set(r.d, m);
  }
  return [...out.values()].map((m) => ({
    model: m.model, ...summarize(m.req),
    steps: [...m.steps].map(([id, rs]) => {
      const ok = rs.filter((r) => r.st < 400), tps = ok.filter((r) => r.ct && r.dm).map((r) => r.ct / (r.dm / 1000));
      const ms = ok.map((r) => r.ms).sort((a, b) => a - b);
      return { step: id, runs: rs.length, errors: rs.length - ok.length, avg: ms.length ? Math.round(ms.reduce((a, b) => a + b, 0) / ms.length) : 0, p95: pct(ms, 95), models: [...new Set(rs.map((r) => r.md).filter(Boolean))], tps: tps.length ? +(tps.reduce((a, b) => a + b, 0) / tps.length).toFixed(1) : null };
    }),
  })).sort((a, b) => b.requests - a.requests);
}

export function snapshot(rangeMs, keyId) {
  const now = Date.now();
  const all = log.filter((r) => now - r.t <= rangeMs && (!keyId || r.k === keyId));
  const rows = all.filter((r) => !isStep(r))
    .map((r) => ({ t: r.t, keyId: r.k, keyName: r.n, s: r.s, ms: r.ms, st: r.st, tk: r.tk, ttfb: r.f, mode: r.m, backend: r.b, sl: label(r) }));
  const byKey = new Map(), byStage = new Map(), byMode = new Map(), byBackend = new Map();
  for (const r of rows) {
    (byKey.get(r.keyId) || byKey.set(r.keyId, []).get(r.keyId)).push(r);
    (byStage.get(r.sl) || byStage.set(r.sl, []).get(r.sl)).push(r);
    if (r.backend) (byBackend.get(r.backend) || byBackend.set(r.backend, []).get(r.backend)).push(r);
    if (r.mode) (byMode.get(r.mode) || byMode.set(r.mode, []).get(r.mode)).push(r);
  }
  const names = new Map(rows.map((r) => [r.keyId, r.keyName]));
  // biểu đồ: 60 cột, mỗi cột = rangeMs/60
  const buckets = 60, size = rangeMs / buckets, start = now - rangeMs;
  const series = Array.from({ length: buckets }, (_, i) => ({ t: Math.round(start + i * size), n: 0, ms: [], llm: [], err: 0 }));
  for (const r of rows) {
    const b = series[Math.min(buckets - 1, Math.max(0, Math.floor((r.t - start) / size)))];
    b.n++; b.ms.push(r.ms); if (r.s === 'llm') b.llm.push(r.ms); if (r.st >= 400) b.err++;
  }
  const avg = (a) => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : 0);
  const p95 = (a) => pct([...a].sort((x, y) => x - y), 95);
  return {
    rangeMs,
    total: summarize(rows),
    models: byModel(all),
    keys: [...byKey].map(([id, rs]) => ({ keyId: id, keyName: names.get(id), ...summarize(rs), stages: stageCounts(rs) })).sort((a, b) => b.requests - a.requests),
    stages: [...byStage].map(([s, rs]) => ({ stage: s, ...summarize(rs) })).sort((a, b) => b.requests - a.requests),
    backends: [...byBackend].map(([backend, rs]) => ({ backend, ...summarize(rs) })),
    modes: [...byMode].map(([mode, rs]) => ({ mode, ...summarize(rs) })),
    series: series.map((b) => ({ t: b.t, requests: b.n, avg: avg(b.ms), p95: p95(b.ms), llmAvg: avg(b.llm), errors: b.err })),
    slowest: [...rows].sort((a, b) => b.ms - a.ms).slice(0, 10),
    recent: rows.slice(-50).reverse(),
  };
}
const stageCounts = (rs) => rs.reduce((o, r) => { const k = r.sl || r.s; o[k] = (o[k] || 0) + 1; return o; }, {});

/** Bản ghi thô trong khoảng thời gian (cho trang phân tích). */
/** Bản ghi đầy đủ của một key (để trang tenant nối request với lượt chat). */
export const rowsOfKey = (keyId, sinceMs) => { const now = Date.now(); return log.filter((r) => r.k === keyId && now - r.t <= sinceMs); };
export const summarizeRows = (rows) => summarize(rows);
export const rowsSince = (rangeMs) => { const now = Date.now(); return log.filter((r) => now - r.t <= rangeMs); };

export const reset = () => { log = []; dirty = true; };

setInterval(flush, 10_000).unref();
process.on('exit', flush);
function flush() {
  if (!dirty) return;
  dirty = false;
  try { fs.writeFileSync(file + '.tmp', JSON.stringify(log), { mode: 0o600 }); fs.renameSync(file + '.tmp', file); } catch {}
}
