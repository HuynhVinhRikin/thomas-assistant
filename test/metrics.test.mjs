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
