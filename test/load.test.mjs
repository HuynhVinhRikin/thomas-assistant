import { test } from 'node:test';
import assert from 'node:assert/strict';
import { begin, end, inflight } from '../lib/load.js';

test('LOAD-01 đếm việc khác chạy cùng lúc trên Ollama: lúc bắt đầu và lúc đông nhất', () => {
  const a = begin('llm');                  // chạy một mình
  assert.equal(a.atStart, 0);
  const b = begin('embed'); const c = begin('embed');
  assert.deepEqual(inflight(), { total: 3, llm: 1, embed: 2 });
  end(b); end(c);
  assert.equal(a.peak, 2, 'trong lúc chạy có 2 việc khác chen vào');
  assert.equal(b.atStart, 1); assert.equal(c.atStart, 2);
  end(a); assert.equal(inflight().total, 0);
});
