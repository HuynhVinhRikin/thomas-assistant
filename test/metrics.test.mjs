import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'metrics-'));
const m = await import('../lib/metrics.js');

test('monitor ghi model đã trả lời: llm · local / llm · anthropic, và tách bảng theo model', () => {
  m.record({ keyId: 'k1', keyName: 'a', stage: 'llm', backend: 'ollama', ms: 6000 });
  m.record({ keyId: 'k1', keyName: 'a', stage: 'llm', backend: 'anthropic', ms: 1700 });
  m.record({ keyId: 'k1', keyName: 'a', stage: 'rules', ms: 2 });
  const snap = m.snapshot(3600_000);
  assert.deepEqual(snap.stages.map((s) => s.stage).sort(), ['llm · anthropic', 'llm · local', 'rules']);
  assert.deepEqual(snap.backends.map((b) => [b.backend, b.requests]).sort(), [['anthropic', 1], ['ollama', 1]]);
  assert.ok(snap.recent.some((r) => r.sl === 'llm · anthropic'));
  assert.equal(snap.recent.find((r) => r.s === 'rules').sl, 'rules');
});

test('MET-02 đo được 0 (không chờ, máy rảnh) vẫn lưu là 0, khác với "chưa đo"', () => {
  m.reset();
  m.record({ keyId: 'k1', stage: 'llm', ms: 900, timing: { decodeMs: 500, queueMs: 0, busyAtStart: 0, busyPeak: 0 } });
  m.record({ keyId: 'k1', stage: 'llm', ms: 900, timing: { decodeMs: 500, queueMs: 1200, busyAtStart: 1, busyPeak: 2 } });
  m.record({ keyId: 'k1', stage: 'cache', ms: 1 });
  const [idle, busy, cache] = m.rowsSince(3600_000);
  assert.deepEqual([idle.qm, idle.bs, idle.bp], [0, 0, 0]);
  assert.deepEqual([busy.qm, busy.bs, busy.bp], [1200, 1, 2]);
  assert.deepEqual([cache.qm, cache.bs, cache.bp], [undefined, undefined, undefined]);
});
