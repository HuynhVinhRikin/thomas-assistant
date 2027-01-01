import { test } from 'node:test';
import assert from 'node:assert/strict';
const { clientRules, routeOf } = await import('../lib/tenants.js');

test('TEN-01 luồng phía khách: gom lượt theo mã luật bên khách, tách code / gọi model, TB và p95', () => {
  const r = clientRules([{ src: 'smalltalk', ms: 3 }, { src: 'llm', ms: 4000 }, { src: 'llm', ms: 6000 }, { src: 'crm', ms: 20 }, { src: 'nlu', ms: 900 }, {}]);
  assert.equal(r.turns, 6); assert.equal(r.aiTurns, 3); assert.equal(r.codePct, 50);
  assert.deepEqual(r.rules[0], { source: 'llm', ai: true, n: 2, pct: 33.3, avgMs: 5000, p95Ms: 6000 });
  assert.equal(r.rules.find((x) => x.source === 'nlu').ai, true);
  assert.equal(r.rules.find((x) => x.source === 'crm').ai, false);
  assert.equal(r.rules.find((x) => x.source === '(không ghi)').avgMs, null);
  assert.deepEqual(clientRules([]), { turns: 0, aiTurns: 0, codePct: null, rules: [] });
});

test('TEN-02 đường đi của lượt: pipeline / model nền / Platform trả sẵn / code / lỗi; intent chỉ là nhãn song song', () => {
  assert.deepEqual(routeOf('llm', [{ s: 'intent' }, { s: 'step', d: 'thomas-homestay-v2' }, { s: 'step', d: 'thomas-homestay-v2' }, { s: 'pipeline', d: 'thomas-homestay-v2' }]),
    { kind: 'model', via: 'pipeline', model: 'thomas-homestay-v2', steps: 2, shadow: true });
  assert.equal(routeOf('llm', [{ s: 'llm', d: 'thomas-homestay', md: 'ollama:qwen3:1.7b' }]).base, 'ollama:qwen3:1.7b');
  assert.equal(routeOf('avail', [{ s: 'intent' }]).kind, 'code');
  assert.equal(routeOf('llm', []).kind, 'unknown');
  assert.equal(routeOf('llm', [{ s: 'cache', d: 'thomas-homestay' }]).kind, 'platform');
  assert.deepEqual(routeOf('llm_error', [{ s: 'step', d: 'x', st: 500 }, { s: 'error', d: 'thomas-homestay-v2', st: 502 }]), { kind: 'error', status: 502, model: 'thomas-homestay-v2', shadow: false });
});
