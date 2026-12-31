import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveMode } from '../lib/mode.js';

const msgs = (c) => [{ role: 'user', content: c }];
const q = (s) => new URLSearchParams(s);

test('mặc định là nhanh', () => assert.equal(resolveMode({}, q(''), msgs('hi')).think, false));
test('body.think / enable_thinking / mode / reasoning_effort', () => {
  assert.equal(resolveMode({ think: true }, q(''), msgs('hi')).think, true);
  assert.equal(resolveMode({ think: 'false' }, q(''), msgs('hi')).think, false);
  assert.equal(resolveMode({ enable_thinking: true }, q(''), msgs('hi')).think, true);
  assert.equal(resolveMode({ mode: 'thinking' }, q(''), msgs('hi')).think, true);
  assert.equal(resolveMode({ mode: 'fast' }, q(''), msgs('hi')).think, false);
  assert.equal(resolveMode({ reasoning_effort: 'high' }, q(''), msgs('hi')).think, true);
  assert.equal(resolveMode({ reasoning_effort: 'none' }, q(''), msgs('hi')).think, false);
});
test('query string', () => {
  assert.equal(resolveMode({}, q('think=true'), msgs('hi')).think, true);
  assert.equal(resolveMode({}, q('mode=thinking'), msgs('hi')).think, true);
});
test('body thắng query; query thắng hậu tố', () => {
  assert.equal(resolveMode({ think: false }, q('think=true'), msgs('hi')).think, false);
  assert.equal(resolveMode({}, q('think=false'), msgs('hi /think')).think, false);
});
test('hậu tố /think, /no_think được cắt khỏi nội dung', () => {
  const a = resolveMode({}, q(''), msgs('Giá phòng? /think'));
  assert.equal(a.think, true); assert.equal(a.messages[0].content, 'Giá phòng?');
  const b = resolveMode({}, q(''), msgs('Giá phòng? /no_think'));
  assert.equal(b.think, false); assert.equal(b.messages[0].content, 'Giá phòng?');
});
