import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeCtx, say } from './helpers.js';
import { createLlmClient } from '../src/llm.js';

const live = { LLM_MODE: 'live', LLM_PROVIDER: 'openai', LLM_MODEL: 'm', LLM_API_KEY: 'th_k', LLM_BASE_URL: 'http://platform.test/v1' };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const Q = 'Nhà mình có chỗ nào ngắm hoàng hôn đẹp không, mình đi cặp đôi muốn lãng mạn một chút';

function platform() {
  const calls: { path: string; h: Record<string, string>; body: any }[] = [];
  const f = (async (url: any, init: any) => {
    const path = new URL(String(url)).pathname.replace(/^\/v1/, '');
    const body = init?.body ? JSON.parse(init.body) : null;
    calls.push({ path, h: init?.headers ?? {}, body });
    if (path === '/intent') return new Response(JSON.stringify({ intent: null, score: 0.3, level: 'low' }));
    if (path === '/turns') return new Response('{"ok":true}');
    if (path === '/chat/completions') { await wait(10); return new Response(JSON.stringify({ choices: [{ message: { content: `Dạ có sân thượng ạ (${body.messages.at(-1).content.slice(0, 12)}).` }, finish_reason: 'stop' }] })); }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  return { f, calls };
}
const ctxOf = (f: typeof fetch, env: Record<string, string> = {}) => { const ctx = makeCtx({ ...live, ...env }, null, f); ctx.llm = createLlmClient(ctx.cfg, f); return ctx; };

test('TRACE-01 mọi request gửi Platform mang mã hội thoại + lượt; xong lượt thì gửi /turns', async () => {
  const { f, calls } = platform();
  const ctx = ctxOf(f);
  const r = await say(ctx, null, Q);
  await wait(30);
  const userId = (ctx.db.prepare("SELECT id FROM messages WHERE conversation_id = ? AND role = 'user'").get(r.conversationId) as any).id;
  for (const p of ['/intent', '/chat/completions']) {
    const c = calls.find((x) => x.path === p);
    assert.ok(c, 'có gọi ' + p);
    assert.equal(c!.h['x-thomas-conversation'], r.conversationId);
    assert.equal(c!.h['x-thomas-turn'], String(userId));
  }
  const t = calls.find((x) => x.path === '/turns')!;
  assert.equal(t.body.conversation_id, r.conversationId); assert.equal(t.body.turn_id, String(userId));
  assert.equal(t.body.question, Q); assert.equal(t.body.reply, r.reply); assert.equal(t.body.source, r.source);
  assert.match(t.body.admin_url, /admin\.html#ai:chats$/);
});

test('TRACE-02 hai khách cùng lúc không lẫn mã của nhau', async () => {
  const { f, calls } = platform();
  const ctx = ctxOf(f);
  const [a, b] = await Promise.all([say(ctx, null, Q), say(ctx, null, Q + ' nhé em')]);
  await wait(30);
  for (const r of [a, b]) {
    const llm = calls.filter((x) => x.path === '/chat/completions' && x.h['x-thomas-conversation'] === r.conversationId);
    assert.equal(llm.length, 1);
    const turn = calls.find((x) => x.path === '/turns' && x.body.conversation_id === r.conversationId)!;
    assert.equal(llm[0].h['x-thomas-turn'], turn.body.turn_id);
  }
});

test('TRACE-03 PLATFORM_TURN_LOG=off thì không gửi /turns; code tự trả lời vẫn gửi /turns (để admin thấy cả hội thoại)', async () => {
  const p1 = platform();
  await say(ctxOf(p1.f, { PLATFORM_TURN_LOG: 'off' }), null, Q);
  await wait(20);
  assert.ok(!p1.calls.some((x) => x.path === '/turns'));
  const p2 = platform();
  const r = await say(ctxOf(p2.f), null, 'xin chào');
  await wait(20);
  assert.equal(r.source, 'smalltalk');
  assert.ok(p2.calls.some((x) => x.path === '/turns' && x.body.source === 'smalltalk'));
});
