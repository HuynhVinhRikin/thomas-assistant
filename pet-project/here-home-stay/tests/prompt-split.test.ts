import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeCtx, say } from './helpers.js';
import { createLlmClient } from '../src/llm.js';
import { getScripts, saveScripts } from '../src/settings.js';

const live = { LLM_MODE: 'live', LLM_PROVIDER: 'openai', LLM_MODEL: 'm', LLM_API_KEY: 'th_k', LLM_BASE_URL: 'http://platform.test/v1' };
const Q = 'Nhà mình có chỗ nào ngắm hoàng hôn đẹp không, mình đi cặp đôi muốn lãng mạn một chút';
function run(env: Record<string, string> = {}) {
  const sent: any[] = [];
  const f = (async (url: any, init: any) => {
    if (String(url).endsWith('/chat/completions')) { const b = JSON.parse(init.body); sent.push(b); return new Response(JSON.stringify({ choices: [{ message: { content: 'Dạ có sân thượng ạ.' }, finish_reason: 'stop' }] })); }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  const ctx = makeCtx({ ...live, ...env }, null, f); ctx.llm = createLlmClient(ctx.cfg, f);
  return { ctx, sent };
}

test('PROMPT-01 gọi Platform bằng thomas-homestay: chỉ gửi phần của homestay (giọng điệu + dữ liệu), lõi quy tắc để Platform ghép', async () => {
  const { ctx, sent } = run();
  await say(ctx, null, Q);
  const sys = sent[0].messages[0].content as string;
  assert.equal(sent[0].model, 'thomas-homestay');
  assert.doesNotMatch(sys, /QUY TẮC CỦA THOMAS/);
  assert.match(sys, /^Bạn là trợ lý tư vấn của homestay\. Xưng "em"/);
  assert.match(sys, /THÔNG TIN DOANH NGHIỆP/);
});

test('PROMPT-02 gọi thẳng model khác (không qua domain): chat tự ghép lõi quy tắc lên đầu', async () => {
  const { ctx, sent } = run({ THOMAS_MODEL: '' });
  await say(ctx, null, Q);
  const sys = sent[0].messages[0].content as string;
  assert.match(sys, /^=== QUY TẮC CỦA THOMAS/);
  assert.match(sys, /không phải người thật/); assert.match(sys, /Không xác nhận đã đặt phòng/);
  assert.ok(sys.indexOf('QUY TẮC CỦA THOMAS') < sys.indexOf('HƯỚNG DẪN CỦA DOANH NGHIỆP'));
});

test('PROMPT-03 chủ nhà đổi giọng điệu ở admin thì prompt dùng giọng mới, không mất lõi quy tắc', async () => {
  const { ctx, sent } = run({ THOMAS_MODEL: '' });
  saveScripts(ctx.db, { ...getScripts(ctx.db), persona: 'Bạn là Here, xưng "mình", gọi khách là "bạn", giọng trẻ trung.' });
  await say(ctx, null, Q);
  const sys = sent[0].messages[0].content as string;
  assert.match(sys, /xưng "mình"/); assert.doesNotMatch(sys, /Xưng "em"/);
  assert.match(sys, /không phải người thật/);
});
