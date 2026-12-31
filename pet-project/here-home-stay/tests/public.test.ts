import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// Một dấu ngoặc dư trong public/admin.js từng làm sập cả trang admin mà không test nào phát hiện.
test('PUB-01 mọi file JS giao diện đều biên dịch được', () => {
  for (const f of fs.readdirSync('public').filter((x) => x.endsWith('.js'))) {
    assert.doesNotThrow(() => new vm.Script(fs.readFileSync(`public/${f}`, 'utf8'), { filename: f }), f);
  }
});
