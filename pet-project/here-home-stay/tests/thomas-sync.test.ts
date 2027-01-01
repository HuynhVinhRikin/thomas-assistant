// Đồng bộ với Thomas Platform: mỗi lời gọi ghi mục đích (reply / nlu), admin thấy model trả lời khách do Platform quản lý
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PASSWORD, makeCtx, startServer } from './helpers.js';
import { understand } from '../src/nlu.js';
import { createLlmClient } from '../src/llm.js';
import { effectiveReplyModel } from '../src/thomas.js';

const LIVE = { LLM_MODE: 'live', LLM_PROVIDER: 'openai', LLM_MODEL: 'qwen3:0.6b', LLM_API_KEY: 'k', LLM_BASE_URL: 'https://platform.example/v1', NLU_MODE: 'on', INTENT_MODE: 'off', PLATFORM_TURN_LOG: 'off' };
const J = { 'content-type': 'application/json' };
const ok = (j: unknown) => new Response(JSON.stringify(j), { status: 200, headers: J });
const STEPS = [{ id: 'loai', name: 'loai', type: 'classify', when: null }, { id: 'tl', name: 'Trả lời', type: 'llm', when: 'loai contains hoi_gia' }];
const V2 = { model: 'thomas-homestay-v2', name: 'Thomas homestay', version: 22, description: '', steps: STEPS };

test('SYNC-01 lời gọi "AI hiểu câu" ghi x-thomas-purpose: nlu, lời gọi "AI viết" ghi reply (Platform chỉ ép model gán cho reply)', async () => {
  const seen: { url: string; purpose: string | null; model: string }[] = [];
  const fetchImpl = (async (url: any, init: any) => {
    seen.push({ url: String(url), purpose: new Headers(init?.headers).get('x-thomas-purpose'), model: JSON.parse(init?.body ?? '{}').model });
    return ok({ choices: [{ message: { content: '{"y":["hoi_gia"]}' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
  }) as typeof fetch;
  const ctx = makeCtx(LIVE, null, fetchImpl);
  await understand(ctx.cfg, 'giá phòng bao nhiêu', fetchImpl);
  assert.equal(seen.at(-1)!.purpose, 'nlu');
  const llm = createLlmClient(ctx.cfg, fetchImpl)!;
  await llm.generate('Bạn là trợ lý', [{ role: 'user', content: 'chào' }]);
  assert.equal(seen.at(-1)!.purpose, 'reply');
});

test('SYNC-02 model trả lời khách: Platform gán theo key thì luôn là model đó; không thì model chọn ở admin; không nữa thì mặc định Platform / .env', () => {
  const t = (managedBy: 'key' | 'default' | null, model: string | null) => ({ reply: managedBy ? { ...V2, model: model!, managedBy } : { model: null, managedBy: null }, assigned: managedBy === 'key' ? model : null, assignedLive: true, options: [V2] }) as any;
  assert.deepEqual(effectiveReplyModel(t('key', 'thomas-homestay-v2'), 'qwen3:1.7b', 'thomas-homestay'), { model: 'thomas-homestay-v2', by: 'thomas' });
  assert.deepEqual(effectiveReplyModel(t(null, null), 'thomas-homestay-v2', 'thomas-homestay'), { model: 'thomas-homestay-v2', by: 'admin' });
  assert.deepEqual(effectiveReplyModel(t('default', 'thomas-homestay-v2'), '', ''), { model: 'thomas-homestay-v2', by: 'default' });
  assert.deepEqual(effectiveReplyModel(t('default', 'thomas-homestay-v2'), '', 'qwen3:0.6b'), { model: 'qwen3:0.6b', by: 'env' }, 'Platform 1.13: ghi tên model nào chạy đúng model đó, không áp mặc định');
  assert.deepEqual(effectiveReplyModel(t('default', 'thomas-homestay-v2'), '', 'thomas-homestay'), { model: 'thomas-homestay', by: 'env' });
  assert.deepEqual(effectiveReplyModel(null, '', 'qwen3:0.6b'), { model: 'qwen3:0.6b', by: 'env' });
});

test('SYNC-03 admin Chế độ AI và Luồng xử lý đọc model từ Platform (GET /v1/model); Platform lỗi thì vẫn chạy, báo chưa nối', async () => {
  let platformUp = true;
  const fetchImpl = (async (url: any, init: any) => {
    if (String(url).endsWith('/v1/model')) {
      if (!platformUp) throw new Error('down');
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer k');
      return ok({ reply: { ...V2, managedBy: 'key' }, assigned: 'thomas-homestay-v2', assignedLive: true, options: [V2] });
    }
    return ok({ choices: [{ message: { content: 'x' } }] });
  }) as typeof fetch;
  const ctx = makeCtx(LIVE, null, fetchImpl);
  const s = await startServer(ctx);
  try {
    const cookie = (await fetch(s.base + '/api/admin/login', { method: 'POST', headers: J, body: JSON.stringify({ password: PASSWORD }) })).headers.get('set-cookie')!.split(';')[0];
    const get = async (p: string) => (await fetch(s.base + p, { headers: { cookie } })).json() as Promise<any>;
    const l = await get('/api/admin/llm');
    assert.equal(l.thomas.reply.model, 'thomas-homestay-v2'); assert.deepEqual(l.effective, { model: 'thomas-homestay-v2', by: 'thomas' });
    assert.equal(l.thomas.reply.steps.length, 2);
    const r = await get('/api/admin/rules?days=7');
    assert.equal(r.effective.by, 'thomas');
    platformUp = false;
    const l2 = await get('/api/admin/llm');
    assert.equal(l2.thomas, null); assert.equal(l2.effective.by, 'env');
    assert.equal((await fetch(s.base + '/api/admin/llm')).status, 401);
  } finally { await s.close(); }
});
