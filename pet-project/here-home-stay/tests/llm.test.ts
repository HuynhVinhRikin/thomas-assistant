import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { CircuitBreaker, createLlmClient, describeLlm } from '../src/llm.js';
import { makeCtx, say, startServer } from './helpers.js';

const liveEnv = { LLM_MODE: 'live', LLM_PROVIDER: 'openai', LLM_MODEL: 'main', LLM_API_KEY: 'k' };
const ok = (text: string) => new Response(JSON.stringify({ choices: [{ message: { content: text } }], usage: { prompt_tokens: 5, completion_tokens: 2 } }));
const cfgOf = (env: Record<string, string> = {}) => loadConfig({ ...liveEnv, ...env });
const hi = [{ role: 'user' as const, content: 'hi' }];

function fakeFetch(handler: (body: any, n: number) => Response | Promise<Response>) {
  const calls: any[] = [];
  const f = (async (_url: any, init: any) => { const body = JSON.parse(init.body); calls.push(body); return handler(body, calls.length); }) as typeof fetch;
  return { f, calls };
}

test('thử lại 1 lần khi lỗi tạm (503) rồi thành công', async () => {
  const { f, calls } = fakeFetch((_b, n) => (n === 1 ? new Response('', { status: 503 }) : ok('xin chào')));
  const r = await createLlmClient(cfgOf(), f)!.generate('sys', hi);
  assert.equal(r.text, 'xin chào');
  assert.equal(calls.length, 2);
});

test('không thử lại khi lỗi 401, và báo lỗi nếu không có dự phòng', async () => {
  const { f, calls } = fakeFetch(() => new Response('', { status: 401 }));
  await assert.rejects(createLlmClient(cfgOf(), f)!.generate('s', hi), /401/);
  assert.equal(calls.length, 1);
});

test('trả rỗng thì thử lại 1 lần', async () => {
  const { f, calls } = fakeFetch((_b, n) => (n === 1 ? ok('') : ok('có rồi')));
  const r = await createLlmClient(cfgOf(), f)!.generate('s', hi);
  assert.equal(r.text, 'có rồi');
  assert.equal(calls.length, 2);
});

test('model chính hỏng hẳn thì sang model dự phòng', async () => {
  const { f, calls } = fakeFetch((b) => (b.model === 'main' ? new Response('', { status: 500 }) : ok('từ dự phòng')));
  const cfg = cfgOf({ LLM_FALLBACK_PROVIDER: 'openai', LLM_FALLBACK_MODEL: 'backup' });
  const r = await createLlmClient(cfg, f)!.generate('s', hi);
  assert.equal(r.text, 'từ dự phòng');
  assert.deepEqual(calls.map((c) => c.model), ['main', 'main', 'backup']);
});

test('circuit breaker: model chính lỗi liên tục thì bị bỏ qua, đi thẳng dự phòng', async () => {
  const { f, calls } = fakeFetch((b) => (b.model === 'main' ? new Response('', { status: 500 }) : ok('dự phòng')));
  const cfg = cfgOf({ LLM_FALLBACK_PROVIDER: 'openai', LLM_FALLBACK_MODEL: 'backup' });
  const client = createLlmClient(cfg, f, new CircuitBreaker(5, 60_000, 120_000))!;
  for (let i = 0; i < 3; i++) await client.generate('s', hi); // 2+2+1 lần main lỗi = 5, breaker mở
  calls.length = 0;
  await client.generate('s', hi);
  assert.deepEqual(calls.map((c) => c.model), ['backup']);
});

test('trần thời gian của cả lượt', async () => {
  // fetch giả biết hủy theo AbortSignal như fetch thật
  const slow = ((_u: any, init: any) => new Promise<Response>((res, rej) => {
    const t = setTimeout(() => res(ok('quá muộn')), 5000);
    init.signal.addEventListener('abort', () => { clearTimeout(t); rej(new Error('aborted')); });
  })) as typeof fetch;
  const cfg = cfgOf({ LLM_TIMEOUT_MS: '100', LLM_TURN_DEADLINE_MS: '250' });
  const t0 = Date.now();
  await assert.rejects(createLlmClient(cfg, slow)!.generate('s', hi));
  assert.ok(Date.now() - t0 < 1000, 'phải dừng trong trần thời gian của lượt');
});

test('cấu hình dự phòng thiếu một nửa thì báo lỗi khi khởi động', () => {
  assert.throws(() => cfgOf({ LLM_FALLBACK_MODEL: 'x' }), /dự phòng/);
});

test('/api/health mô tả LLM, không lộ khóa', async () => {
  const ctx = makeCtx({ ...liveEnv, LLM_API_KEY: 'sk-bi-mat' }, { generate: async () => ({ text: 'x', inputTokens: 0, outputTokens: 0 }) });
  const s = await startServer(ctx);
  try {
    const t = await (await fetch(s.base + '/api/health')).text();
    assert.doesNotMatch(t, /sk-bi-mat/);
    assert.equal(JSON.parse(t).llm.model, 'main');
    assert.deepEqual(describeLlm(makeCtx().cfg), { mode: 'mock' });
  } finally { s.close(); }
});

test('quickReplies theo bước đặt phòng', async () => {
  const ctx = makeCtx();
  let r = await say(ctx, null, 'Mình muốn đặt phòng');
  assert.deepEqual(r.quickReplies, ['Hủy đặt phòng']);
  r = await say(ctx, r.conversationId, '15/6 đến 17/6');
  assert.equal(r.quickReplies[0], '1 khách');
  r = await say(ctx, r.conversationId, '2 khách');
  assert.deepEqual(r.quickReplies, ['Đồng ý', 'Không']);
  r = await say(ctx, r.conversationId, 'Không');
  assert.deepEqual(r.quickReplies, []);
  const plain = await say(ctx, null, 'giá phòng Mây');
  assert.deepEqual(plain.quickReplies, []);
});

test('chế độ AI: nhanh thì thêm /no_think, giới hạn token, bỏ <think>; đổi tức thì; JSON sai bị từ chối', async () => {
  const { getLlmSettings, saveLlmSettings, tuningOf } = await import('../src/settings.js');
  const calls: any[] = [];
  const f = (async (_u: any, init: any) => { calls.push(JSON.parse(init.body)); return ok('<think>nghĩ...</think>Dạ có ạ'); }) as typeof fetch;
  const ctx = makeCtx(liveEnv);
  const llm = createLlmClient(cfgOf(), f, undefined, () => tuningOf(getLlmSettings(ctx.db)))!;
  const r0 = await llm.generate('s', hi);
  assert.equal(r0.text, 'Dạ có ạ');
  assert.equal(calls[0].messages.at(-1).content, 'hi');           // mặc định: giữ nguyên
  saveLlmSettings(ctx.db, { mode: 'fast', model: 'qwen-x', extraBody: '{"enable_thinking": false}', extraQuery: '', maxTokens: null, timeoutSec: null });
  await llm.generate('s', hi);
  assert.equal(calls[1].messages.at(-1).content, 'hi /no_think');
  assert.equal(calls[1].max_tokens, 150);
  assert.equal(calls[1].model, 'qwen-x');
  assert.equal(calls[1].enable_thinking, false);
  saveLlmSettings(ctx.db, { mode: 'thinking', model: '', extraBody: '', extraQuery: '', maxTokens: null, timeoutSec: null });
  await llm.generate('s', hi);
  assert.equal(calls[2].messages.at(-1).content, 'hi /think');
  assert.equal(calls[2].max_tokens, 800);
  assert.equal(calls[2].model, 'main');

  const s = await startServer(makeCtx());
  try {
    const J = { 'content-type': 'application/json' };
    assert.equal((await fetch(s.base + '/api/admin/llm', { method: 'PUT', headers: J, body: '{}' })).status, 401);
    const lg = await fetch(s.base + '/api/admin/login', { method: 'POST', headers: J, body: JSON.stringify({ password: (await import('./helpers.js')).PASSWORD }) });
    const H = { ...J, cookie: lg.headers.get('set-cookie')!.split(';')[0] };
    assert.equal((await fetch(s.base + '/api/admin/llm', { method: 'PUT', headers: H, body: JSON.stringify({ mode: 'fast', extraBody: 'không phải json' }) })).status, 400);
    const put = await (await fetch(s.base + '/api/admin/llm', { method: 'PUT', headers: H, body: JSON.stringify({ mode: 'fast' }) })).json();
    assert.equal(put.mode, 'fast');
    assert.equal((await (await fetch(s.base + '/api/admin/llm', { headers: H })).json()).mode, 'fast');
  } finally { s.close(); }
});

test('chế độ tùy chỉnh: không thêm lệnh suy nghĩ, chỉ gửi payload/query/token do admin nhập', async () => {
  const { tuningOf } = await import('../src/settings.js');
  const urls: string[] = []; const bodies: any[] = [];
  const f = (async (u: any, init: any) => { urls.push(String(u)); bodies.push(JSON.parse(init.body)); return ok('Dạ'); }) as typeof fetch;
  const tn = tuningOf({ mode: 'custom', model: '', extraBody: '{"think": false}', extraQuery: '{"fast": "1"}', maxTokens: 64, timeoutSec: 8 });
  assert.equal(tn?.thinking, null);
  await createLlmClient(cfgOf(), f, undefined, () => tn)!.generate('s', hi);
  assert.match(urls[0], /\/chat\/completions\?fast=1$/);
  assert.equal(bodies[0].messages.at(-1).content, 'hi');
  assert.equal(bodies[0].think, false);
  assert.equal(bodies[0].max_tokens, 64);
  assert.equal(tuningOf({ mode: 'default', model: '', extraBody: '', extraQuery: '', maxTokens: null, timeoutSec: null }), null);
});

test('normalizeMessages chỉ giữ role + content (API Anthropic từ chối trường lạ như source)', async () => {
  const { normalizeMessages } = await import('../src/llm.js');
  const out = normalizeMessages([{ role: 'user', content: 'a', source: 'data', ms: 3 } as any, { role: 'assistant', content: 'b', source: 'llm' } as any, { role: 'user', content: 'c' }]);
  assert.deepEqual(out, [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }]);
});
