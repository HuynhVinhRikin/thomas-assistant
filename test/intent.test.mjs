import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Vector giả theo túi từ: câu nhiều từ chung thì giống nhau, đủ để kiểm cách chấm điểm mà không cần model thật
const DIM = 64;
const fold = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').toLowerCase();
const vecOf = (t) => { const v = Array(DIM).fill(0); for (const w of fold(t).split(/[^a-z0-9]+/).filter(Boolean)) v[crypto.createHash('md5').update(w).digest()[0] % DIM] += 1; return v; };

let embedCalls = 0, lastEmbed = null;
const mock = http.createServer(async (req, res) => {
  const parts = []; for await (const c of req) parts.push(c);
  if (req.url === '/api/embed') {
    embedCalls++;
    const body = JSON.parse(Buffer.concat(parts).toString()); lastEmbed = body;
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ embeddings: body.input.map(vecOf) }));
  }
  res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"models":[]}');
});

let proc, base, dataDir;
const ADMIN = 'adm_test_token';
const call = async (method, p, { key, body, admin } = {}) => {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(admin ? { authorization: 'Bearer ' + ADMIN } : key ? { authorization: 'Bearer ' + key } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => ({})) };
};
const newKey = async (name) => (await call('POST', '/api/admin/keys', { admin: true, body: { name } })).json.key;
const keyId = async (name) => (await call('GET', '/api/admin/keys', { admin: true })).json.keys.find((k) => k.name === name).id;

before(async () => {
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'thomas-intent-'));
  const port = 30000 + Math.floor(Math.random() * 20000);
  base = `http://127.0.0.1:${port}`;
  proc = spawn('node', ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, ADMIN_TOKEN: ADMIN, OLLAMA_URL: `http://127.0.0.1:${mock.address().port}`, RATE_LIMIT_PER_MIN: '1000' }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(base + '/api/health')).ok) return; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  throw new Error('server không lên');
});
after(async () => {
  if (proc && proc.exitCode === null) { const done = new Promise((r) => proc.once('exit', r)); proc.kill(); await done; }
  mock.close();
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
});

const SET = {
  thresholds: { high: 0.8, mid: 0.5 },
  intents: [
    { id: 'tra_don', label: 'Tra đơn', examples: ['xem lại đơn đặt phòng của mình', 'kiểm tra booking giúp mình'] },
    { id: 'huy_don', label: 'Hủy đơn', examples: ['hủy đơn đặt phòng giúp mình', 'mình muốn hủy booking'] },
    { id: 'hoi_gia', label: 'Hỏi giá', examples: ['giá phòng bao nhiêu một đêm'] },
  ],
};

test('INT-01 cần API key; key chưa có bộ ý định thì báo 404 rõ ràng', async () => {
  assert.equal((await call('POST', '/v1/intent', { body: { text: 'xin chào' } })).status, 401);
  const key = await newKey('chua-co');
  const r = await call('POST', '/v1/intent', { key, body: { text: 'xem lại đơn' } });
  assert.equal(r.status, 404); assert.equal(r.json.error.code, 'intent_set_not_found');
});

test('INT-02 lưu bộ ý định qua API, câu trùng câu mẫu ra high, câu gần ra đúng ý, câu lạ ra low', async () => {
  const key = await newKey('here');
  const put = await call('PUT', '/v1/intent/set', { key, body: SET });
  assert.equal(put.status, 200); assert.equal(put.json.ready, true); assert.equal(put.json.intents.length, 3);
  const exact = await call('POST', '/v1/intent', { key, body: { text: 'xem lại đơn đặt phòng của mình' } });
  assert.equal(exact.json.intent, 'tra_don'); assert.equal(exact.json.level, 'high'); assert.equal(exact.json.score, 1);
  const near = await call('POST', '/v1/intent', { key, body: { text: 'kiểm tra booking của mình với' } });
  assert.equal(near.json.top[0].intent, 'tra_don'); assert.ok(['high', 'mid'].includes(near.json.level));
  const far = await call('POST', '/v1/intent', { key, body: { text: 'thời tiết Vũng Tàu hôm nay' } });
  assert.equal(far.json.level, 'low'); assert.equal(far.json.intent, null);
  assert.equal(far.json.top.length, 3);
});

test('INT-03 mỗi key một bộ riêng: key khác không thấy bộ ý định của nhau', async () => {
  const a = await newKey('a-rieng'), b = await newKey('b-rieng');
  await call('PUT', '/v1/intent/set', { key: a, body: SET });
  assert.equal((await call('GET', '/v1/intent/set', { key: b })).status, 404);
  assert.equal((await call('POST', '/v1/intent', { key: b, body: { text: 'hủy đơn' } })).status, 404);
});

test('INT-04 bộ ý định sai bị từ chối: trùng id, thiếu câu mẫu, ngưỡng sai', async () => {
  const key = await newKey('sai');
  const dup = await call('PUT', '/v1/intent/set', { key, body: { intents: [{ id: 'a', examples: ['x'] }, { id: 'a', examples: ['y'] }] } });
  assert.equal(dup.status, 400); assert.equal(dup.json.error.code, 'duplicate_intent');
  assert.equal((await call('PUT', '/v1/intent/set', { key, body: { intents: [{ id: 'a', examples: [] }] } })).json.error.code, 'no_examples');
  assert.equal((await call('PUT', '/v1/intent/set', { key, body: { intents: [{ id: 'a', examples: ['x'] }], thresholds: { high: 0.5, mid: 0.7 } } })).json.error.code, 'invalid_thresholds');
});

test('INT-05 admin: chọn bộ mẫu homestay, gõ thử không ghi log, log che số điện thoại', async () => {
  const key = await newKey('preset-here');
  const id = await keyId('preset-here');
  const p = await call('POST', `/api/admin/keys/${id}/intents/preset`, { admin: true, body: { preset: 'homestay' } });
  assert.equal(p.status, 200); assert.ok(p.json.intents.some((i) => i.id === 'huy_don')); assert.equal(p.json.preset, 'homestay');
  const t = await call('POST', `/api/admin/keys/${id}/intents/test`, { admin: true, body: { text: 'mình muốn hủy phòng đã đặt' } });
  assert.equal(t.json.intent, 'huy_don');
  await call('POST', '/v1/intent', { key, body: { text: 'tra đơn giúp mình, số 0912 345 678' } });
  const log = (await call('GET', `/api/admin/keys/${id}/intents/log`, { admin: true })).json.log;
  assert.equal(log.length, 1, 'gõ thử ở admin không vào log');
  assert.match(log[0].text, /\[sđt\]/); assert.doesNotMatch(log[0].text, /0912/);
  const list = (await call('GET', '/api/admin/intents', { admin: true })).json;
  assert.ok(list.presets.some((x) => x.id === 'homestay'));
  assert.equal(list.keys.find((k) => k.id === id).stats.total, 1);
});

test('INT-06 vector câu mẫu tính một lần lúc lưu, mỗi lần chấm chỉ vector hóa câu khách', async () => {
  const key = await newKey('dem-goi');
  await call('PUT', '/v1/intent/set', { key, body: SET });
  const before = embedCalls;
  await call('POST', '/v1/intent', { key, body: { text: 'giá phòng bao nhiêu' } });
  await call('POST', '/v1/intent', { key, body: { text: 'hủy booking' } });
  assert.equal(embedCalls - before, 2);
  const disk = fs.readFileSync(path.join(dataDir, 'intents.json'), 'utf8');
  assert.doesNotMatch(JSON.stringify((await call('GET', '/v1/intent/set', { key })).json), /qwen|embedding/i, 'API không lộ tên model');
  assert.ok(disk.length > 0);
});

test('INT-07 câu đệm: theo ý định, mặc định khi không chắc, thời gian chờ theo key', async () => {
  const key = await newKey('cau-dem');
  const set = { ...SET, fillerAfterMs: 3000, defaultFiller: 'Dạ đợi em chút ạ.', intents: SET.intents.map((i) => (i.id === 'tra_don' ? { ...i, filler: 'Dạ em đang tìm đơn ạ.' } : i)) };
  assert.equal((await call('PUT', '/v1/intent/set', { key, body: set })).status, 200);
  const a = (await call('POST', '/v1/intent', { key, body: { text: 'xem lại đơn đặt phòng của mình' } })).json;
  assert.equal(a.filler, 'Dạ em đang tìm đơn ạ.'); assert.equal(a.filler_after_ms, 3000);
  const b = (await call('POST', '/v1/intent', { key, body: { text: 'thời tiết sao mai trời mưa không' } })).json;
  assert.equal(b.level, 'low'); assert.equal(b.filler, 'Dạ đợi em chút ạ.');
  assert.equal((await call('PUT', '/v1/intent/set', { key, body: { ...set, fillerAfterMs: 200 } })).json.error.code, 'invalid_filler_delay');
});

test('INT-08 model theo domain: thomas-homestay có trong /v1/models, tự gắn bộ ý định, tên lạ báo 404', async () => {
  const key = await newKey('domain-here');
  const models = (await call('GET', '/v1/models', { key })).json.data.map((m) => m.id);
  assert.ok(models.includes('thomas-homestay'));
  const no = await call('POST', '/v1/intent', { key, body: { text: 'mình muốn hủy phòng đã đặt' } });
  assert.equal(no.status, 404, 'không gửi model thì như cũ: chưa có bộ ý định');
  const r = await call('POST', '/v1/intent', { key, body: { text: 'mình muốn hủy phòng đã đặt', model: 'thomas-homestay' } });
  assert.equal(r.status, 200); assert.equal(r.json.intent, 'huy_don'); assert.ok(r.json.filler);
  assert.equal((await call('GET', '/v1/intent/set', { key })).json.preset, 'homestay');
  const bad = await call('POST', '/v1/intent', { key, body: { text: 'hi', model: 'thomas-spa' } });
  assert.equal(bad.status, 404); assert.equal(bad.json.error.code, 'model_not_found');
  const c = await call('POST', '/v1/chat/completions', { key, body: { model: 'thomas-khong-co', messages: [{ role: 'user', content: 'hi' }] } });
  assert.equal(c.status, 404); assert.equal(c.json.error.code, 'model_not_found');
});

test('INT-09 gọi model vector kèm keep_alive (mặc định 24h) để Ollama không tắt nó sau 5 phút', async () => {
  const key = await newKey('keep-alive');
  await call('PUT', '/v1/intent/set', { key, body: SET });
  await call('POST', '/v1/intent', { key, body: { text: 'giá phòng bao nhiêu' } });
  assert.equal(lastEmbed.keep_alive, '24h');
});

test('TEN-01 /v1/turns lưu lượt chat (che SĐT), trang tenant nối lượt với request qua mã hội thoại', async () => {
  const key = await newKey('tenant-here');
  const id = await keyId('tenant-here');
  await call('PUT', '/v1/intent/set', { key, body: SET });
  const r = await fetch(base + '/v1/intent', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key, 'x-thomas-conversation': 'conv-1', 'x-thomas-turn': '7' }, body: JSON.stringify({ text: 'hủy booking' }) });
  assert.equal(r.status, 200);
  const bad = await call('POST', '/v1/turns', { key, body: { conversation_id: 'x y', turn_id: '1', question: 'a' } });
  assert.equal(bad.status, 400);
  const ok = await call('POST', '/v1/turns', { key, body: { conversation_id: 'conv-1', turn_id: '7', question: 'hủy đơn giúp mình, sđt 0912 345 678', reply: 'Dạ em tìm đơn ạ.', source: 'cancel', ms: 820, admin_url: 'https://chat.example/admin.html#ai:chats', info: '2 khách · 15/01/2027 → 17/01/2027 · Bãi Dứa · SĐT 0912345678' } });
  assert.equal(ok.status, 200);
  assert.equal((await call('POST', '/v1/turns', { body: { conversation_id: 'c', turn_id: '1', question: 'a' } })).status, 401);

  const list = (await call('GET', '/api/admin/tenants?range=24h', { admin: true })).json;
  const t = list.tenants.find((x) => x.id === id);
  assert.equal(t.conversations, 1); assert.equal(t.turns, 1); assert.ok(t.requests >= 1);
  const convs = (await call('GET', `/api/admin/tenants/${id}/conversations`, { admin: true })).json;
  assert.equal(convs.conversations[0].id, 'conv-1'); assert.equal(convs.conversations[0].requests, 1);
  assert.equal((await call('GET', `/api/admin/tenants/${id}/conversations?q=không-có`, { admin: true })).json.conversations.length, 0);
  const c = (await call('GET', `/api/admin/tenants/${id}/conversations/conv-1`, { admin: true })).json;
  assert.equal(c.link, 'https://chat.example/admin.html#ai:chats');
  assert.match(c.turns[0].question, /\[sđt\]/); assert.doesNotMatch(c.turns[0].question, /0912/);
  assert.equal(c.turns[0].requests.length, 1); assert.equal(c.turns[0].requests[0].stage, 'intent');
  assert.match(c.info, /2 khách · 15\/01\/2027 → 17\/01\/2027 · Bãi Dứa/); assert.doesNotMatch(c.info, /0912/, 'thông tin khách cũng che SĐT'); assert.equal(c.turns[0].info, c.info);
  assert.equal((await call('GET', '/api/admin/tenants/' + id + '/conversations/conv-1')).status, 401, 'cần quyền admin');

  assert.equal((await call('DELETE', '/api/admin/keys/' + id, { admin: true })).status, 200);
  assert.equal((await call('GET', `/api/admin/tenants/${id}/conversations/conv-1`, { admin: true })).status, 404, 'thu hồi key thì xóa luôn nội dung chat');
});

test('EXP-01 xuất dữ liệu phân tích: cấu hình, tóm tắt, request có mã hội thoại, lượt chat, log ý định; không lộ API key', async () => {
  const key = await newKey('export-here');
  const id = await keyId('export-here');
  await call('PUT', '/v1/intent/set', { key, body: SET });
  await fetch(base + '/v1/intent', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key, 'x-thomas-conversation': 'cx', 'x-thomas-turn': '1' }, body: JSON.stringify({ text: 'hủy booking, sđt 0912345678' }) });
  await call('POST', '/v1/turns', { key, body: { conversation_id: 'cx', turn_id: '1', question: 'hủy booking, sđt 0912345678', reply: 'Dạ em tìm đơn ạ.', source: 'cancel', ms: 300, info: '2 khách · có SĐT' } });
  const r = await fetch(base + `/api/admin/export?range=24h&key=${id}`, { headers: { authorization: 'Bearer ' + ADMIN } });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-disposition') ?? '', /attachment; filename="thomas-export-export-here-24h-\d+\.json"/);
  const text = await r.text(); const j = JSON.parse(text);
  assert.ok(j.system.cpu.cores >= 1); assert.ok(j.system.tuning); assert.ok(j.meta.legend.decodeTps);
  assert.equal(j.meta.key, 'export-here'); assert.ok(j.requests.every((x) => x.key === 'export-here'));
  assert.ok(j.requests.some((x) => x.stage === 'intent' && x.conv === 'cx' && x.turn === '1'));
  assert.ok(j.summary.stages.intent.n >= 1);
  assert.equal(j.turns.length, 1); assert.equal(j.turns[0].info, '2 khách · có SĐT'); assert.doesNotMatch(j.turns[0].question, /0912/);
  assert.equal(j.intents[0].key, 'export-here'); assert.ok(j.intents[0].log.length >= 1); assert.doesNotMatch(JSON.stringify(j.intents), /0912/);
  assert.ok(!text.includes(key), 'không chứa API key'); assert.ok(!text.includes(ADMIN), 'không chứa admin token');
  assert.equal((await fetch(base + '/api/admin/export')).status, 401);
});
