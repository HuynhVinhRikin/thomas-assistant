import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Ollama giả: trả timing như Ollama thật
const mock = http.createServer(async (req, res) => {
  for await (const _ of req);
  if (req.url === '/api/chat') {
    res.write(JSON.stringify({ message: { content: 'ok ' } }) + '\n');
    return res.end(JSON.stringify({ done: true, prompt_eval_count: 1000, eval_count: 50, load_duration: 2e9, prompt_eval_duration: 2e9, eval_duration: 5e9 }) + '\n');
  }
  if (req.url === '/api/ps') return res.end(JSON.stringify({ models: [{ name: 'qwen3:0.6b', size: 500, size_vram: 0, context_length: 8192 }] }));
  res.statusCode = 404; res.end('{}');
});
let bench;
before(async () => {
  await new Promise((r) => mock.listen(0, r));
  process.env.OLLAMA_URL = `http://127.0.0.1:${mock.address().port}`;
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-'));
  bench = await import('../lib/bench.js');
});
after(() => mock.close());

test('benchmark local: đo 3 ca x (lạnh, ấm), có tốc độ đọc prompt/sinh chữ và nhận ra CPU', async () => {
  bench.start('ollama');
  assert.throws(() => bench.start('ollama'), /Đang có một lượt đo/);
  for (let i = 0; i < 100 && bench.job.status === 'running'; i++) await new Promise((r) => setTimeout(r, 50));
  const j = bench.job;
  assert.equal(j.status, 'done');
  assert.equal(j.rows.length, 6);
  assert.deepEqual(j.rows.map((r) => r.kind), ['lạnh', 'ấm', 'lạnh', 'ấm', 'lạnh', 'ấm']);
  assert.equal(j.rows[0].prefillTps, 500);  // 1000 token / 2 giây
  assert.equal(j.rows[0].decodeTps, 10);    // 50 token / 5 giây
  assert.equal(j.env.processor.processor, 'CPU');
});
test('backend sai bị từ chối', () => assert.throws(() => bench.start('abc'), /ollama hoặc anthropic/));
