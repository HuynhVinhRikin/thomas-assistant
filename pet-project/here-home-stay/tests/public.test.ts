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

test('PUB-03 hồ sơ doanh nghiệp: lưu, hiện trên config công khai, ra giải pháp và danh sách còn thiếu', async () => {
  const ctx = makeCtx();
  const s = await startServer(ctx);
  try {
    const { PASSWORD } = await import('./helpers.js');
    const login = await fetch(s.base + '/api/admin/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) });
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    const h = { 'content-type': 'application/json', cookie };
    assert.equal((await fetch(s.base + '/api/admin/business')).status, 401);
    const put = await fetch(s.base + '/api/admin/business', { method: 'PUT', headers: h, body: JSON.stringify({ legalName: 'Công ty Here', legalAddress: '1 Hạ Long', privacyEmail: 'a@b.vn', aiHosting: 'cloud', dossierStatus: '' }) });
    assert.equal(put.status, 200);
    const pub = await (await fetch(s.base + '/api/public/config')).json() as any;
    assert.equal(pub.legal.legalName, 'Công ty Here');
    assert.equal(pub.legal.taxId, undefined);
    const sol = await (await fetch(s.base + '/api/admin/solution', { headers: h })).json() as any;
    assert.ok(sol.markdown.includes('Giải pháp trợ lý AI'));
    assert.ok(sol.checks.some((c: any) => c.label.includes('hồ sơ chuyển dữ liệu') && !c.ok), 'cloud chưa làm hồ sơ phải bị báo thiếu');
  } finally { s.close(); }
});

test('chat-admin.html chỉ nhúng được trong cùng domain (khung Trợ lý AI của admin), các trang admin khác vẫn cấm nhúng', async () => {
  const { startServer, makeCtx } = await import('./helpers.js');
  const srv = await startServer(makeCtx());
  try {
    const csp = async (path: string) => (await fetch(srv.base + path)).headers.get('content-security-policy') || '';
    assert.match(await csp('/chat-admin.html'), /frame-ancestors 'self'(;|$)/);
    assert.match(await csp('/admin.html'), /frame-ancestors 'none'/);
  } finally { srv.close(); }
});

test('trang HTML gắn ?v=<băm> vào .js/.css để sau deploy không bị cache cũ giữ lại, và không cache chính trang HTML', async () => {
  const { startServer, makeCtx } = await import('./helpers.js');
  const srv = await startServer(makeCtx());
  try {
    for (const [page, asset] of [['/chat.html', '/chat.js'], ['/chat.html', '/chat.css'], ['/chat-admin.html', '/admin.js'], ['/admin.html', '/admin-app.js']] as const) {
      const r = await fetch(srv.base + page);
      assert.equal(r.headers.get('cache-control'), 'no-cache');
      assert.match(await r.text(), new RegExp(`${asset.replace('.', '\\.')}\\?v=[0-9a-f]{10}"`), `${page} phải gắn version cho ${asset}`);
    }
    const a = await (await fetch(srv.base + '/chat.html')).text(), b = await (await fetch(srv.base + '/chat.html')).text();
    assert.equal(a, b); // cùng nội dung thì cùng version, không đổi mỗi lần
  } finally { srv.close(); }
});
