// Trang tenant: mỗi API key là một khách hàng (tenant). Ghép lượt chat (turns.js) với số đo request (metrics.js) theo mã hội thoại / lượt.
import * as metrics from './metrics.js';
import * as turns from './turns.js';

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

export function list(keyList, range) {
  const ms = RANGES[range] ?? RANGES['24h'];
  return {
    range: RANGES[range] ? range : '24h',
    tenants: keyList.map((k) => {
      const all = metrics.rowsOfKey(k.id, ms), rows = all.filter((r) => !metrics.isStep(r));
      const llm = all.filter((r) => r.s === 'llm' || r.s === 'step');
      const ts = turns.turnsOf(k.id, ms);
      return {
        id: k.id, name: k.name, prefix: k.prefix,
        ...metrics.summarizeRows(rows),
        llmTtfb: avg(llm.map((r) => r.f).filter((x) => x != null)),
        promptTokensAvg: avg(llm.map((r) => r.pt).filter(Boolean)),
        conversations: new Set(ts.map((x) => x.c)).size, turns: ts.length,
        lastAt: Math.max(0, ...rows.map((r) => r.t), ...ts.map((x) => x.t)) || null,
      };
    }).sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0)),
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
export function conversation(key, c) {
  const ts = turns.turnsOf(key.id).filter((x) => x.c === c);
  if (!ts.length) return null;
  const rq = metrics.rowsOfKey(key.id, turns.RETENTION_MS).filter((r) => r.c === c);
  const used = new Set();
  const list = ts.map((x) => {
    const mine = rq.filter((r) => r.u === x.u);
    mine.forEach((r) => used.add(r));
    return { turn: x.u, at: x.t, question: x.q, reply: x.a, source: x.src ?? null, ms: x.ms ?? null, info: x.info ?? null, requests: mine.map(req) };
  });
  return {
    key: { id: key.id, name: key.name }, id: c, link: ts[ts.length - 1].link ?? null, info: [...ts].reverse().find((x) => x.info)?.info ?? null,
    turns: list, other: rq.filter((r) => !used.has(r)).map(req),
  };
}
