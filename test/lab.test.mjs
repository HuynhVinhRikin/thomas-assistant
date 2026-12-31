import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Ollama giả có 2 model, model "slow" chậm hơn; ghi lại model nào được gọi và số message mỗi lượt
const calls = [];
const mock = http.createServer(async (req, res) => {
  let body = ''; for await (const c of req) body += c;
  if (req.url === '/api/chat') {
    const b = JSON.parse(body); calls.push({ model: b.model, n: b.messages.length, o: b.options, ka: b.keep_alive });
    await new Promise((r) => setTimeout(r, b.model === 'slow:1b' ? 80 : 2));
    res.write(JSON.stringify({ message: { content: 'xin chào ' } }) + '\n');
    return res.end(JSON.stringify({ done: true, prompt_eval_count: 100, eval_count: 20, load_duration: 1e6, prompt_eval_duration: 1e7, eval_duration: b.model === 'slow:1b' ? 4e9 : 1e9 }) + '\n');
  }
  if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'slow:1b', size: 2e9, details: { parameter_size: '1B', quantization_level: 'Q4' } }, { name: 'fast:0.6b', size: 5e8, details: { parameter_size: '0.6B', quantization_level: 'Q8' } }] }));
  if (req.url === '/api/ps') return res.end(JSON.stringify({ models: [{ name: 'fast:0.6b', size: 5e8, size_vram: 0 }] }));
  res.statusCode = 404; res.end('{}');
});
let lab, oll;
before(async () => {
  await new Promise((r) => mock.listen(0, r));
  process.env.OLLAMA_URL = `http://127.0.0.1:${mock.address().port}`;
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-'));
  lab = await import('../lib/lab.js'); oll = await import('../lib/ollama.js');
});
after(() => mock.close());
const wait = async () => { for (let i = 0; i < 500 && lab.job.status === 'running'; i++) await new Promise((r) => setTimeout(r, 20)); };

test('liệt kê model trên máy, sắp từ nhẹ tới nặng, biết model nào đang nạp', async () => {
  const j = await oll.listModels();
  assert.deepEqual(j.models.map((m) => m.name), ['fast:0.6b', 'slow:1b']);
  assert.equal(j.models[0].loaded, true); assert.equal(j.models[0].processor, 'CPU'); assert.equal(j.models[1].loaded, false);
});
test('lab chạy tuần tự từng model, đủ số lượt, hội thoại tích lũy, và so được tốc độ', async () => {
  lab.start({ models: ['slow:1b', 'fast:0.6b'], turns: 4, maxTokens: 50 });
  assert.throws(() => lab.start({ models: ['fast:0.6b'] }), /Đang có một lượt lab/);
  await wait();
  assert.equal(lab.job.status, 'done');
  const s = lab.job.results['slow:1b'], f = lab.job.results['fast:0.6b'];
  assert.equal(s.turns.length, 4); assert.equal(f.turns.length, 4);
  assert.equal(s.summary.errors, 0);
  assert.ok(f.summary.avgTps > s.summary.avgTps, 'model nhanh phải có token/giây cao hơn'); // 20/1s vs 20/4s
  assert.ok(f.summary.avgMs < s.summary.avgMs);
  assert.ok(Math.max(...calls.map((c) => c.n)) >= 8, 'lượt sau phải mang theo lịch sử các lượt trước (system + 4 cặp)');
  // chạy tuần tự: mọi lời gọi slow đứng trước mọi lời gọi fast
  const idxLastSlow = calls.map((c) => c.model).lastIndexOf('slow:1b'), idxFirstFast = calls.map((c) => c.model).indexOf('fast:0.6b');
  assert.ok(idxLastSlow < idxFirstFast);
});
test('tên model sai / không chọn model bị từ chối, số lượt bị chặn trong 1..20', async () => {
  assert.throws(() => lab.start({ models: [] }), /ít nhất một model/);
  assert.throws(() => lab.start({ models: ['a b; rm -rf'] }), /ít nhất một model/);
  lab.start({ models: ['fast:0.6b'], turns: 999 });
  assert.equal(lab.job.turns, 20);
  lab.stop();
  await wait();
});
test('num_ctx / luồng CPU đặt trong lab được gửi cho Ollama, không đặt thì dùng mặc định và có keep_alive', async () => {
  await wait();
  calls.length = 0;
  lab.start({ models: ['fast:0.6b'], turns: 1, numCtx: 4096, numThread: 4 });
  await wait();
  assert.ok(calls.length >= 2 && calls.every((c) => c.o.num_ctx === 4096 && c.o.num_thread === 4 && c.ka === '24h'));
  calls.length = 0;
  lab.start({ models: ['fast:0.6b'], turns: 1 });
  await wait();
  assert.ok(calls.every((c) => c.o.num_ctx === 8192 && c.o.num_thread === undefined));
});
test('chỉnh thông số trực tiếp: có hiệu lực ngay ở request kế tiếp, kiểm tra giá trị, về mặc định được', async () => {
  const t = await import('../lib/tuning.js');
  await wait();
  t.update({ numCtx: 2048, numThread: 3, keepAlive: '2h' });
  calls.length = 0; lab.start({ models: ['fast:0.6b'], turns: 1 }); await wait();
  assert.ok(calls.every((c) => c.o.num_ctx === 2048 && c.o.num_thread === 3 && c.ka === '2h'));
  assert.throws(() => t.update({ numCtx: 10 }), /phải từ 512/);
  assert.throws(() => t.update({ keepAlive: 'rất lâu' }), /24h|30m/);
  assert.equal(t.snapshot().values.numCtx, 2048);
  t.reset();
  assert.equal(t.snapshot().values.numCtx, 8192); assert.deepEqual(t.snapshot().custom, []);
});
test('chọn model local lúc đang chạy: request mặc định đi tới model đã chọn, chọn lại model của .env vẫn được lưu lại', async () => {
  const { setActiveModel, activeModel } = await import('../lib/model.js');
  const llm = await import('../lib/llm.js');
  await wait();
  setActiveModel('slow:1b');
  calls.length = 0;
  await llm.chatWith('ollama', [{ role: 'user', content: 'hi' }], { maxTokens: 5 });
  assert.equal(calls[0].model, 'slow:1b');
  assert.equal(llm.modelName(), 'ollama:slow:1b');
  assert.throws(() => setActiveModel('a b;x'), /không hợp lệ/);
  setActiveModel('qwen3:0.6b');
  assert.equal(activeModel(), 'qwen3:0.6b');
  assert.equal(JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, 'model.json'), 'utf8')).model, 'qwen3:0.6b'); // lựa chọn trong danh sách luôn được lưu, .env không đè
});
