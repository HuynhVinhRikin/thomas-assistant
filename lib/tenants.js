// Trang tenant: mỗi API key là một khách hàng (tenant). Ghép lượt chat (turns.js) với số đo request (metrics.js) theo mã hội thoại / lượt.
import * as metrics from './metrics.js';
import * as turns from './turns.js';
import { costOf } from './pricing.js';

const RANGES = { '1h': 3600_000, '24h': 86_400_000, '7d': 7 * 86_400_000, '30d': 30 * 86_400_000 };
const avg = (a) => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : null);

/** Một request ở dạng dễ đọc: tầng, thời gian, chữ đầu tiên, token vào/ra, đọc prompt, viết, nạp model, tốc độ viết. */
const req = (r) => ({
  t: r.t, stage: r.s, ms: r.ms, status: r.st, ttfb: r.f ?? null, model: r.md ?? null, domain: r.d ?? null, backend: r.b ?? null,
  promptTokens: r.pt ?? null, completionTokens: r.ct ?? null, tokens: r.tk || null,
  prefillMs: r.pm ?? null, decodeMs: r.dm ?? null, loadMs: r.lm ?? null, truncated: !!r.tr,
  tps: r.ct && r.dm ? +(r.ct / (r.dm / 1000)).toFixed(1) : null, // token/giây lúc viết
  queueMs: r.qm ?? null, busyPeak: r.bp ?? 0, step: r.sp ?? null, // chờ lượt; số việc khác chạy cùng trên Ollama lúc đông nhất
});

// Token của một khách: lấy ở dòng request (llm, coalesce, pipeline), không cộng dòng "step" để khỏi tính hai lần.
// Chi phí: dòng llm gọi thẳng model, và từng bước bên trong pipeline (bước mới biết model nền nào).
const MODEL_STAGES = new Set(['llm', 'coalesce', 'pipeline']);
function usageOf(all) {
  const rows = all.filter((r) => !metrics.isStep(r)), calls = rows.filter((r) => MODEL_STAGES.has(r.s));
  const pt = calls.reduce((a, r) => a + (r.pt || 0), 0), ct = calls.reduce((a, r) => a + (r.ct || 0), 0);
  let vnd = 0, known = true;
  for (const r of all) if ((r.s === 'llm' || metrics.isStep(r)) && r.md) { const c = costOf(r.md, r.pt || 0, r.ct || 0); vnd += c.vnd; known &&= c.known; }
  return { rows, calls, pt, ct, tokens: pt + ct, costVnd: Math.round(vnd), costKnown: known, tokensPerCall: calls.length ? Math.round((pt + ct) / calls.length) : null };
}
/** Tên model khách đã gọi: model Thomas (domain/pipeline) hoặc gọi thẳng model nền. */
const modelOf = (r) => r.d || (MODEL_STAGES.has(r.s) ? 'gọi thẳng' + (r.md ? ' · ' + r.md.replace(/^ollama:/, '') : '') : 'không gọi model');

/** @param {Array} keyList @param {string} range @param {(id:string)=>object} [monthUsage] */
export function list(keyList, range, monthUsage = () => null) {
  const ms = RANGES[range] ?? RANGES['24h'];
  return {
    range: RANGES[range] ? range : '24h',
    tenants: keyList.map((k) => {
      const all = metrics.rowsOfKey(k.id, ms), u = usageOf(all), rows = u.rows;
      const ts = turns.turnsOf(k.id, ms);
      return {
        id: k.id, name: k.name, prefix: k.prefix, created: k.created, assigned: k.model || null,
        ...metrics.summarizeRows(rows),
        modelCalls: u.calls.length, promptTokens: u.pt, completionTokens: u.ct, tokens: u.tokens, tokensPerCall: u.tokensPerCall, costVnd: u.costVnd, costKnown: u.costKnown,
        ttfb: avg(u.calls.map((r) => r.f).filter((x) => x != null)),
        models: [...new Set(u.calls.map(modelOf))],
        month: monthUsage(k.id),
        conversations: new Set(ts.map((x) => x.c)).size, turns: ts.length,
        lastAt: Math.max(0, ...rows.map((r) => r.t), ...ts.map((x) => x.t)) || null,
      };
    }).sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0)),
  };
}

/** Mã luật do hệ thống khách báo (source trong /v1/turns) mà là gọi model: llm, nlu, llm_guard, llm_error… */
const AI_SOURCE = /^(llm|nlu|ai)(_|$)/;
/**
 * "Luồng phía khách": mỗi lượt chat khách báo về kèm mã luật đã trả lời (source) và thời gian.
 * Gom theo mã luật để thấy bên khách siết luật gì, bao nhiêu câu tự trả lời bằng code, bao nhiêu câu mới tới model.
 */
export function clientRules(ts) {
  const by = new Map();
  for (const x of ts) { const s = x.src || '(không ghi)'; const a = by.get(s) || []; a.push(x.ms ?? null); by.set(s, a); }
  const total = ts.length;
  const rules = [...by].map(([source, msList]) => {
    const xs = msList.filter((v) => typeof v === 'number').sort((a, b) => a - b);
    return { source, ai: AI_SOURCE.test(source), n: msList.length, pct: total ? Math.round((msList.length / total) * 1000) / 10 : 0,
      avgMs: xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null, p95Ms: xs.length ? xs[Math.min(xs.length - 1, Math.floor(0.95 * xs.length))] : null };
  }).sort((a, b) => b.n - a.n);
  const ai = rules.filter((r) => r.ai).reduce((a, r) => a + r.n, 0);
  return { turns: total, aiTurns: ai, codePct: total ? Math.round(((total - ai) / total) * 100) : null, rules };
}

/** Trang một khách: tổng hợp token, tốc độ, theo model, theo tầng trả lời, và token theo thời gian. */
export function detail(key, range) {
  const ms = RANGES[range] ?? RANGES['24h'];
  const all = metrics.rowsOfKey(key.id, ms), u = usageOf(all), rows = u.rows;
  const sum = metrics.summarizeRows(rows);
  const stat = (rs) => { const x = [...rs.map((r) => r.ms)].sort((a, b) => a - b); return { avg: avg(x), p95: x.length ? x[Math.min(x.length - 1, Math.floor(0.95 * x.length))] : null }; };
  // theo model
  const byModel = new Map();
  for (const r of rows) { const k = modelOf(r); const a = byModel.get(k) || []; a.push(r); byModel.set(k, a); }
  const models = [...byModel].map(([model, rs]) => {
    const c = rs.filter((r) => MODEL_STAGES.has(r.s));
    return { model, requests: rs.length, modelCalls: c.length, promptTokens: c.reduce((a, r) => a + (r.pt || 0), 0), completionTokens: c.reduce((a, r) => a + (r.ct || 0), 0), ...stat(rs), errors: rs.filter((r) => r.st >= 400).length };
  }).sort((a, b) => b.requests - a.requests);
  // tầng đã trả lời
  const stages = {};
  for (const r of rows) stages[r.s] = (stages[r.s] || 0) + 1;
  // token theo thời gian: 1h → 12 cột 5 phút, 24h → 24 cột 1 giờ, 7d/30d → theo ngày
  const n = ms <= RANGES['1h'] ? 12 : ms <= RANGES['24h'] ? 24 : Math.round(ms / 86_400_000);
  const size = ms / n, start = Date.now() - ms;
  const series = Array.from({ length: n }, (_, i) => ({ t: Math.round(start + i * size), requests: 0, pt: 0, ct: 0 }));
  for (const r of rows) {
    const b = series[Math.min(n - 1, Math.max(0, Math.floor((r.t - start) / size)))];
    b.requests++; if (MODEL_STAGES.has(r.s)) { b.pt += r.pt || 0; b.ct += r.ct || 0; }
  }
  const ts = turns.turnsOf(key.id, ms);
  return {
    client: clientRules(ts),
    range: RANGES[range] ? range : '24h', bucketMs: size,
    totals: { ...sum, modelCalls: u.calls.length, promptTokens: u.pt, completionTokens: u.ct, tokens: u.tokens, tokensPerCall: u.tokensPerCall, costVnd: u.costVnd, costKnown: u.costKnown, ttfb: avg(u.calls.map((r) => r.f).filter((x) => x != null)), truncated: u.calls.filter((r) => r.tr).length, moneyFlagged: all.filter((r) => r.mg).length, moneyBlocked: all.filter((r) => r.mb).length, conversations: new Set(ts.map((x) => x.c)).size, turns: ts.length },
    models, stages, series,
  };
}

/** Danh sách hội thoại của một tenant trong 30 ngày, mới nhất trước. q: lọc theo chữ trong câu khách / câu trả lời. */
export function conversations(key, q) {
  const all = turns.turnsOf(key.id);
  const rows = metrics.rowsOfKey(key.id, turns.RETENTION_MS).filter((r) => r.c);
  const byConvReq = new Map();
  for (const r of rows) { const a = byConvReq.get(r.c) ?? []; a.push(r); byConvReq.set(r.c, a); }
  const by = new Map();
  for (const x of all) { const a = by.get(x.c) ?? []; a.push(x); by.set(x.c, a); }
  const needle = q.trim().toLowerCase();
  const out = [];
  for (const [c, ts] of by) {
    if (needle && !ts.some((x) => x.q.toLowerCase().includes(needle) || x.a.toLowerCase().includes(needle))) continue;
    const rq = byConvReq.get(c) ?? [];
    const llm = rq.filter((r) => r.s === 'llm' || r.s === 'step');
    out.push({
      id: c, turns: ts.length, firstAt: ts[0].t, lastAt: ts[ts.length - 1].t, first: ts[0].q.slice(0, 120),
      requests: rq.filter((r) => !metrics.isStep(r)).length, llmCalls: llm.length, tokens: rq.reduce((a, r) => a + (r.tk || 0), 0),
      slowestMs: Math.max(0, ...ts.map((x) => x.ms ?? 0)), errors: rq.filter((r) => r.st >= 400).length,
    });
  }
  out.sort((a, b) => b.lastAt - a.lastAt);
  return { key: { id: key.id, name: key.name }, total: out.length, conversations: out.slice(0, 300) };
}

/** Một hội thoại: từng lượt kèm các request Platform của lượt đó. Request có mã hội thoại nhưng không khớp lượt nào thì để riêng. */
// Lượt này đi đường nào: model (pipeline / model nền), Platform trả sẵn, code bên khách tự trả, hay lỗi.
// Bỏ qua dòng intent (ghi nhãn chạy song song), step (con của pipeline), embed.
const SIDE = new Set(['intent', 'step', 'embed']);
const FAST = { rules: 'quy tắc', faq: 'câu hỏi mẫu', cache: 'cache' };
export function routeOf(source, rows) {
  const main = rows.filter((r) => !SIDE.has(r.s));
  const shadow = rows.some((r) => r.s === 'intent');
  const ok = main.filter((r) => !(r.st >= 400));
  const pipe = ok.find((r) => r.s === 'pipeline');
  if (pipe) return { kind: 'model', via: 'pipeline', model: pipe.d || null, steps: rows.filter((r) => r.s === 'step').length, shadow };
  const llm = ok.find((r) => r.s === 'llm' || r.s === 'coalesce');
  if (llm) return { kind: 'model', via: 'llm', model: llm.d || null, base: llm.md || null, shadow };
  const fast = ok.find((r) => FAST[r.s]);
  if (fast) return { kind: 'platform', via: fast.s, label: FAST[fast.s], model: fast.d || null, shadow };
  const bad = main.find((r) => r.st >= 400);
  if (bad) return { kind: 'error', status: bad.st, model: bad.d || null, shadow };
  return { kind: AI_SOURCE.test(source || '') ? 'unknown' : 'code', shadow };
}

export function conversation(key, c) {
  const ts = turns.turnsOf(key.id).filter((x) => x.c === c);
  if (!ts.length) return null;
  const rq = metrics.rowsOfKey(key.id, turns.RETENTION_MS).filter((r) => r.c === c);
  const used = new Set();
  const list = ts.map((x) => {
    const mine = rq.filter((r) => r.u === x.u);
    mine.forEach((r) => used.add(r));
    return { turn: x.u, at: x.t, question: x.q, reply: x.a, source: x.src ?? null, ms: x.ms ?? null, info: x.info ?? null, route: routeOf(x.src, mine), requests: mine.map(req) };
  });
  return {
    key: { id: key.id, name: key.name }, id: c, link: ts[ts.length - 1].link ?? null, info: [...ts].reverse().find((x) => x.info)?.info ?? null,
    turns: list, other: rq.filter((r) => !used.has(r)).map(req),
    routes: list.reduce((a, t) => { a[t.route.kind] = (a[t.route.kind] || 0) + 1; if (t.route.kind === 'model' && t.route.model) a.models[t.route.model] = (a.models[t.route.model] || 0) + 1; return a; }, { models: {} }),
  };
}
