import { test } from 'node:test';
import assert from 'node:assert/strict';
const { clientRules } = await import('../lib/tenants.js');

test('TEN-01 luồng phía khách: gom lượt theo mã luật bên khách, tách code / gọi model, TB và p95', () => {
  const r = clientRules([{ src: 'smalltalk', ms: 3 }, { src: 'llm', ms: 4000 }, { src: 'llm', ms: 6000 }, { src: 'crm', ms: 20 }, { src: 'nlu', ms: 900 }, {}]);
  assert.equal(r.turns, 6); assert.equal(r.aiTurns, 3); assert.equal(r.codePct, 50);
  assert.deepEqual(r.rules[0], { source: 'llm', ai: true, n: 2, pct: 33.3, avgMs: 5000, p95Ms: 6000 });
  assert.equal(r.rules.find((x) => x.source === 'nlu').ai, true);
  assert.equal(r.rules.find((x) => x.source === 'crm').ai, false);
  assert.equal(r.rules.find((x) => x.source === '(không ghi)').avgMs, null);
  assert.deepEqual(clientRules([]), { turns: 0, aiTurns: 0, codePct: null, rules: [] });
});
