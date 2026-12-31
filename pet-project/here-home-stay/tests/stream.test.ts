import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { createLlmClient } from '../src/llm.js';
import { makeCtx, say, startServer } from './helpers.js';

const cfg = loadConfig({ LLM_MODE: 'live', LLM_PROVIDER: 'openai', LLM_MODEL: 'm', LLM_API_KEY: 'k' });
const hi = [{ role: 'user' as const, content: 'hi' }];
const sse = (parts: string[], extra = '') => {
  const enc = new TextEncoder();
  const body = new ReadableStream({ start(c) { for (const p of parts) c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`)); if (extra) c.enqueue(enc.encode(extra)); c.enqueue(enc.encode('data: [DONE]\n\n')); c.close(); } });
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
};

test('STREAM-01 nhận từng đoạn qua onDelta, ghép đủ câu, gửi stream:true', async () => {
  let sent: any;
  const f = (async (_u: any, init: any) => { sent = JSON.parse(init.body); return sse(['Dạ ', 'phòng ', 'có wifi ạ']); }) as typeof fetch;
  const got: string[] = [];
  const r = await createLlmClient(cfg, f)!.generate('sys', hi, (c) => got.push(c));
  assert.equal(sent.stream, true); assert.ok(got.length >= 3); assert.equal(got.join(''), 'Dạ phòng có wifi ạ'); assert.equal(r.text, 'Dạ phòng có wifi ạ');
});

test('STREAM-02 phần <think> không phát ra cho khách', async () => {
  const f = (async () => sse(['<thi', 'nk>nghĩ nghĩ</think>', 'Chào ', 'anh'])) as typeof fetch;
  const got: string[] = [];
  const r = await createLlmClient(cfg, f)!.generate('sys', hi, (c) => got.push(c));
  assert.equal(got.join(''), 'Chào anh'); assert.equal(r.text, 'Chào anh');
});

test('STREAM-03 không onDelta thì gọi thường như cũ (không gửi stream)', async () => {
  let sent: any;
  const f = (async (_u: any, init: any) => { sent = JSON.parse(init.body); return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] })); }) as typeof fetch;
  const r = await createLlmClient(cfg, f)!.generate('sys', hi);
  assert.equal(sent.stream, undefined); assert.equal(r.text, 'ok');
});

test('STREAM-04 đã phát chữ rồi mà lỗi giữa chừng thì không thử lại', async () => {
  let calls = 0;
  const f = (async () => { calls++; return sse(['Dạ '], 'data: {"error":{"message":"đứt"}}\n\n'); }) as typeof fetch;
  await assert.rejects(createLlmClient(cfg, f)!.generate('sys', hi, () => {}), /đứt/);
  assert.equal(calls, 1);
});

function llmCtx(texts: string[], counter: { n: number }) {
  const ctx = makeCtx({}, { async generate(_s, _m, onDelta) { const t = texts[Math.min(counter.n++, texts.length - 1)]; for (const w of t.split(/(?<= )/)) onDelta?.(w); return { text: t, inputTokens: 1, outputTokens: 1 }; } });
  return ctx;
}

test('STREAM-05 /api/chat?stream=1 phát delta rồi kết quả cuối; tầng code trả một lần', async () => {
  const c = { n: 0 };
  const ctx = llmCtx(['Dạ nhà có sân thượng ngắm biển rất đẹp ạ.'], c);
  const srv = await startServer(ctx);
  try {
    const read = async (message: string) => {
      const r = await fetch(srv.base + '/api/chat?stream=1', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message }) });
      assert.match(r.headers.get('content-type') ?? '', /event-stream/);
      return (await r.text()).split('\n\n').filter(Boolean).map((l) => JSON.parse(l.replace(/^data: /, '')));
    };
    const ev = await read('Nhà mình có chỗ nào ngắm hoàng hôn đẹp không, mình đi cặp đôi muốn lãng mạn một chút');
    const deltas = ev.filter((e) => e.delta).map((e) => e.delta).join('');
    const fin = ev[ev.length - 1];
    assert.ok(ev.filter((e) => e.delta).length >= 2, 'nhiều đoạn'); assert.equal(fin.done, true); assert.equal(fin.reply, deltas);
    const code = await read('xin chào');
    assert.equal(code.filter((e) => e.delta).length, 0); assert.equal(code[code.length - 1].done, true);
  } finally { srv.close(); }
});

test('CACHE-01 cùng câu hỏi dài, chưa có lịch sử: lần 2 trả từ cache, không gọi model', async () => {
  const c = { n: 0 };
  const ctx = llmCtx(['Dạ nhà có sân thượng ngắm biển rất đẹp ạ.', 'Câu khác'], c);
  const q = 'Nhà mình có chỗ nào ngắm hoàng hôn đẹp không, mình đi cặp đôi muốn lãng mạn một chút';
  const a = await say(ctx, null, q);
  const b = await say(ctx, null, q);
  assert.equal(a.source, 'llm'); assert.equal(b.source, 'cache'); assert.equal(b.reply, a.reply); assert.equal(c.n, 1);
});

test('CACHE-02 sửa dữ liệu homestay thì cache hết hiệu lực; có lịch sử thì không dùng cache', async () => {
  const c = { n: 0 };
  const ctx = llmCtx(['Trả lời một.', 'Trả lời hai.', 'Trả lời ba.'], c);
  const q = 'Nhà mình có chỗ nào ngắm hoàng hôn đẹp không, mình đi cặp đôi muốn lãng mạn một chút';
  await say(ctx, null, q);
  const { getHomestay, saveHomestay } = await import('../src/knowledge.js');
  const h = getHomestay(ctx.db); h.description += ' Có thêm bể bơi.'; saveHomestay(ctx.db, h);
  const b = await say(ctx, null, q);
  assert.equal(b.source, 'llm'); assert.equal(c.n, 2);
  const c2 = await say(ctx, b.conversationId, q); // đã có lịch sử trong cuộc chat
  assert.notEqual(c2.source, 'cache');
});
