import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeCtx, say } from './helpers.js';
import { classifyRemote, intentEnabled } from '../src/intent-remote.js';

const live = { LLM_MODE: 'live', LLM_PROVIDER: 'openai', LLM_MODEL: 'm', LLM_API_KEY: 'th_k', LLM_BASE_URL: 'http://platform.test/v1' };
const fakeLlm = { async generate() { return { text: 'Dạ nhà có sân thượng ạ.', inputTokens: 1, outputTokens: 1 }; } };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function platform(handler: (body: any) => Response | Promise<Response>) {
  const seen: { url: string; body: any; auth: string }[] = [];
  const f = (async (url: any, init: any) => {
    const u = String(url);
    if (u.endsWith('/intent')) { const body = JSON.parse(init.body); seen.push({ url: u, body, auth: init.headers.authorization }); return handler(body); }
    return new Response('{}', { status: 404 }); // KB, model: không dùng trong test này
  }) as typeof fetch;
  return { f, seen };
}
const ok = (o: object) => new Response(JSON.stringify(o));

test('INTR-01 chỉ bật khi chat chạy live qua Platform có key; INTENT_MODE=off thì tắt', () => {
  assert.equal(intentEnabled(makeCtx().cfg), false); // mock
  assert.equal(intentEnabled(makeCtx(live).cfg), true);
  assert.equal(intentEnabled(makeCtx({ ...live, INTENT_MODE: 'off' }).cfg), false);
});

test('INTR-02 gọi đúng /v1/intent với API key, đọc kết quả', async () => {
  const { f, seen } = platform(() => ok({ intent: 'tra_don', score: 0.83, level: 'high', top: [{ intent: 'tra_don', score: 0.83 }, { intent: 'huy_don', score: 0.6 }] }));
  const r = await classifyRemote(makeCtx(live).cfg, 'coi giùm cái phòng hôm bữa đặt', f);
  assert.equal(seen[0].url, 'http://platform.test/v1/intent'); assert.equal(seen[0].auth, 'Bearer th_k'); assert.equal(seen[0].body.text, 'coi giùm cái phòng hôm bữa đặt');
  assert.equal(r?.intent, 'tra_don'); assert.equal(r?.level, 'high'); assert.equal(r?.top?.length, 2);
});

test('INTR-03 Platform lỗi, trả dữ liệu lạ hoặc quá chậm thì trả null, không ném lỗi', async () => {
  const cfg = makeCtx(live).cfg;
  assert.equal(await classifyRemote(cfg, 'x', platform(() => new Response('{}', { status: 503 })).f), null);
  assert.equal(await classifyRemote(cfg, 'x', platform(() => ok({ foo: 1 })).f), null);
  const slow = (async (_u: any, init: any) => new Promise((_r, rej) => init.signal.addEventListener('abort', () => rej(new Error('abort'))))) as typeof fetch;
  const t0 = Date.now();
  assert.equal(await classifyRemote(cfg, 'x', slow, 50), null);
  assert.ok(Date.now() - t0 < 1000);
});

test('INTR-04 chạy song song: câu trả lời không đổi, ý định được ghi vào tin trả lời sau đó', async () => {
  const { f } = platform(async () => { await wait(30); return ok({ intent: 'tien_nghi', score: 0.77, level: 'high', top: [] }); });
  const ctx = makeCtx(live, fakeLlm, f);
  const r = await say(ctx, null, 'xin chào');
  assert.equal(r.source, 'smalltalk'); // bộ định tuyến vẫn quyết định như cũ
  await wait(80);
  const row = ctx.db.prepare("SELECT intent FROM messages WHERE conversation_id = ? AND role = 'assistant'").get(r.conversationId) as { intent: string };
  const it = JSON.parse(row.intent);
  assert.equal(it.intent, 'tien_nghi'); assert.equal(it.level, 'high');
});

test('INTR-05 Platform sập: chat vẫn trả lời bình thường, cột ý định để trống', async () => {
  const f = (async (u: any) => { if (String(u).endsWith('/intent')) throw new Error('ECONNREFUSED'); return new Response('{}', { status: 404 }); }) as typeof fetch;
  const ctx = makeCtx(live, fakeLlm, f);
  const r = await say(ctx, null, 'xin chào');
  assert.equal(r.source, 'smalltalk');
  await wait(20);
  const row = ctx.db.prepare("SELECT intent FROM messages WHERE conversation_id = ? AND role = 'assistant'").get(r.conversationId) as { intent: string | null };
  assert.equal(row.intent, null);
});

test('INTR-06 gọi Platform bằng tên model theo domain thomas-homestay (cả trả lời lẫn phân loại ý định), đọc câu đệm', async () => {
  const { loadConfig } = await import('../src/config.js');
  const { createLlmClient } = await import('../src/llm.js');
  const cfg = loadConfig(live);
  assert.equal(cfg.thomasModel, 'thomas-homestay');
  const { f, seen } = platform(() => new Response(JSON.stringify({ intent: 'tra_don', score: 0.9, level: 'high', filler: 'Dạ em đang tìm đơn ạ.', filler_after_ms: 3000 })));
  const it = await classifyRemote(cfg, 'xem lại đơn', f);
  assert.equal(seen[0].body.model, 'thomas-homestay');
  assert.equal(it?.filler, 'Dạ em đang tìm đơn ạ.'); assert.equal(it?.fillerAfterMs, 3000);
  let sent: any;
  const g = (async (_u: any, init: any) => { sent = JSON.parse(init.body); return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] })); }) as typeof fetch;
  await createLlmClient(cfg, g)!.generate('sys', [{ role: 'user', content: 'hi' }]);
  assert.equal(sent.model, 'thomas-homestay');
  await createLlmClient(loadConfig({ ...live, THOMAS_MODEL: '' }), g)!.generate('sys', [{ role: 'user', content: 'hi' }]);
  assert.equal(sent.model, 'm', 'THOMAS_MODEL rỗng thì gửi LLM_MODEL như cũ');
});
