import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

// Ollama giả: đếm số lần LLM thật sự được gọi
let llmCalls = 0;
const mock = http.createServer(async (req, res) => {
  for await (const _ of req);
  if (req.url === '/api/chat') {
    llmCalls++;
    res.write(JSON.stringify({ message: { content: 'trả lời từ LLM' } }) + '\n');
    return res.end(JSON.stringify({ done: true, prompt_eval_count: 1, eval_count: 1 }) + '\n');
  }
  res.writeHead(404); res.end('{}');
});
let pipeline;
before(async () => {
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  process.env.OLLAMA_URL = `http://127.0.0.1:${mock.address().port}`;
  process.env.ADMIN_TOKEN = 'test-token';
  pipeline = await import('../lib/pipeline.js');
});
after(() => mock.close());

const ask = (content, extra = []) => pipeline.run([...extra, { role: 'user', content }]);

test('chào hỏi và phép tính không vào LLM', async () => {
  assert.equal((await ask('Xin chào')).stage, 'rules');
  const m = await ask('12*(3+4)');
  assert.equal(m.stage, 'rules');
  assert.match(m.text, /= 84$/);
  assert.equal(llmCalls, 0);
});

test('biểu thức nguy hiểm không bị thực thi', async () => {
  const r = await ask('process.exit(1)');
  assert.notEqual(r.stage, 'rules');
});

test('FAQ khớp không dấu', async () => {
  assert.equal((await ask('Thomas là ai?')).stage, 'faq');
});

test('câu lặp lại được cache, chỉ gọi LLM một lần', async () => {
  const base = llmCalls;
  const a = await ask('Giải thích RAG là gì');
  const b = await ask('giải thích  rag là gì!!');
  assert.equal(a.stage, 'llm');
  assert.equal(b.stage, 'cache');
  assert.equal(llmCalls - base, 1);
});

test('request trùng chạy đồng thời được gộp', async () => {
  const before = llmCalls;
  const rs = await Promise.all([ask('câu hỏi gộp'), ask('câu hỏi gộp'), ask('câu hỏi gộp')]);
  assert.equal(llmCalls - before, 1);
  assert.deepEqual(rs.map((r) => r.stage).sort(), ['coalesce', 'coalesce', 'llm']);
});

test('validate: rỗng, sai role, quá dài', async () => {
  await assert.rejects(ask('   '), { status: 400 });
  await assert.rejects(pipeline.run([{ role: 'hacker', content: 'x' }]), { status: 400 });
  await assert.rejects(ask("a".repeat(30000)), { status: 413 });
});

test('có system prompt của khách thì không dùng rules/faq của Thomas', async () => {
  const r = await pipeline.run([{ role: 'system', content: 'Bạn là trợ lý homestay.' }, { role: 'user', content: 'xin chào' }]);
  assert.equal(r.stage, 'llm');
});

test('system prompt dài (>4000 ký tự) vẫn được chấp nhận', async () => {
  const r = await pipeline.run([{ role: 'system', content: 'ngữ cảnh '.repeat(1000) }, { role: 'user', content: 'phòng nào rẻ nhất?' }]);
  assert.equal(r.stage, 'llm');
});
