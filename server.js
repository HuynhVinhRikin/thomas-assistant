import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { config, ROOT, VERSION } from './lib/config.js';
import * as keys from './lib/keys.js';
import * as ollama from './lib/ollama.js';
import * as llm from './lib/llm.js';
import * as pipeline from './lib/pipeline.js';
import * as auth from './lib/auth.js';
import * as usage from './lib/usage.js';
import * as metrics from './lib/metrics.js';
import * as analytics from './lib/analytics.js';
import { resolveMode } from './lib/mode.js';
import * as bench from './lib/bench.js';
import * as lab from './lib/lab.js';
import * as tuning from './lib/tuning.js';
import { activeModel, setActiveModel, ensureActive } from './lib/model.js';
import * as kb from './lib/knowledge.js';
import * as tkb from './lib/tenant-kb.js';
import * as intent from './lib/intent.js';
import { presetList } from './lib/intent-presets.js';
import { resolveDomain, domainList, DomainError, withDomainSystem, DOMAINS, CORE_PROMPT } from './lib/domains.js';
import * as moneyGuard from './lib/money-guard.js';
import * as turns from './lib/turns.js';
import * as tenants from './lib/tenants.js';
import * as exporter from './lib/export.js';
import * as flows from './lib/flows.js';
import * as clf from './lib/classifier.js';
import { memGb } from './lib/load.js';
flows.setReserved(() => Object.keys(DOMAINS));

const MIME = { '.html': 'text/html; charset=utf-8', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.css': 'text/css', '.js': 'text/javascript', '.ico': 'image/x-icon' };

// ---------- helpers ----------
const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(body));
};
const err = (res, status, code, message, h) => json(res, status, { error: { code, message } }, h);

async function readJson(req, max = 64 * 1024) {
  let size = 0; const parts = [];
  for await (const c of req) { size += c.length; if (size > max) throw Object.assign(new Error('Body quá lớn'), { status: 413 }); parts.push(c); }
  if (!parts.length) return {};
  try { return JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { throw Object.assign(new Error('JSON không hợp lệ'), { status: 400 }); }
}
const bearer = (req) => (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
const safeEq = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const isAdmin = (req) => { if (auth.hasSession(req)) return true; const t = bearer(req); return !!t && safeEq(t, config.adminToken); };
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const ip = (req) => (TRUST_PROXY && (req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0].trim())) || req.socket.remoteAddress || '?';
const secure = (req) => TRUST_PROXY && req.headers['x-forwarded-proto'] === 'https';

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type, x-thomas-conversation, x-thomas-turn, x-thomas-purpose', 'access-control-allow-methods': 'GET, POST, OPTIONS' };

// rate limit cửa sổ trượt 60s theo key
const hits = new Map();
// Giới hạn theo key mỗi phút. Một key thường là một doanh nghiệp có nhiều khách chat cùng lúc: các API rẻ (ý định, vector, lưu lượt) cho gấp 10 lần
const CHEAP = 10;
function rateLimit(id, max = config.rateLimitPerMin) {
  const now = Date.now();
  const arr = (hits.get(id) || []).filter((t) => now - t < 60_000);
  if (arr.length >= max) { hits.set(id, arr); return Math.ceil((60_000 - (now - arr[0])) / 1000); }
  arr.push(now); hits.set(id, arr);
  return 0;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some((t) => now - t < 60_000)) hits.delete(k); }, 60_000).unref();

// ---------- static (whitelist) ----------
const PAGES = { '/': 'index.html' };
function serveStatic(req, res, pathname) {
  const isPlatform = pathname === '/platform';
  let rel = isPlatform ? (auth.hasSession(req) ? 'platform.html' : 'login.html') : PAGES[pathname] || (/^\/(assets|img)\//.test(pathname) ? decodeURIComponent(pathname.slice(1)) : null);
  if (!rel) return false;
  const abs = path.resolve(ROOT, rel);
  if (!abs.startsWith(ROOT + path.sep) || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) return false;
  res.writeHead(200, { 'content-type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream', 'cache-control': rel.endsWith('.html') ? 'no-store' : 'public, max-age=86400', ...(isPlatform ? { 'x-robots-tag': 'noindex' } : {}) });
  fs.createReadStream(abs).pipe(res);
  return true;
}

// Mã hội thoại / lượt chat bên gọi gắn vào header: Monitor ghi lại để trang tenant nối request với lượt chat
const tr = (req) => { const conv = turns.cleanId(req.headers['x-thomas-conversation']), turn = turns.cleanId(req.headers['x-thomas-turn']); return conv ? { conv, ...(turn ? { turn } : {}) } : {}; };

// ---------- /v1/chat/completions (tương thích OpenAI) ----------
async function chatCompletions(req, res) {
  const t0 = Date.now();
  const token = bearer(req);
  const k = isAdmin(req) ? { id: 'admin', name: 'admin' } : keys.verifyKey(token);
  if (!k) return err(res, 401, 'invalid_api_key', 'API key không hợp lệ. Gửi header `Authorization: Bearer <key>`.', CORS);
  const trace = tr(req);
  const mk = (extra) => metrics.record({ keyId: k.id, keyName: k.name, ...trace, ...extra });
  const wait = rateLimit(k.id);
  if (wait) { mk({ stage: 'error', ms: Date.now() - t0, status: 429 }); return err(res, 429, 'rate_limited', `Vượt ${config.rateLimitPerMin} request/phút. Thử lại sau ${wait}s.`, { ...CORS, 'retry-after': String(wait) }); }

  try {
    return await completeChat(req, res, k, t0, mk);
  } catch (e) {
    if (!res.headersSent) mk({ stage: 'error', ms: Date.now() - t0, status: e.status || 500, ...((e.status || 500) >= 500 ? { model: llm.modelName() } : {}) });
    throw e;
  }
}

/** Mục đích lời gọi do hệ thống khách ghi ở header x-thomas-purpose: reply (mặc định, câu trả lời cho khách) hay lời gọi phụ (nlu…). */
const purposeOf = (req) => String(req.headers['x-thomas-purpose'] || 'reply').trim().toLowerCase().slice(0, 20) || 'reply';
const isAuxPurpose = (req) => purposeOf(req) !== 'reply';

/** Model trả lời khách của một key, cho hệ thống khách tự hỏi (GET /v1/model): ai quản lý, pipeline gồm những bước nào (không lộ model nền). */
function modelInfoOf(k) {
  const brief = (f) => f && { model: f.model, name: f.name, version: f.version, description: f.description || '',
    steps: f.columns.flatMap((col, ci) => col.map((s) => ({ id: s.id, name: s.name || s.id, type: s.type, col: ci, when: s.when ? `${s.when.step} ${s.when.op} ${s.when.value}` : null }))) };
  const assigned = k.model ? flows.findPublished(k.model) : null;
  const def = flows.defaultFlow();
  const reply = assigned || def;
  return {
    reply: reply ? { ...brief(reply), managedBy: assigned ? 'key' : 'default' } : { model: null, managedBy: null },
    assigned: k.model || null, assignedLive: !!assigned,
    options: flows.list().filter((f) => f.published).map(brief),
    purposes: { reply: 'câu trả lời cho khách: áp model gán theo key / mặc định', nlu: 'lời gọi phụ (hiểu câu, JSON): đi thẳng model nền' },
  };
}

async function completeChat(req, res, k, t0, mk) {
  const body = await readJson(req);
  // Key đã gán model (tab Khách hàng) thì luôn chạy model đó, khách ghi model gì cũng vậy.
  // Chưa gán: chạy đúng model khách ghi (thomas-… hay model nền). Chỉ request KHÔNG ghi model mới dùng model mặc định ở Tổng quan.
  const named = typeof body.model === 'string' && body.model.trim() !== '';
  // Lời gọi phụ của hệ thống khách (x-thomas-purpose: nlu, hiểu câu ra JSON…) không phải câu trả lời cho khách:
  // không áp model gán theo key hay model mặc định, chỉ chạy pipeline khi khách ghi đích danh tên thomas-…
  const aux = isAuxPurpose(req);
  const pf = aux ? flows.findPublished(body.model) : (k.model && flows.findPublished(k.model)) || flows.findPublished(body.model) || (named ? null : flows.defaultFlow());
  if (pf) return pipelineChat(req, res, k, t0, (extra) => mk({ domain: pf.model, ...extra }), body, pf);
  let dom;
  try { dom = resolveDomain(body.model); } catch (e) { if (e instanceof DomainError) { mk({ stage: 'error', ms: Date.now() - t0, status: 404 }); return err(res, 404, e.code, e.message, CORS); } throw e; }
  if (dom) { const m0 = mk; mk = (extra) => m0({ domain: dom.id, ...extra }); }
  const md = resolveMode(body, new URL(req.url, 'http://x').searchParams, body.messages);
  body.messages = md.messages;
  const asked = aux || !Array.isArray(body.messages) ? null : body.messages.at(-1);
  const kbBlock = typeof asked?.content === 'string' ? tkb.block(k.id, asked.content) : '';
  if (kbBlock) body.messages = [{ role: 'system', content: kbBlock }, ...body.messages];
  if (dom) body.messages = withDomainSystem(dom, body.messages); // lõi Thomas + luật ngành đứng đầu, hướng dẫn của khách nối sau
  const opts = { temperature: Math.min(Math.max(+body.temperature || 0.7, 0), 2), maxTokens: Math.min(Math.max(+body.max_tokens || 512, 1), 1024), think: md.think };
  const mode = md.think ? 'thinking' : 'fast';
  const fields = (r) => (r.stage === 'llm' || r.stage === 'coalesce' ? { model: r.model, promptTokens: r.usage?.prompt_tokens, completionTokens: r.usage?.completion_tokens, timing: r.timing, truncated: r.truncated } : {});
  const bk = (stage) => (stage === 'llm' || stage === 'coalesce' ? llm.backend() : undefined); // chỉ ghi vào monitor, không lộ cho khách
  const id = 'chatcmpl-' + crypto.randomBytes(8).toString('hex');
  const created = Math.floor(Date.now() / 1000);
  const model = dom ? dom.id : activeModel(); // gọi theo domain thì trả lại đúng tên domain, không lộ model nền
  const chunk = (delta, finish = null) => `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

  // Bộ lọc số tiền cho model Thomas theo ngành (thomas-…), chỉ câu trả lời cho khách
  const guard = dom && !isAuxPurpose(req) ? moneyGuard.getMode() : 'off';
  const guardOf = (text) => moneyGuard.apply(text, moneyGuard.sourcesOf(body.messages), guard);
  if (body.stream) {
    let started = false, ttfb = null;
    const start = () => { if (!started) { started = true; ttfb = Date.now() - t0; res.writeHead(200, { ...CORS, 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' }); res.write(chunk({ role: 'assistant' })); } };
    const ac = new AbortController();
    res.on('close', () => ac.abort());
    opts.signal = ac.signal;
    try {
      const r = await pipeline.run(body.messages, opts, guard === 'block' ? undefined : (d) => { start(); res.write(chunk({ content: d })); });
      const g = guardOf(r.text);
      usage.record(k.id, r);
      mk({ stage: r.stage, ...fields(r), backend: bk(r.stage), mode, ms: Date.now() - t0, ttfb, tokens: (r.usage?.prompt_tokens || 0) + (r.usage?.completion_tokens || 0), moneyFlag: g.flagged, moneyBlocked: g.blocked });
      if (!started) { start(); res.write(chunk({ content: g.text })); }
      res.write(chunk({}, r.truncated ? 'length' : 'stop') + `data: ${JSON.stringify({ thomas: { stage: r.stage, mode, ms: r.ms } })}\n\n` + 'data: [DONE]\n\n');
      res.end();
    } catch (e) {
      if (!started) throw e;
      mk({ stage: 'error', mode, ms: Date.now() - t0, status: 500, ttfb, model: llm.modelName() });
      res.write(`data: ${JSON.stringify({ error: { code: e.code || 'internal', message: e.message } })}\n\n`); res.end();
    }
    return;
  }

  const r = await pipeline.run(body.messages, opts);
  const g = guardOf(r.text);
  usage.record(k.id, r);
  mk({ stage: r.stage, ...fields(r), backend: bk(r.stage), mode, ms: Date.now() - t0, tokens: (r.usage?.prompt_tokens || 0) + (r.usage?.completion_tokens || 0), moneyFlag: g.flagged, moneyBlocked: g.blocked });
  json(res, 200, {
    id, object: 'chat.completion', created, model,
    choices: [{ index: 0, message: { role: 'assistant', content: g.text }, finish_reason: r.truncated ? 'length' : 'stop' }], // chạm trần max_tokens thì báo length như OpenAI
    usage: { ...r.usage, total_tokens: r.usage.prompt_tokens + r.usage.completion_tokens },
    thomas: { stage: r.stage, mode, ms: r.ms, ...(g.flagged.length ? { money_guard: { mode: guard, flagged: g.flagged.length, blocked: g.blocked } } : {}) }, // tầng nào đã trả lời: rules | faq | cache | coalesce | llm
  }, { ...CORS, 'x-pipeline-stage': r.stage });
}

// ---------- Model pipeline (pipeline đã xuất bản, bán qua API) ----------
/** Gọi model cho một bước pipeline, ghi mỗi bước một dòng Monitor (stage "step", kèm mã bước). */
function stepChat({ signal, record }) {
  return async (step, messages, onDelta) => {
    const backend = step.model === 'anthropic' ? 'anthropic' : 'ollama';
    const model = backend === 'anthropic' ? llm.modelFor('anthropic') : 'ollama:' + (step.model ? step.model.slice(7) : activeModel());
    const t0 = Date.now();
    try {
      const r = await llm.chatWith(backend, messages, { maxTokens: step.maxTokens, temperature: step.temperature, think: step.think, signal, onDelta, ...(backend === 'ollama' ? { model: model.slice(7) } : {}) });
      const pt = r.usage?.prompt_tokens || 0, ct = r.usage?.completion_tokens || 0;
      record({ stage: 'step', step: step.id, backend, model, mode: step.think ? 'thinking' : 'fast', ms: Date.now() - t0, tokens: pt + ct, promptTokens: pt, completionTokens: ct, timing: r.timing, truncated: r.truncated });
      return { ...r, model };
    } catch (e) {
      if (!signal?.aborted) record({ stage: 'step', step: step.id, model, backend, ms: Date.now() - t0, status: e.status || 500 }); // lỗi của một bước, không phải lỗi cả request
      if (e.code === 'model_missing') e.message = `Model ${model.slice(7)} chưa có trên server. Tải ở tab Monitor.`;
      throw e;
    }
  };
}
/** Gọi bộ phân loại PhoBERT cho một bước pipeline, ghi một dòng step vào Monitor. */
function stepClassify({ signal, record }) {
  return async (step, text) => {
    const t0 = Date.now(), model = 'phobert:' + step.classifier;
    try {
      const r = await clf.classify(step.classifier, text, signal);
      record({ stage: 'step', step: step.id, backend: 'classifier', model, ms: Date.now() - t0 });
      return r;
    } catch (e) {
      if (!signal?.aborted) record({ stage: 'step', step: step.id, backend: 'classifier', model, ms: Date.now() - t0, status: e.status || 500 });
      throw e;
    }
  };
}
const pipelineHead = (flow) => `=== QUY TẮC CỦA THOMAS (bắt buộc) ===\n${CORE_PROMPT}${flow.rules ? '\n' + flow.rules : ''}`;

async function pipelineChat(req, res, k, t0, mk, body, flow) {
  const msgs = (Array.isArray(body.messages) ? body.messages : []).filter((m) => m && typeof m.content === 'string');
  const last = msgs.at(-1);
  if (!last || last.role !== 'user' || !last.content.trim()) { mk({ stage: 'error', ms: Date.now() - t0, status: 400 }); return err(res, 400, 'invalid_messages', 'Message cuối phải là của user và không rỗng', CORS); }
  const kbBlock = isAuxPurpose(req) ? '' : tkb.block(k.id, last.content); // kiến thức admin nạp cho key này
  const ctx = { head: pipelineHead(flow), system: [kbBlock, ...msgs.filter((m) => m.role === 'system').map((m) => m.content)].filter(Boolean).join('\n\n').slice(0, 20000), history: msgs.slice(0, -1).filter((m) => m.role !== 'system').slice(-12) };
  const ac = new AbortController();
  res.on('close', () => ac.abort());
  const id = 'chatcmpl-' + crypto.randomBytes(8).toString('hex'), created = Math.floor(Date.now() / 1000), model = flow.model;
  const chunk = (delta, finish = null) => `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  let started = false, ttfb = null;
  const start = () => { if (!started) { started = true; ttfb = Date.now() - t0; res.writeHead(200, { ...CORS, 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' }); res.write(chunk({ role: 'assistant' })); } };
  // Stream chữ khi đang viết: chỉ từ bước có thể là kết quả cuối (bước đã chọn, hoặc các bước ở cột cuối khi rẽ nhánh),
  // và chỉ bám một bước: bước nào ra chữ trước thì stream bước đó, để không lẫn chữ của nhiều nhánh hay của bước phân loại.
  const cand = new Set([...(flow.output ? [flow.output] : []), ...flow.columns.at(-1).filter((x) => x.type === 'llm').map((x) => x.id)]);
  let lock = null, streamed = '';
  // Bộ lọc số tiền: câu trả lời cho khách (không phải lời gọi phụ). Chế độ chặn thì không stream, lọc xong mới gửi
  const guard = isAuxPurpose(req) ? 'off' : moneyGuard.getMode();
  const onDelta = body.stream && guard !== 'block' ? (sid, d) => { if (!d || !cand.has(sid) || (lock && lock !== sid)) return; lock = sid; streamed += d; start(); res.write(chunk({ content: d })); } : undefined;
  const r = await flows.run(flow, last.content, { chat: stepChat({ signal: ac.signal, record: mk }), classify: stepClassify({ signal: ac.signal, record: mk }), signal: ac.signal, ctx, onDelta });
  const done = Object.values(r.results).filter((x) => x.status === 'done' && x.completionTokens != null);
  const u = { prompt_tokens: done.reduce((a, x) => a + (x.promptTokens || 0), 0), completion_tokens: done.reduce((a, x) => a + (x.completionTokens || 0), 0) };
  const steps = Object.fromEntries(Object.entries(r.results).map(([sid, x]) => [sid, { status: x.status, ms: x.ms ?? null }])); // không lộ model nền cho khách
  const raw = (r.output || '').trim();
  if (!raw) {
    mk({ stage: 'error', ms: Date.now() - t0, status: 502, ttfb });
    if (started) { res.write(`data: ${JSON.stringify({ error: { code: 'pipeline_empty', message: 'Pipeline không ra câu trả lời' } })}\n\n`); return res.end(); }
    return err(res, 502, 'pipeline_empty', 'Pipeline không ra câu trả lời (các bước lỗi hoặc bị bỏ qua hết).', CORS);
  }
  // Nguồn hợp lệ cho số tiền: dữ liệu khách gửi (system, câu khách, tool) + câu chữ anh viết trong pipeline (luật, prompt, câu mẫu)
  const g = moneyGuard.apply(raw, [...moneyGuard.sourcesOf(msgs), kbBlock, flow.rules || '', ...flow.columns.flat().flatMap((x) => [x.prompt || '', x.system || ''])], guard);
  const text = g.text;
  usage.record(k.id, { stage: 'llm', usage: u });
  const truncated = !!r.results[r.outputStep]?.truncated;
  mk({ stage: 'pipeline', ms: Date.now() - t0, ttfb, tokens: u.prompt_tokens + u.completion_tokens, promptTokens: u.prompt_tokens, completionTokens: u.completion_tokens, truncated, mode: 'fast', moneyFlag: g.flagged, moneyBlocked: g.blocked });
  const thomas = { stage: 'pipeline', version: flow.version, ms: r.ms, output: r.outputStep, steps, ...(g.flagged.length ? { money_guard: { mode: guard, flagged: g.flagged.length, blocked: g.blocked } } : {}) };
  if (body.stream) {
    if (!started) { start(); res.write(chunk({ content: text })); }
    else if (lock !== r.outputStep) res.write(chunk({ content: '\n' + text })); // hiếm: đã stream nhầm nhánh, gửi thêm kết quả đúng
    res.write(chunk({}, truncated ? 'length' : 'stop') + `data: ${JSON.stringify({ thomas })}\n\n` + 'data: [DONE]\n\n');
    return res.end();
  }
  json(res, 200, { id, object: 'chat.completion', created, model, choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: truncated ? 'length' : 'stop' }], usage: { ...u, total_tokens: u.prompt_tokens + u.completion_tokens }, thomas }, { ...CORS, 'x-pipeline-stage': 'pipeline' });
}

// ---------- /v1/knowledge/* (dump knowledge base, đổi câu hỏi thành vector) ----------
async function knowledge(req, res, pathname) {
  const t0 = Date.now();
  const k = isAdmin(req) ? { id: 'admin', name: 'admin' } : keys.verifyKey(bearer(req));
  if (!k) return err(res, 401, 'invalid_api_key', 'API key không hợp lệ. Gửi header `Authorization: Bearer <key>`.', CORS);
  const wait = rateLimit('kb:' + k.id, config.rateLimitPerMin * CHEAP);
  if (wait) return err(res, 429, 'rate_limited', `Vượt ${config.rateLimitPerMin} request/phút. Thử lại sau ${wait}s.`, { ...CORS, 'retry-after': String(wait) });
  try {
    if (pathname === '/v1/knowledge/quota' && req.method === 'GET') return json(res, 200, { quota: kb.quotaOf(k.id), history: kb.historyOf(k.id, 10) }, CORS);
    if (pathname === '/v1/knowledge/dump' && req.method === 'POST') {
      const b = await readJson(req, kb.kbConfig.maxBodyBytes);
      const out = await kb.dump(k, b.documents);
      metrics.record({ keyId: k.id, keyName: k.name, ...tr(req), stage: 'embed', ms: Date.now() - t0, tokens: 0 });
      return json(res, 200, out, { ...CORS, 'x-dumps-remaining': String(out.quota.remaining) });
    }
    if (pathname === '/v1/knowledge/query-vector' && req.method === 'POST') {
      const out = await kb.queryVector(k, await readJson(req));
      metrics.record({ keyId: k.id, keyName: k.name, ...tr(req), stage: 'embed', ms: Date.now() - t0, tokens: 0 });
      return json(res, 200, out, CORS);
    }
  } catch (e) {
    if (!(e instanceof kb.KbError)) throw e;
    metrics.record({ keyId: k.id, keyName: k.name, ...tr(req), stage: 'error', ms: Date.now() - t0, status: e.status });
    return json(res, e.status, { error: { code: e.code, message: e.message, ...e.extra } }, CORS);
  }
  return err(res, 404, 'not_found', 'Không tìm thấy', CORS);
}

// ---------- /v1/intent (phân loại ý định theo bộ câu mẫu của từng key) ----------
async function intentApi(req, res, pathname) {
  const t0 = Date.now();
  const k = keys.verifyKey(bearer(req));
  if (!k) return err(res, 401, 'invalid_api_key', 'API key không hợp lệ. Gửi header `Authorization: Bearer <key>`.', CORS);
  const wait = rateLimit('intent:' + k.id, config.rateLimitPerMin * CHEAP);
  if (wait) return err(res, 429, 'rate_limited', `Vượt ${config.rateLimitPerMin} request/phút. Thử lại sau ${wait}s.`, { ...CORS, 'retry-after': String(wait) });
  try {
    if (pathname === '/v1/intent' && req.method === 'POST') {
      const body = await readJson(req);
      const dom = resolveDomain(body?.model);
      // Gọi theo domain mà key chưa có bộ ý định: tự gắn bộ mẫu của domain, bên khách không phải cài gì
      if (dom && !intent.getSet(k.id)) await intent.applyPreset(k.id, dom.preset);
      const out = await intent.classify(k, body);
      metrics.record({ keyId: k.id, keyName: k.name, ...tr(req), stage: 'intent', ms: Date.now() - t0, tokens: 0 });
      return json(res, 200, out, CORS);
    }
    if (pathname === '/v1/intent/set' && req.method === 'GET') {
      const s = intent.getSet(k.id);
      return s ? json(res, 200, s, CORS) : err(res, 404, 'intent_set_not_found', 'Key này chưa có bộ ý định.', CORS);
    }
    if (pathname === '/v1/intent/set' && req.method === 'PUT') return json(res, 200, await intent.putSet(k.id, await readJson(req, 256 * 1024)), CORS);
  } catch (e) {
    if (!(e instanceof intent.IntentError) && !(e instanceof kb.KbError) && !(e instanceof DomainError)) throw e;
    metrics.record({ keyId: k.id, keyName: k.name, ...tr(req), stage: 'error', ms: Date.now() - t0, status: e.status });
    return err(res, e.status, e.code, e.message, CORS);
  }
  return err(res, 404, 'not_found', 'Không tìm thấy', CORS);
}

// ---------- admin ----------
async function admin(req, res, pathname) {
  if (!isAdmin(req)) return err(res, 401, 'unauthorized', 'Sai admin token');
  const m = req.method;
  if (pathname === '/api/admin/status' && m === 'GET') {
    return json(res, 200, {
      version: VERSION, model: activeModel(), defaultModel: config.model, ...(await ollama.modelInfo()), pull: ollama.pull,
      backend: llm.backend(), anthropic: llm.anthropicInfo(), domains: domainList(),
      queue: ollama.queueStats(), cache: pipeline.cacheSize(), stats: pipeline.stats,
    });
  }
  if (pathname === '/api/admin/monitor' && m === 'GET') {
    const q = new URL(req.url, 'http://x').searchParams;
    const R = analytics.RANGES;
    return json(res, 200, metrics.snapshot(R[q.get('range')] || R['1h'], q.get('key') || undefined));
  }
  if (pathname === '/api/admin/analytics' && m === 'GET') {
    const q = new URL(req.url, 'http://x').searchParams;
    return json(res, 200, analytics.analyze(analytics.RANGES[q.get('range')] || analytics.RANGES['24h'], { key: q.get('key') || undefined, model: q.get('model') || undefined, mode: q.get('mode') || undefined }));
  }
  if (pathname === '/api/admin/analytics.csv' && m === 'GET') {
    const q = new URL(req.url, 'http://x').searchParams;
    res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="thomas-metrics.csv"', 'cache-control': 'no-store' });
    return res.end(analytics.toCsv(analytics.RANGES[q.get('range')] || analytics.RANGES['24h']));
  }
  if (pathname === '/api/admin/monitor/reset' && m === 'POST') { metrics.reset(); return json(res, 200, { ok: true }); }
  if (pathname === '/api/admin/backend' && m === 'PUT') {
    const b = await readJson(req);
    if (b.backend === 'anthropic' && !config.anthropicApiKey) return err(res, 400, 'anthropic_no_key', 'Chưa cài ANTHROPIC_API_KEY trong file .env nên chưa chuyển được.');
    llm.setBackend(b.backend); pipeline.clearCache();
    return json(res, 200, { backend: llm.backend() });
  }
  // Khung chat trực tiếp với model cho admin: không qua rules/faq/cache, không cần API key, trả kèm số đo tốc độ.
  if (pathname === '/api/admin/chat' && m === 'POST') {
    const b = await readJson(req);
    const backend = b.backend === 'anthropic' ? 'anthropic' : 'ollama';
    const msgs = (Array.isArray(b.messages) ? b.messages : []).filter((x) => x && ['system', 'user', 'assistant'].includes(x.role) && typeof x.content === 'string' && x.content.trim()).slice(-30).map((x) => ({ role: x.role, content: x.content.slice(0, 8000) }));
    if (!msgs.length || msgs[msgs.length - 1].role !== 'user') return err(res, 400, 'invalid_messages', 'Message cuối phải là của user và không rỗng');
    const think = !!b.think, mode = think ? 'thinking' : 'fast', model = llm.modelFor(backend);
    const opts = { temperature: Math.min(Math.max(+b.temperature || 0.7, 0), 2), maxTokens: Math.min(Math.max(+b.max_tokens || 512, 1), 2048), think };
    const t0 = Date.now(), ac = new AbortController();
    res.on('close', () => ac.abort());
    opts.signal = ac.signal;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    let ttfb = null;
    opts.onDelta = (d) => { if (ttfb == null) ttfb = Date.now() - t0; send({ delta: d }); };
    try {
      const r = await llm.chatWith(backend, msgs, opts);
      const ms = Date.now() - t0, ct = r.usage?.completion_tokens || 0, pt = r.usage?.prompt_tokens || 0;
      const dec = r.timing?.decodeMs ? r.timing.decodeMs : ttfb != null && ms - ttfb > 200 ? ms - ttfb : 0;
      metrics.record({ keyId: 'admin', keyName: 'admin', stage: 'llm', backend, model, mode, ms, ttfb: ttfb ?? undefined, tokens: pt + ct, promptTokens: pt, completionTokens: ct, timing: r.timing, truncated: r.truncated });
      send({ done: { backend, model, mode, ms, ttfbMs: ttfb, promptTokens: pt, completionTokens: ct, tps: ct && dec ? Math.round((ct / (dec / 1000)) * 10) / 10 : null, prefillMs: r.timing ? Math.round(r.timing.prefillMs) : null, loadMs: r.timing ? Math.round(r.timing.loadMs) : null, truncated: !!r.truncated, text: r.text } });
    } catch (e) {
      if (!ac.signal.aborted) { metrics.record({ keyId: 'admin', keyName: 'admin', stage: 'error', model, mode, ms: Date.now() - t0, status: e.status || 500 }); send({ error: { code: e.code || 'internal', message: e.message, ms: Date.now() - t0 } }); }
    }
    return res.end();
  }
  if (pathname === '/api/admin/benchmark' && m === 'GET') return json(res, 200, bench.job);
  if (pathname === '/api/admin/benchmark' && m === 'POST') { const b = await readJson(req); bench.start(b.backend || 'ollama'); return json(res, 202, bench.job); }
  if (pathname === '/api/admin/model/pull' && m === 'POST') {
    const b = await readJson(req).catch(() => ({}));
    const name = typeof b.model === 'string' && b.model.trim() ? b.model.trim() : undefined;
    if (name && !/^[\w.\-:\/]{1,160}$/.test(name)) return err(res, 400, 'invalid_model', 'Tên model không hợp lệ (ví dụ qwen3:1.7b hoặc hf.co/user/repo:Q4_K_M)');
    return json(res, 202, await ollama.startPull(name));
  }
  // Chọn model local trả lời khách lúc đang chạy (phải là model đã có trên Ollama)
  if (pathname === '/api/admin/model' && m === 'PUT') {
    const b = await readJson(req);
    const l = await ollama.listModels();
    if (!l.ollama) return err(res, 503, 'ollama_unreachable', 'Không kết nối được Ollama trên server (có thể đang bận nạp model). Thử lại sau vài giây.');
    const found = l.models.find((x) => x.name === b.model);
    if (!found) return err(res, 400, 'model_not_installed', 'Model này chưa có trên Ollama của server. Tải về ở tab Phòng lab trước.');
    if (!found.chat) return err(res, 400, 'not_chat_model', 'Đây là model embedding (dùng cho knowledge base), không trả lời chat được.');
    setActiveModel(b.model); pipeline.clearCache();
    return json(res, 200, { model: activeModel() });
  }
  // Thông số tốc độ chỉnh trực tiếp (có hiệu lực ngay, lưu ở data/tuning.json)
  if (pathname === '/api/admin/tuning' && m === 'GET') return json(res, 200, tuning.snapshot());
  if (pathname === '/api/admin/tuning' && m === 'PUT') return json(res, 200, tuning.update(await readJson(req)));
  if (pathname === '/api/admin/tuning' && m === 'DELETE') return json(res, 200, tuning.reset());
  // Phòng lab: liệt kê model có trên máy và chạy kịch bản nhiều lượt để so tốc độ
  if (pathname === '/api/admin/lab/models' && m === 'GET') {
    const l = await ollama.listModels();
    if (l.ollama && llm.backend() === 'ollama') ensureActive(l.models.filter((x) => x.chat).map((x) => x.name)); // chưa chọn / model đã chọn không còn: tự chọn một model có thật
    return json(res, 200, { ...l, pull: ollama.pull, active: activeModel() });
  }
  // Quản lý model trên Ollama (tab Monitor): gỡ khỏi RAM, xóa hẳn. Tải về dùng /api/admin/model/pull.
  if (pathname === '/api/admin/models' && m === 'GET') {
    const l = await ollama.listModels();
    return json(res, 200, { ...l, pull: ollama.pull, active: activeModel(), embedModel: kb.kbConfig.embedModel, mem: memGb() });
  }
  const mm = pathname.match(/^\/api\/admin\/models\/(unload|delete)$/);
  if (mm && m === 'POST') {
    const b = await readJson(req);
    const name = typeof b.model === 'string' ? b.model.trim() : '';
    if (!/^[\w.\-:\/]{1,160}$/.test(name)) return err(res, 400, 'invalid_model', 'Tên model không hợp lệ');
    const same = (x) => x === name || x + ':latest' === name || x === name + ':latest';
    const isEmbed = same(kb.kbConfig.embedModel);
    if (mm[1] === 'unload') return json(res, 200, await ollama.unloadModel(name, { embed: isEmbed || /embed/i.test(name) }));
    if (same(activeModel())) return err(res, 409, 'model_in_use', 'Model này đang trả lời khách. Chọn model khác ở tab Tổng quan trước rồi mới xóa.');
    if (isEmbed) return err(res, 409, 'model_in_use', 'Đây là model vector hóa cho knowledge base và phân loại ý định. Xóa thì các tính năng đó ngừng chạy.');
    if (ollama.pull.state === 'running' && same(ollama.pull.model || '')) return err(res, 409, 'model_pulling', 'Model này đang tải về, đợi tải xong rồi xóa.');
    return json(res, 200, await ollama.deleteModel(name));
  }
  // Bộ phân loại PhoBERT (tab Monitor): liệt kê, tải lên file .tgz từ classifier/train.py, xóa, thử một câu
  if (pathname === '/api/admin/classifiers' && m === 'GET') return json(res, 200, await clf.list());
  const cm = pathname.match(/^\/api\/admin\/classifiers\/([a-z][a-z0-9_-]{1,40})(\/test)?$/);
  if (cm && !cm[2] && m === 'PUT') {
    const tmp = path.join(os.tmpdir(), `clf-upload-${crypto.randomBytes(6).toString('hex')}.tgz`);
    let n = 0;
    try {
      await new Promise((resolve, reject) => {
        const out = fs.createWriteStream(tmp);
        req.on('data', (c) => { n += c.length; if (n > clf.MAX_UPLOAD) { req.destroy(); reject(Object.assign(new Error('File quá lớn (tối đa 400 MB)'), { status: 413, code: 'too_large' })); } else out.write(c); });
        req.on('end', () => out.end(resolve)); req.on('error', reject);
      });
      return json(res, 200, await clf.install(cm[1], tmp));
    } catch (e) { if (e instanceof clf.ClassifierError) return err(res, e.status, e.code, e.message); throw e; }
    finally { fs.rmSync(tmp, { force: true }); }
  }
  if (cm && !cm[2] && m === 'DELETE') {
    const used = flows.list().filter((f) => f.published && f.columns.flat().some((st) => st.type === 'classify' && st.classifier === cm[1]));
    if (used.length) return err(res, 409, 'classifier_in_use', `Đang dùng trong model ${used.map((f) => f.model).join(', ')}. Gỡ xuất bản hoặc đổi bước trước.`);
    try { return json(res, 200, await clf.remove(cm[1])); } catch (e) { if (e instanceof clf.ClassifierError) return err(res, e.status, e.code, e.message); throw e; }
  }
  if (cm && cm[2] && m === 'POST') {
    const b = await readJson(req);
    try { return json(res, 200, await clf.classify(cm[1], String(b.text || '').slice(0, 500))); } catch (e) { if (e instanceof clf.ClassifierError) return err(res, e.status, e.code, e.message); throw e; }
  }
  // Model trả lời khách (Tổng quan): một pipeline đã xuất bản, hoặc gọi thẳng model nền
  // Bộ lọc số tiền ở đầu ra (Tổng quan): off | warn | block
  if (pathname === '/api/admin/money-guard' && m === 'GET') return json(res, 200, { mode: moneyGuard.getMode(), modes: moneyGuard.MODES, fallback: moneyGuard.FALLBACK });
  if (pathname === '/api/admin/money-guard' && m === 'PUT') {
    const b = await readJson(req);
    try { return json(res, 200, { mode: moneyGuard.setMode(String(b.mode || '')) }); } catch (e) { if (e.code === 'invalid_mode') return err(res, 400, e.code, e.message); throw e; }
  }
  if (pathname === '/api/admin/default-model' && m === 'GET') {
    const cur = flows.defaultModel();
    return json(res, 200, { model: cur, active: !!flows.defaultFlow(), options: flows.list().filter((f) => f.published).map(flows.summary), drafts: flows.list().filter((f) => !f.published).length, base: { backend: llm.backend(), model: llm.backend() === 'anthropic' ? config.anthropicModel : activeModel() } });
  }
  if (pathname === '/api/admin/default-model' && m === 'PUT') {
    const b = await readJson(req);
    try { flows.setDefault(b.model || null); } catch (e) { if (e instanceof flows.FlowError) return err(res, 400, e.code, e.message); throw e; }
    pipeline.clearCache();
    return json(res, 200, { model: flows.defaultModel() });
  }
  // Pipeline ghép nhiều model (tab Pipeline): lưu, xóa, chạy thử
  if (pathname === '/api/admin/flows' && m === 'GET') return json(res, 200, { flows: flows.list(), presets: flows.PRESETS, anthropic: !!config.anthropicApiKey, active: activeModel(), classifiers: (await clf.list()).classifiers.map((c) => ({ id: c.id, labels: c.labels, eval: c.meta?.eval ?? null })) });
  if (pathname === '/api/admin/flows' && m === 'PUT') {
    try {
      const b = await readJson(req);
      if (b.published) for (const st of (Array.isArray(b.columns) ? b.columns.flat() : [])) if (st?.type === 'classify' && !clf.labelsOf(String(st.classifier || ''))) return err(res, 400, 'invalid_flow', `Bước ${st.id} dùng bộ phân loại "${st.classifier}" chưa cài trên server (tải lên ở tab Monitor).`);
      return json(res, 200, flows.save(b));
    }
    catch (e) { if (e instanceof flows.FlowError) return err(res, 400, e.code, e.message); throw e; }
  }
  const fd = pathname.match(/^\/api\/admin\/flows\/([\w-]{1,40})$/);
  if (fd && m === 'DELETE') {
    const f = flows.list().find((x) => x.id === fd[1]);
    if (f?.model && f.model === flows.defaultModel()) return err(res, 409, 'default_model', `Pipeline này đang là model trả lời khách (${f.model}). Chọn model khác ở Tổng quan trước khi xóa.`);
    const users = f?.model ? keys.listKeys().filter((k) => k.model === f.model) : [];
    if (users.length) return err(res, 409, 'model_in_use', `Pipeline này đang gán cho khách ${users.map((k) => k.name).join(', ')}. Đổi model của họ ở tab Khách hàng trước khi xóa.`);
    return flows.remove(fd[1]) ? json(res, 200, { ok: true }) : err(res, 404, 'not_found', 'Không có pipeline này');
  }
  if (pathname === '/api/admin/flows/run' && m === 'POST') {
    const b = await readJson(req);
    let flow, inputs;
    try { flow = flows.normalize(b.flow); inputs = flows.checkInputs(b.inputs ?? b.input); }
    catch (e) { if (e instanceof flows.FlowError) return err(res, 400, e.code, e.message); throw e; }
    if (!config.anthropicApiKey && flow.columns.flat().some((x) => x.model === 'anthropic')) return err(res, 400, 'anthropic_no_key', 'Có bước dùng Anthropic nhưng server chưa cài ANTHROPIC_API_KEY.');
    const ac = new AbortController();
    res.on('close', () => ac.abort());
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    const rec = (x) => metrics.record({ keyId: 'pipeline', keyName: 'Pipeline (thử)', domain: flow.model || undefined, ...x });
    const chat = stepChat({ signal: ac.signal, record: rec }), classify = stepClassify({ signal: ac.signal, record: rec });
    for (let i = 0; i < inputs.length && !ac.signal.aborted; i++) {
      send({ type: 'input', index: i, input: inputs[i] });
      const r = await flows.run(flow, inputs[i], { chat, classify, signal: ac.signal, ctx: { head: pipelineHead(flow), system: typeof b.system === 'string' ? b.system.slice(0, 20000) : '' }, onEvent: (e) => send({ ...e, index: i }) });
      send({ type: 'result', index: i, output: r.output, outputStep: r.outputStep, ms: r.ms });
    }
    send({ type: 'end' });
    return res.end();
  }
  if (pathname === '/api/admin/lab' && m === 'GET') return json(res, 200, { ...lab.job, script: lab.SCRIPT });
  if (pathname === '/api/admin/lab' && m === 'POST') { const b = await readJson(req); lab.start(b); return json(res, 202, lab.job); }
  if (pathname === '/api/admin/lab' && m === 'DELETE') { lab.stop(); return json(res, 200, { ok: true }); }
  if (pathname === '/api/admin/cache/clear' && m === 'POST') { pipeline.clearCache(); return json(res, 200, { ok: true }); }
  if (pathname === '/api/admin/keys' && m === 'GET') return json(res, 200, { month: usage.month(), keys: keys.listKeys().map((k) => ({ ...k, usage: usage.get(k.id) })) });
  const rv = pathname.match(/^\/api\/admin\/keys\/([a-f0-9]{6,12})\/reveal$/);
  if (rv && m === 'GET') {
    const key = keys.revealKey(rv[1]);
    return key ? json(res, 200, { key }, { 'cache-control': 'no-store' }) : err(res, 404, 'not_copyable', 'Key này tạo trước khi có tính năng sao chép nên chỉ còn bản băm, không lấy lại được. Hãy tạo key mới.');
  }
  if (pathname === '/api/admin/keys' && m === 'POST') {
    const b = await readJson(req);
    if (b.model && !flows.findPublished(b.model)) return err(res, 400, 'invalid_model', `Không có model đã xuất bản tên ${b.model}`);
    return json(res, 201, { key: keys.createKey(b.name, b.model || null), note: 'Chỉ hiển thị một lần, hãy lưu lại.' });
  }
  const km = pathname.match(/^\/api\/admin\/keys\/([a-f0-9]{6,12})\/model$/);
  if (km && m === 'PUT') {
    const b = await readJson(req);
    if (b.model && !flows.findPublished(b.model)) return err(res, 400, 'invalid_model', `Không có model đã xuất bản tên ${b.model}`);
    if (!keys.setKeyModel(km[1], b.model || null)) return err(res, 404, 'not_found', 'Không có key này');
    pipeline.clearCache();
    return json(res, 200, { model: b.model || null });
  }
  if (pathname === '/api/admin/dumps' && m === 'GET') {
    return json(res, 200, { window_days: kb.kbConfig.windowDays, default_quota: kb.kbConfig.dumpsPerYear, embed: { ...(await kb.embedInfo()), pull: kb.embedPull },
      keys: keys.listKeys().map((k) => ({ id: k.id, name: k.name, prefix: k.prefix, ...kb.quotaOf(k.id), history: kb.historyOf(k.id, 20) })) });
  }
  if (pathname === '/api/admin/embed/pull' && m === 'POST') return json(res, 202, kb.startEmbedPull());
  const dq = pathname.match(/^\/api\/admin\/keys\/([a-f0-9]{6,12})\/dump-quota$/);
  if (dq && m === 'PUT') {
    const key = keys.listKeys().find((k) => k.id === dq[1]);
    if (!key) return err(res, 404, 'not_found', 'Không có key này');
    try { return json(res, 200, kb.setQuota(key.id, (await readJson(req)).quota)); }
    catch (e) { if (e instanceof kb.KbError) return err(res, e.status, e.code, e.message); throw e; }
  }
  // Kiến thức lưu trên platform cho từng khách (khách không có CRM): admin nạp, xóa, thử xem câu hỏi lấy đoạn nào
  const tk = pathname.match(/^\/api\/admin\/keys\/([a-f0-9]{6,12})\/knowledge(?:\/([a-f0-9]{8}))?$/);
  if (tk) {
    const key = keys.listKeys().find((k) => k.id === tk[1]);
    if (!key) return err(res, 404, 'not_found', 'Không có key này');
    try {
      if (!tk[2] && m === 'GET') {
        const q = new URL(req.url, 'http://x').searchParams.get('q');
        return json(res, 200, { ...tkb.list(key.id), ...(q ? { picked: tkb.pick(key.id, q.slice(0, 500)) } : {}) });
      }
      if (!tk[2] && m === 'POST') return json(res, 200, tkb.add(key.id, await readJson(req, 256 * 1024)));
      if (tk[2] && m === 'DELETE') return json(res, 200, tkb.remove(key.id, tk[2]));
    } catch (e) { if (e instanceof tkb.TenantKbError) return err(res, e.status, e.code, e.message); throw e; }
  }
  // Ý định: admin sửa bộ câu mẫu cho từng key, gõ thử, xem log
  if (pathname === '/api/admin/export' && m === 'GET') {
    const q = new URL(req.url, 'http://x').searchParams;
    const data = await exporter.build({ range: q.get('range') || '24h', keyId: q.get('key') || undefined, keyList: keys.listKeys() });
    const name = `thomas-export-${data.meta.key.replace(/[^\w-]/g, '_')}-${data.meta.range}-${data.meta.exportedAt.slice(0, 16).replace(/[-:T]/g, '')}.json`;
    return json(res, 200, data, { 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store' });
  }
  if (pathname === '/api/admin/tenants' && m === 'GET') return json(res, 200, { month: usage.month(), ...tenants.list(keys.listKeys(), new URL(req.url, 'http://x').searchParams.get('range'), usage.get) });
  const ts = pathname.match(/^\/api\/admin\/tenants\/([a-f0-9]{6,12})\/summary$/);
  if (ts && m === 'GET') {
    const key = keys.listKeys().find((k) => k.id === ts[1]);
    if (!key) return err(res, 404, 'not_found', 'Không có key này');
    const set = intent.getSet(key.id);
    return json(res, 200, {
      key: { id: key.id, name: key.name, prefix: key.prefix, created: key.created, copyable: key.copyable, model: key.model || null, modelLive: key.model ? !!flows.findPublished(key.model) : null },
      month: { id: usage.month(), ...usage.get(key.id) },
      kb: kb.quotaOf(key.id), intents: set ? { count: set.intents?.length ?? 0, preset: set.preset ?? null } : null,
      ...tenants.detail(key, new URL(req.url, 'http://x').searchParams.get('range')),
    });
  }
  const tm = pathname.match(/^\/api\/admin\/tenants\/([a-f0-9]{6,12})(?:\/conversations(?:\/([\w.:-]{1,80}))?)?$/);
  if (tm && m === 'GET') {
    const key = keys.listKeys().find((k) => k.id === tm[1]);
    if (!key) return err(res, 404, 'not_found', 'Không có key này');
    if (tm[2]) { const c = tenants.conversation(key, tm[2]); return c ? json(res, 200, c) : err(res, 404, 'not_found', 'Không có hội thoại này (có thể đã quá 30 ngày)'); }
    return json(res, 200, tenants.conversations(key, new URL(req.url, 'http://x').searchParams.get('q') || ''));
  }
  if (pathname === '/api/admin/intents' && m === 'GET') {
    return json(res, 200, { presets: presetList(), keys: keys.listKeys().map((k) => ({ id: k.id, name: k.name, prefix: k.prefix, set: intent.getSet(k.id), stats: intent.statsOf(k.id) })) });
  }
  const im = pathname.match(/^\/api\/admin\/keys\/([a-f0-9]{6,12})\/intents(?:\/(preset|test|log))?$/);
  if (im) {
    const key = keys.listKeys().find((k) => k.id === im[1]);
    if (!key) return err(res, 404, 'not_found', 'Không có key này');
    try {
      if (!im[2] && m === 'GET') return json(res, 200, { set: intent.getSet(key.id), stats: intent.statsOf(key.id) });
      if (!im[2] && m === 'PUT') return json(res, 200, await intent.putSet(key.id, await readJson(req, 256 * 1024)));
      if (!im[2] && m === 'DELETE') { intent.deleteSet(key.id); return json(res, 200, { ok: true }); }
      if (im[2] === 'preset' && m === 'POST') return json(res, 200, await intent.applyPreset(key.id, (await readJson(req)).preset));
      if (im[2] === 'test' && m === 'POST') return json(res, 200, await intent.classify(key, { ...(await readJson(req)), log: false }));
      if (im[2] === 'log' && m === 'GET') { const q = new URL(req.url, 'http://x').searchParams; return json(res, 200, { log: intent.logOf(key.id, q.get('level') || undefined) }); }
    } catch (e) {
      if (e instanceof intent.IntentError || e instanceof kb.KbError) return err(res, e.status, e.code, e.message);
      throw e;
    }
  }
  const del = pathname.match(/^\/api\/admin\/keys\/([a-f0-9]{6,12})$/);
  if (del && m === 'DELETE') { if (!keys.revokeKey(del[1])) return err(res, 404, 'not_found', 'Không có key này'); turns.deleteKey(del[1]); tkb.deleteKey(del[1]); return json(res, 200, { ok: true }); } // thu hồi key thì xóa luôn nội dung chat đã lưu
  return err(res, 404, 'not_found', 'Không tìm thấy');
}

// ---------- server ----------
const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  try {
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
    if (req.method === 'GET' && serveStatic(req, res, pathname)) return;
    if (pathname === '/api/login' && req.method === 'POST') {
      const b = await readJson(req);
      const r = auth.login(ip(req), b.username, b.password);
      if (r.error === 'locked') return err(res, 429, 'locked', `Sai quá nhiều lần. Thử lại sau ${r.minutes} phút.`);
      if (r.error) return err(res, 401, 'invalid', 'Sai username hoặc password');
      return json(res, 200, { ok: true }, { 'set-cookie': auth.cookie(r.sid, secure(req)) });
    }
    if (pathname === '/api/logout' && req.method === 'POST') {
      auth.logout(auth.sessionId(req));
      return json(res, 200, { ok: true }, { 'set-cookie': auth.cookie('', secure(req)) });
    }
    if (pathname === '/api/health') { const ready = llm.backend() === 'anthropic' ? llm.anthropicInfo().ready : (await ollama.modelInfo()).installed; return json(res, 200, { ok: true, version: VERSION, model: activeModel(), ready }, CORS); }
    if (pathname === '/v1/models' && req.method === 'GET') {
      if (!isAdmin(req) && !keys.verifyKey(bearer(req))) return err(res, 401, 'invalid_api_key', 'API key không hợp lệ', CORS);
      return json(res, 200, { object: 'list', data: [...domainList().map((d) => ({ id: d.id, object: 'model', owned_by: 'thomas', label: d.label, description: d.description })), ...flows.publishedList(), { id: activeModel(), object: 'model', owned_by: 'thomas' }] }, CORS);
    }
    if (pathname === '/v1/model' && req.method === 'GET') {
      // Hệ thống khách hỏi: key này đang được model (pipeline) nào trả lời, do ai quản lý, gồm những bước nào
      const k = keys.verifyKey(bearer(req));
      if (!k) return err(res, 401, 'invalid_api_key', 'API key không hợp lệ. Gửi header `Authorization: Bearer <key>`.', CORS);
      return json(res, 200, modelInfoOf(k), CORS);
    }
    if (pathname === '/v1/chat/completions' && req.method === 'POST') return await chatCompletions(req, res);
    if (pathname.startsWith('/v1/knowledge/')) return await knowledge(req, res, pathname);
    if (pathname === '/v1/intent' || pathname === '/v1/intent/set') return await intentApi(req, res, pathname);
    if (pathname === '/v1/turns' && req.method === 'POST') {
      const k = keys.verifyKey(bearer(req));
      if (!k) return err(res, 401, 'invalid_api_key', 'API key không hợp lệ. Gửi header `Authorization: Bearer <key>`.', CORS);
      const wait = rateLimit('turns:' + k.id, config.rateLimitPerMin * CHEAP);
      if (wait) return err(res, 429, 'rate_limited', `Vượt ${config.rateLimitPerMin * CHEAP} request/phút. Thử lại sau ${wait}s.`, { ...CORS, 'retry-after': String(wait) });
      try { return json(res, 200, turns.record(k, await readJson(req, 64 * 1024)), CORS); }
      catch (e) { if (e instanceof turns.TurnError) return err(res, e.status, e.code, e.message, CORS); throw e; }
    }
    if (pathname.startsWith('/api/admin/')) return await admin(req, res, pathname);
    err(res, 404, 'not_found', 'Không tìm thấy');
  } catch (e) {
    if (res.headersSent) return res.end();
    const status = e.status || 500;
    if (status === 500) console.error(e);
    err(res, status, e.code || 'internal', status === 500 ? 'Lỗi server' : e.message, CORS);
  }
});

server.listen(config.port, process.env.HOST || '0.0.0.0', () => {
  console.log(`Thomas platform  → http://localhost:${config.port}/platform`);
  console.log(llm.backend() === "anthropic" ? `Model: Anthropic ${config.anthropicModel}` : `Model: ${activeModel()}  |  Ollama: ${config.ollamaUrl}`);
  console.log(auth.isConfigured() ? 'Đăng nhập /platform: đã cấu hình tài khoản.' : '⚠ Chưa có tài khoản — chạy: npm run admin:set (trang /platform sẽ không đăng nhập được)');
});
