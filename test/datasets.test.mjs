// Bộ dữ liệu ngành (datasets/<ngành>): nhãn hợp lệ, không chứa SĐT/email (không đưa dữ liệu khách thật vào repo).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';

for (const ind of readdirSync('datasets')) {
  const dir = `datasets/${ind}`;
  if (!existsSync(`${dir}/intents.jsonl`)) continue;
  test(`DATA-${ind} nhãn hợp lệ, không có SĐT/email`, () => {
    const labels = JSON.parse(readFileSync(`${dir}/labels.json`, 'utf8')).labels;
    const rows = readFileSync(`${dir}/intents.jsonl`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.ok(rows.length > 0);
    for (const r of rows) {
      assert.ok(labels[r.label], `nhãn lạ "${r.label}": ${r.text}`);
      assert.ok(typeof r.text === 'string' && r.text.trim(), 'câu rỗng');
      assert.doesNotMatch(r.text, /\d[\d .]{8,}\d|@[a-z0-9-]+\./i, `có vẻ chứa SĐT/email: ${r.text}`);
    }
  });
}
