import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cutToSentence, createLlmClient } from '../src/llm.js';
import { loadConfig } from '../src/config.js';

test('CUT-01 câu bị cắt giữa chừng thì lùi về câu trọn gần nhất', () => {
  assert.equal(cutToSentence('Dạ nhà có sân thượng ngắm hoàng hôn ạ. Ngoài ra anh chị có thể đi bộ tới Trạm Bình'), 'Dạ nhà có sân thượng ngắm hoàng hôn ạ.');
  assert.equal(cutToSentence('Dạ có chỗ đậu ô tô ạ Đường vào hơi dốc nên anh chị gọi trước'), 'Dạ có chỗ đậu ô tô ạ');
  assert.equal(cutToSentence('Dạ phòng có wifi! Còn máy giặt thì'), 'Dạ phòng có wifi!');
});

test('CUT-02 câu đã trọn thì giữ nguyên; không có chỗ ngắt hợp lý thì thêm …', () => {
  assert.equal(cutToSentence('Dạ có ạ.'), 'Dạ có ạ.');
  assert.equal(cutToSentence('Dạ có. Nhà nằm giữa xóm chài phía sau là núi phía trước hướng ra biển nội thất tông gỗ ánh sáng ấm'), 'Dạ có. Nhà nằm giữa xóm chài phía sau là núi phía trước hướng ra biển nội thất tông gỗ ánh sáng ấm…');
  assert.equal(cutToSentence(''), '');
});

test('CUT-03 trần mặc định 160 token; Platform báo finish_reason=length thì cắt, stop thì giữ nguyên', async () => {
  const cfg = loadConfig({ LLM_MODE: 'live', LLM_PROVIDER: 'openai', LLM_MODEL: 'm', LLM_API_KEY: 'k' });
  assert.equal(cfg.maxOutputTokens, 160);
  let sent: any;
  const mk = (fr: string) => (async (_u: any, init: any) => { sent = JSON.parse(init.body); return new Response(JSON.stringify({ choices: [{ message: { content: 'Dạ có ạ. Còn nữa là' }, finish_reason: fr }] })); }) as typeof fetch;
  const hi = [{ role: 'user' as const, content: 'hi' }];
  assert.equal((await createLlmClient(cfg, mk('length'))!.generate('s', hi)).text, 'Dạ có ạ.');
  assert.equal(sent.max_tokens, 160);
  assert.equal((await createLlmClient(cfg, mk('stop'))!.generate('s', hi)).text, 'Dạ có ạ. Còn nữa là');
  const enc = new TextEncoder();
  const sse = new ReadableStream({ start(c) { c.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"Dạ có ạ. Còn"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n')); c.close(); } });
  const f = (async () => new Response(sse, { headers: { 'content-type': 'text/event-stream' } })) as typeof fetch;
  assert.equal((await createLlmClient(cfg, f)!.generate('s', hi, () => {})).text, 'Dạ có ạ.');
});
