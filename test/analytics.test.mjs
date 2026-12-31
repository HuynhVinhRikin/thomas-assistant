import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'analytics-'));
const m = await import('../lib/metrics.js');
const a = await import('../lib/analytics.js');
const { costOf } = await import('../lib/pricing.js');

const LOCAL = 'ollama:qwen3:0.6b', CLAUDE = 'anthropic:claude-haiku-5-5';
const rec = (o) => m.record({ keyId: 'k1', keyName: 'khách A', stage: 'llm', status: 200, mode: 'fast', ...o });
for (let i = 0; i < 30; i++) rec({ model: LOCAL, backend: 'ollama', ms: 6000 + i * 100, ttfb: 3000, promptTokens: 800, completionTokens: 60, timing: { decodeMs: 6000, prefillMs: 2500, loadMs: 0 } });
for (let i = 0; i < 30; i++) rec({ model: CLAUDE, backend: 'anthropic', ms: 1500 + i * 10, ttfb: 600, promptTokens: 900, completionTokens: 80, truncated: i < 6 });
rec({ stage: 'error', status: 502, model: CLAUDE, ms: 900 });
rec({ stage: 'cache', ms: 2 }); rec({ stage: 'rules', ms: 1 });

test('tách thống kê theo model, có phân vị, tok/s, cắt cụt và lỗi', () => {
  const r = a.analyze(3600_000);
  const local = r.models.find((x) => x.model === LOCAL), claude = r.models.find((x) => x.model === CLAUDE);
  assert.equal(local.requests, 30);
  assert.equal(claude.requests, 31); // 30 ok + 1 lỗi 5xx
  assert.equal(claude.errors, 1);
  assert.ok(local.latency.p50 >= 6000 && claude.latency.p50 < 2000);
  assert.equal(local.decodeTps.p50, 10); // 60 token / 6s do Ollama báo
  assert.equal(claude.truncated, 6);
  assert.ok(claude.truncatedRate > 0.15);
  assert.equal(local.cost.vnd, 0);
  assert.ok(claude.cost.vnd > 0);
  assert.equal(local.hist.reduce((x, y) => x + y, 0), 30);
});

test('request rules/cache không tính vào model, tách ra mục tiết kiệm', () => {
  const r = a.analyze(3600_000);
  assert.equal(r.pipeline.stages.cache, 1);
  assert.equal(r.pipeline.savedRequests, 2);
  assert.ok(r.models.every((x) => x.model));
});

test('lọc theo model và theo chế độ', () => {
  assert.deepEqual(a.analyze(3600_000, { model: LOCAL }).models.map((x) => x.model), [LOCAL]);
  assert.equal(a.analyze(3600_000, { mode: 'thinking' }).models.length, 0);
});

test('nhận xét tự động: so nhanh chậm và cảnh báo cắt cụt', () => {
  const t = a.analyze(3600_000).insights.map((i) => i.text).join('\n');
  assert.match(t, /nhanh hơn/);
  assert.match(t, /cắt cụt/);
});

test('giá: chỉ Anthropic có tiền, model lạ báo không biết giá', () => {
  assert.equal(costOf('ollama:x', 1e6, 1e6).vnd, 0);
  assert.ok(Math.abs(costOf(CLAUDE, 1e6, 1e6).usd - 0.6) < 1e-9);
  assert.equal(costOf('anthropic:khong-biet', 1, 1).known, false);
});

test('xuất CSV có tiêu đề và đúng số dòng', () => {
  const lines = a.toCsv(3600_000).trim().split('\n');
  assert.match(lines[0], /^time,key,stage,model/);
  assert.equal(lines.length, 1 + 63);
});
