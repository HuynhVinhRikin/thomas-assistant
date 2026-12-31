import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toAnthropic, modeParams } from '../lib/anthropic.js';

test('đổi tin nhắn kiểu OpenAI sang Anthropic: tách system, gộp lượt liền nhau, bắt đầu bằng user', () => {
  const r = toAnthropic([
    { role: 'system', content: 'Bạn là trợ lý' },
    { role: 'assistant', content: 'chào' },
    { role: 'user', content: 'a' }, { role: 'user', content: 'b' },
  ]);
  assert.equal(r.system, 'Bạn là trợ lý');
  assert.deepEqual(r.messages, [{ role: 'user', content: 'a\nb' }]);
});
test('chế độ nhanh/suy nghĩ theo model', () => {
  assert.deepEqual(modeParams('claude-haiku-5-5', false), { thinking: { type: 'disabled' }, output_config: { effort: 'low' } });
  assert.deepEqual(modeParams('claude-haiku-5-5', true), { thinking: { type: 'adaptive' }, output_config: { effort: 'high' } });
  assert.equal('thinking' in modeParams('claude-opus-5-6', false), false); // Opus 5.6 không tắt được suy nghĩ
});
