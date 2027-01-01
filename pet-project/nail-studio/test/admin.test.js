import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server.js';

test('trang admin: cần mật khẩu, không trả lại khóa, áp dụng ngay', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'nail-'));
  const app = createApp({ env: { ADMIN_PASSWORD: 'pw-test', SETTINGS_FILE: join(dir, 's.json'), BOOKINGS_FILE: join(dir, 'b.json') } });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.address().port}`;
  const call = (path, body, pw = 'pw-test') => fetch(base + path, { method: body ? 'POST' : 'GET', headers: { 'x-admin-password': pw }, body: body && JSON.stringify(body) });

  assert.equal((await call('/api/admin/settings', null, 'sai')).status, 401);
  assert.equal((await call('/api/admin/settings', { LLM_BASE_URL: 'https://a.test/v1', LLM_API_KEY: 'th_bimat', WIDGET_ALLOWED_ORIGINS: 'https://tiem.vn/trang' })).status, 200);
  const text = await (await call('/api/admin/settings')).text();
  assert.ok(!text.includes('th_bimat') && !text.includes('pw-test'));
  assert.equal((await (await fetch(base + '/api/health')).json()).ai, true);
  const cors = await fetch(base + '/api/public/config', { headers: { origin: 'https://tiem.vn' } });
  assert.equal(cors.headers.get('access-control-allow-origin'), 'https://tiem.vn');

  // đổi máy chủ AI mà không nhập key mới thì key cũ bị xóa
  await call('/api/admin/settings', { LLM_BASE_URL: 'https://b.test/v1' });
  assert.equal(JSON.parse(readFileSync(join(dir, 's.json'))).LLM_API_KEY, '');
  assert.equal((await call('/api/admin/settings', { SHEET_URL: 'http://x' })).status, 400);
});
