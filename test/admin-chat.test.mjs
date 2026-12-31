import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const mock = http.createServer(async (req, res) => {
  for await (const _ of req);
  if (req.url === '/api/chat') {
    res.write(JSON.stringify({ message: { content: 'xin ' } }) + '\n');
    res.write(JSON.stringify({ message: { content: 'chào' } }) + '\n');
    return res.end(JSON.stringify({ done: true, done_reason: 'length', prompt_eval_count: 20, eval_count: 50, load_duration: 0, prompt_eval_duration: 1e8, eval_duration: 5e9 }) + '\n');
  }
  res.statusCode = 404; res.end('{}');
});
let srv, base;
before(async () => {
  await new Promise((r) => mock.listen(0, r));
  const port = 20000 + Math.floor(Math.random() * 20000); base = `http://127.0.0.1:${port}`;
  srv = spawn('node', ['server.js'], { env: { ...process.env, PORT: String(port), ADMIN_TOKEN: 'tok', OLLAMA_URL: `http://127.0.0.1:${mock.address().port}`, DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'ac-')) }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { await fetch(base + '/api/admin/status'); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
});
after(() => { srv.kill(); mock.close(); });

const post = (body, auth = true) => fetch(base + '/api/admin/chat', { method: 'POST', headers: { 'content-type': 'application/json', ...(auth ? { authorization: 'Bearer tok' } : {}) }, body: JSON.stringify(body) });

test('chat thử: stream chữ về, cuối có số đo tốc độ, không cần API key', async () => {
  const r = await post({ backend: 'ollama', messages: [{ role: 'user', content: 'xin chào' }] });
  assert.equal(r.status, 200);
  const evs = (await r.text()).split('\n\n').filter(Boolean).map((l) => JSON.parse(l.replace(/^data: /, '')));
  assert.equal(evs.filter((e) => e.delta).map((e) => e.delta).join(''), 'xin chào');
  const d = evs.find((e) => e.done).done;
  assert.equal(d.tps, 10);            // 50 token / 5 giây do Ollama báo
  assert.equal(d.completionTokens, 50);
  assert.equal(d.truncated, true);
  assert.match(d.model, /^ollama:/);
  assert.ok(d.ttfbMs != null && d.ms >= d.ttfbMs);
});
test('chưa đăng nhập thì 401; message cuối không phải user thì 400', async () => {
  assert.equal((await post({ messages: [{ role: 'user', content: 'a' }] }, false)).status, 401);
  assert.equal((await post({ messages: [{ role: 'assistant', content: 'a' }] })).status, 400);
});
test('lượt chat thử được ghi vào phân tích (key admin)', async () => {
  const a = await (await fetch(base + '/api/admin/analytics?range=1h', { headers: { authorization: 'Bearer tok' } })).json();
  assert.ok(a.models.some((m) => m.model.startsWith('ollama:') && m.requests >= 1));
});
