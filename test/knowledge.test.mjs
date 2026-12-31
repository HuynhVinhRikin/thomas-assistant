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
const DIM = 8;
const vecOf = (t) => { const h = crypto.createHash('sha256').update(t).digest(); return Array.from({ length: DIM }, (_, i) => h[i] / 255 - 0.5); };

let embedCalls = 0, modelMissing = false;
const mock = http.createServer(async (req, res) => {
  const parts = []; for await (const c of req) parts.push(c);
  if (req.url === '/api/embed') {
    if (modelMissing) { res.writeHead(404); return res.end('{"error":"model not found"}'); }
    embedCalls++;
    const body = JSON.parse(Buffer.concat(parts).toString());
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ embeddings: body.input.map(vecOf) }));
  }
  res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"models":[]}');
});

let proc, base, dataDir;
const ADMIN = 'adm_test_token';
const call = async (method, p, { key, body, admin } = {}) => {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(admin ? { authorization: 'Bearer ' + ADMIN } : key ? { authorization: 'Bearer ' + key } : {}) }, body: body && JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => ({})), headers: r.headers };
};
const newKey = async (name) => (await call('POST', '/api/admin/keys', { admin: true, body: { name } })).json.key;

before(async () => {
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'thomas-kb-'));
  const port = 30000 + Math.floor(Math.random() * 20000);
  base = `http://127.0.0.1:${port}`;
  proc = spawn('node', ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, ADMIN_TOKEN: ADMIN, OLLAMA_URL: `http://127.0.0.1:${mock.address().port}`, RATE_LIMIT_PER_MIN: '1000', EMBED_MODEL: 'tên-model-bí-mật:1b' }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(base + '/api/health')).ok) return; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  throw new Error('server không lên');
});
after(async () => {
  if (proc && proc.exitCode === null) { const done = new Promise((r) => proc.once('exit', r)); proc.kill(); await done; } // đợi server ghi nốt rồi mới xóa thư mục
  mock.close();
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
});

const DOCS = [{ id: 'gioi-thieu', text: 'Homestay có 4 phòng nhìn ra biển.\n\nGiờ nhận phòng 14:00, trả phòng 12:00.\n\nCho phép mang thú cưng nhỏ, phụ thu 100.000đ.' }];

test('KB-01 cần API key; admin không phải key thì dump bằng key', async () => {
  assert.equal((await call('POST', '/v1/knowledge/dump', { body: { documents: DOCS } })).status, 401);
  assert.equal((await call('POST', '/v1/knowledge/dump', { key: 'th_sai', body: { documents: DOCS } })).status, 401);
});

test('KB-02 dump trả gói vector, không lộ tên model, trừ 1 lượt hạn mức, platform không lưu nội dung', async () => {
  const key = await newKey('chu-a');
  const r = await call('POST', '/v1/knowledge/dump', { key, body: { documents: DOCS } });
  assert.equal(r.status, 200);
  const pkg = r.json;
  assert.equal(pkg.format, 'thomas-kb/1'); assert.equal(pkg.dim, DIM); assert.ok(pkg.count >= 1); assert.match(pkg.index_id, /^ix_/);
  assert.equal(pkg.quota.limit, 10); assert.equal(pkg.quota.remaining, 9);
  assert.doesNotMatch(JSON.stringify(pkg), /bí-mật|qwen|ollama/i, 'gói không được lộ tên model');
  assert.equal(pkg.chunks[0].v.length > 0 && Buffer.from(pkg.chunks[0].v, 'base64').length, DIM);
  assert.equal(pkg.chunks.map((c) => c.text).join('\n').includes('thú cưng'), true);
  const disk = fs.readFileSync(path.join(dataDir, 'dumps.json'), 'utf8');
  assert.doesNotMatch(disk, /thú cưng|Giờ nhận phòng/, 'lịch sử dump không chứa nội dung của khách');
});

test('KB-03 query-vector: câu trùng đoạn thì khớp đoạn đó; gói của key khác bị từ chối', async () => {
  const a = await newKey('chu-b'), b = await newKey('chu-c');
  const pkg = (await call('POST', '/v1/knowledge/dump', { key: a, body: { documents: DOCS } })).json;
  const target = pkg.chunks.find((c) => c.text.includes('thú cưng'));
  const q = await call('POST', '/v1/knowledge/query-vector', { key: a, body: { index_id: pkg.index_id, text: target.text } });
  assert.equal(q.status, 200); assert.equal(q.json.dim, DIM); assert.equal(q.json.ix, pkg.ix);
  const dec = (c) => { const buf = Buffer.from(c.v, 'base64'); const x = Array.from({ length: buf.length }, (_, i) => buf.readInt8(i) * c.s / 127); const n = Math.hypot(...x); return x.map((y) => y / n); };
  const qv = dec(q.json);
  const best = pkg.chunks.map((c) => ({ c, s: dec(c).reduce((acc, y, i) => acc + y * qv[i], 0) })).sort((p, q2) => q2.s - p.s)[0];
  assert.equal(best.c.id, target.id); assert.ok(best.s > 0.98);
  assert.equal((await call('POST', '/v1/knowledge/query-vector', { key: b, body: { index_id: pkg.index_id, text: 'x' } })).status, 404);
  assert.equal((await call('POST', '/v1/knowledge/query-vector', { key: a, body: { index_id: pkg.index_id, text: 'x'.repeat(301) } })).status, 413);
  assert.equal((await call('POST', '/v1/knowledge/query-vector', { key: a, body: { index_id: 'ix_khong_co', text: 'x' } })).status, 404);
});

test('KB-04 hạn mức: hết lượt thì 429 kèm "liên hệ admin"; lần lỗi không tốn lượt; admin nâng hạn mức thì dump tiếp', async () => {
  const key = await newKey('chu-d');
  const id = (await call('GET', '/api/admin/keys', { admin: true })).json.keys.find((k) => k.name === 'chu-d').id;
  assert.equal((await call('PUT', `/api/admin/keys/${id}/dump-quota`, { admin: true, body: { quota: 2 } })).json.limit, 2);
  assert.equal((await call('POST', '/v1/knowledge/dump', { key, body: { documents: [] } })).status, 400);
  modelMissing = true;
  assert.equal((await call('POST', '/v1/knowledge/dump', { key, body: { documents: DOCS } })).status, 503);
  modelMissing = false;
  assert.equal((await call('GET', '/v1/knowledge/quota', { key })).json.quota.remaining, 2, 'lần lỗi không tính');
  assert.equal((await call('POST', '/v1/knowledge/dump', { key, body: { documents: DOCS } })).status, 200);
  assert.equal((await call('POST', '/v1/knowledge/dump', { key, body: { documents: DOCS } })).status, 200);
  const over = await call('POST', '/v1/knowledge/dump', { key, body: { documents: DOCS } });
  assert.equal(over.status, 429); assert.equal(over.json.error.code, 'dump_quota_exceeded'); assert.match(over.json.error.message, /liên hệ admin/i);
  assert.equal(over.json.error.quota.remaining, 0); assert.ok(over.json.error.quota.nextFreeAt);
  assert.equal((await call('PUT', `/api/admin/keys/${id}/dump-quota`, { admin: true, body: { quota: 3 } })).json.remaining, 1);
  assert.equal((await call('POST', '/v1/knowledge/dump', { key, body: { documents: DOCS } })).status, 200);
  assert.equal((await call('PUT', `/api/admin/keys/${id}/dump-quota`, { admin: true, body: { quota: -1 } })).status, 400);
});

test('KB-05 trang admin: thấy hạn mức + lịch sử từng key (không có nội dung), chỉ admin mới xem được', async () => {
  assert.equal((await call('GET', '/api/admin/dumps')).status, 401);
  const r = (await call('GET', '/api/admin/dumps', { admin: true })).json;
  assert.equal(r.default_quota, 10); assert.equal(r.window_days, 365); assert.equal(r.embed.model, 'tên-model-bí-mật:1b');
  const d = r.keys.find((k) => k.name === 'chu-d');
  assert.equal(d.limit, 3); assert.equal(d.used, 3); assert.equal(d.history.length, 3); assert.ok(d.history[0].chunks >= 1);
  assert.doesNotMatch(JSON.stringify(r), /thú cưng/);
});

test('KB-06 dung lượng và số tài liệu bị giới hạn', async () => {
  const key = await newKey('chu-e');
  assert.equal((await call('POST', '/v1/knowledge/dump', { key, body: { documents: Array.from({ length: 51 }, (_, i) => ({ id: 'd' + i, text: 'a' })) } })).status, 413);
  const big = { documents: [{ id: 'x', text: 'chữ '.repeat(150_000) }] };
  assert.equal((await call('POST', '/v1/knowledge/dump', { key, body: big })).status, 413);
});
