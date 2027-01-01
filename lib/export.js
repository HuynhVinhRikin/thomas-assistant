// Xuất dữ liệu phân tích hiệu năng: một file JSON gồm cấu hình lúc xuất, tóm tắt, từng request, từng lượt chat và log ý định.
// Admin tải về rồi gửi cho người phân tích. Nội dung chat đã che SĐT/email từ lúc lưu (turns.js, intent.js). Không có API key hay mật khẩu.
import os from 'node:os';
import { VERSION } from './config.js';
import * as metrics from './metrics.js';
import * as turns from './turns.js';
import * as intent from './intent.js';
import * as ollama from './ollama.js';
import * as llm from './llm.js';
import { snapshot as tuneSnapshot } from './tuning.js';
import { activeModel } from './model.js';
import { kbConfig } from './knowledge.js';
import { inflight, memGb } from './load.js';
import { RANGES } from './analytics.js';

const MAX_REQUESTS = 20_000, MAX_TURNS = 5_000, MAX_INTENT_LOG = 300;
const pct = (a, p) => (a.length ? a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))] : null);
const stat = (vals) => {
  const a = vals.filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  if (!a.length) return null;
  return { n: a.length, avg: +(a.reduce((s, x) => s + x, 0) / a.length).toFixed(1), p50: pct(a, 50), p95: pct(a, 95), max: a[a.length - 1] };
};
const tps = (tok, ms) => (tok && ms ? +(tok / (ms / 1000)).toFixed(1) : null);
const iso = (t) => new Date(t).toISOString();

const LEGEND = {
  ms: 'tổng thời gian request ở Platform (ms)', ttfb: 'tới chữ đầu tiên (ms, chỉ có khi stream)',
  queueMs: 'chờ lượt vì đã đủ số request LLM chạy song song (ms)', loadMs: 'Ollama nạp model (ms)',
  prefillMs: 'Ollama đọc prompt (ms)', decodeMs: 'Ollama viết câu trả lời (ms)',
  prefillTps: 'token prompt / giây', decodeTps: 'token trả lời / giây',
  busyAtStart: 'số việc KHÁC đang chạy trên Ollama lúc request bắt đầu', busyPeak: 'số việc KHÁC chạy cùng lúc đông nhất trong suốt request',
  stage: 'rules|faq|cache|coalesce|llm|embed|intent|error|pipeline (một lượt gọi model pipeline)|step (một bước bên trong pipeline, không tính là request riêng)',
  step: 'mã bước trong pipeline (chỉ có ở dòng step)', conv: 'mã hội thoại bên gọi gửi (x-thomas-conversation)', turn: 'mã lượt (x-thomas-turn)',
};

function system() {
  const cpus = os.cpus();
  return {
    platformVersion: VERSION, node: process.version, os: `${os.type()} ${os.release()} ${os.arch()}`,
    cpu: { cores: cpus.length, model: cpus[0]?.model ?? null }, memGB: (({ totalGb, freeGb }) => ({ total: totalGb, free: freeGb }))(memGb()),
    loadavg: os.loadavg().map((x) => +x.toFixed(2)), uptimeHours: +(os.uptime() / 3600).toFixed(1),
    backend: llm.backend(), activeModel: activeModel(), embedModel: kbConfig.embedModel,
    tuning: tuneSnapshot(), ollamaBusyNow: inflight(),
  };
}

const row = (r) => ({
  at: iso(r.t), key: r.n || r.k, stage: r.s, status: r.st, ms: r.ms, ttfb: r.f ?? null,
  model: r.md ?? null, backend: r.b ?? null, domain: r.d ?? null, mode: r.m ?? null,
  promptTokens: r.pt ?? null, completionTokens: r.ct ?? null, truncated: !!r.tr,
  queueMs: r.qm ?? null, loadMs: r.lm ?? null, prefillMs: r.pm ?? null, decodeMs: r.dm ?? null,
  prefillTps: tps(r.pt, r.pm), decodeTps: tps(r.ct, r.dm), busyAtStart: r.bs ?? null, busyPeak: r.bp ?? null,
  conv: r.c ?? null, turn: r.u ?? null, step: r.sp ?? null,
});

function summary(rows) {
  const byStage = {};
  for (const r of rows) (byStage[r.s] ??= []).push(r);
  const stages = Object.fromEntries(Object.entries(byStage).map(([s, a]) => [s, { ...stat(a.map((r) => r.ms)), errors: a.filter((r) => r.st >= 400).length }]));
  const llmRows = rows.filter((r) => (r.s === 'llm' || r.s === 'step') && r.st < 400); // mọi lần gọi model, gồm các bước của model pipeline
  // tốc độ viết theo số việc chạy cùng: nếu chạy chung càng nhiều càng chậm thì CPU đang bị chia
  const byBusy = {};
  for (const r of llmRows) { const b = r.bp == null ? 'chưa đo' : r.bp >= 2 ? '2+' : String(r.bp); (byBusy[b] ??= []).push(tps(r.ct, r.dm)); }
  return {
    requests: rows.filter((r) => !metrics.isStep(r)).length, stages, models: metrics.byModel(rows),
    llm: llmRows.length ? {
      ms: stat(llmRows.map((r) => r.ms)), ttfb: stat(llmRows.map((r) => r.f)), queueMs: stat(llmRows.map((r) => r.qm)),
      loadMs: stat(llmRows.map((r) => r.lm)), prefillMs: stat(llmRows.map((r) => r.pm)), decodeMs: stat(llmRows.map((r) => r.dm)),
      promptTokens: stat(llmRows.map((r) => r.pt)), completionTokens: stat(llmRows.map((r) => r.ct)),
      prefillTps: stat(llmRows.map((r) => tps(r.pt, r.pm))), decodeTps: stat(llmRows.map((r) => tps(r.ct, r.dm))),
      truncated: llmRows.filter((r) => r.tr).length,
      decodeTpsByBusyPeak: Object.fromEntries(Object.entries(byBusy).map(([k, v]) => [k, stat(v)])),
    } : null,
  };
}

/** @param {{ range?: string, keyId?: string, keyList: {id:string,name:string}[] }} o */
export async function build({ range, keyId, keyList }) {
  const r = RANGES[range] ? range : '24h', ms = RANGES[r];
  const keysIn = keyList.filter((k) => !keyId || k.id === keyId);
  const ids = new Set(keysIn.map((k) => k.id));
  const rows = metrics.rowsSince(ms).filter((x) => !keyId || x.k === keyId);
  const cut = Date.now() - ms;
  const turnRows = [];
  for (const k of keysIn) for (const t of turns.turnsOf(k.id, ms)) turnRows.push({ at: iso(t.t), key: k.name, conv: t.c, turn: t.u, question: t.q, reply: t.a, source: t.src ?? null, ms: t.ms ?? null, info: t.info ?? null });
  turnRows.sort((a, b) => a.at.localeCompare(b.at));
  const intents = keysIn.map((k) => {
    const set = intent.getSet(k.id);
    if (!set) return null;
    return { key: k.name, preset: set.preset ?? null, thresholds: set.thresholds, fillerAfterMs: set.fillerAfterMs ?? null, intents: set.intents.map((i) => ({ id: i.id, examples: i.examples.length })),
      log: intent.logOf(k.id, '', MAX_INTENT_LOG).filter((x) => x.t >= cut).map((x) => ({ at: x.at, text: x.text, intent: x.intent, score: x.score, level: x.level })) };
  }).filter(Boolean);
  return {
    meta: { exportedAt: new Date().toISOString(), range: r, key: keyId ? keysIn[0]?.name ?? keyId : 'all', counts: { requests: rows.length, turns: turnRows.length }, truncated: { requests: rows.length > MAX_REQUESTS, turns: turnRows.length > MAX_TURNS }, legend: LEGEND,
      privacy: 'Câu chat đã che số điện thoại và email. Không có API key, mật khẩu. Không đăng công khai.' },
    system: { ...system(), ollama: await ollama.ps().catch(() => null) },
    keys: keysIn.map((k) => ({ id: k.id, name: k.name })).filter((k) => ids.has(k.id)),
    summary: summary(rows),
    requests: rows.slice(-MAX_REQUESTS).map(row),
    turns: turnRows.slice(-MAX_TURNS),
    intents,
  };
}
