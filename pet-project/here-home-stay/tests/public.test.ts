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

import { makeCtx, startServer } from './helpers.js';

test('PUB-02 khách xóa được hội thoại của mình; config công khai có thông tin quyền riêng tư', async () => {
  const ctx = makeCtx();
  const s = await startServer(ctx);
  try {
    const cfg = await (await fetch(s.base + '/api/public/config')).json() as any;
    assert.equal(typeof cfg.privacy.retentionDays, 'number');
    const r = await (await fetch(s.base + '/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: 'xin chào' }) })).json() as any;
    const del = await (await fetch(s.base + '/api/chat/' + r.conversationId, { method: 'DELETE' })).json() as any;
    assert.equal(del.deleted, true);
    assert.equal((await fetch(s.base + '/api/chat/' + r.conversationId)).status, 404);
    assert.equal((await fetch(s.base + '/privacy.html')).status, 200);
  } finally { s.close(); }
});
