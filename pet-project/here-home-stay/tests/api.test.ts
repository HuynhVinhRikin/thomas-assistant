import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { PASSWORD, makeCtx, startServer } from './helpers.js';

const J = { 'content-type': 'application/json' };

async function login(base: string) {
  const r = await fetch(base + '/api/admin/login', { method: 'POST', headers: J, body: JSON.stringify({ password: PASSWORD }) });
  assert.equal(r.status, 200);
  return r.headers.get('set-cookie')!.split(';')[0];
}

test('health + public config không lộ dữ liệu nội bộ', async () => {
  const s = await startServer(makeCtx({ LLM_API_KEY: 'sekret' }));
  try {
    assert.equal((await (await fetch(s.base + '/api/health')).json()).ok, true);
    const txt = await (await fetch(s.base + '/api/public/config')).text();
    assert.doesNotMatch(txt, /sekret|policies|faq/);
    assert.equal(JSON.parse(txt).mode, 'mock');
  } finally { s.close(); }
});

test('chat qua HTTP + lịch sử', async () => {
  const s = await startServer(makeCtx());
  try {
    const r = await (await fetch(s.base + '/api/chat', { method: 'POST', headers: J, body: JSON.stringify({ message: 'Giá phòng Mây?' }) })).json();
    assert.match(r.reply, /500\.000/);
    const h = await (await fetch(s.base + '/api/chat/' + r.conversationId)).json();
    assert.equal(h.messages.length, 2);
    assert.equal((await fetch(s.base + '/api/chat/khong-co')).status, 404);
  } finally { s.close(); }
});

test('ADMIN-02 chưa đăng nhập bị từ chối; sai mật khẩu; đăng nhập được', async () => {
  const s = await startServer(makeCtx());
  try {
    for (const [m, p] of [['GET', '/api/admin/config'], ['GET', '/api/admin/bookings'], ['PUT', '/api/admin/config'], ['PATCH', '/api/admin/bookings/x']]) {
      assert.equal((await fetch(s.base + p, { method: m, headers: J, body: m === 'GET' ? undefined : '{}' })).status, 401, p);
    }
    assert.equal((await fetch(s.base + '/api/admin/login', { method: 'POST', headers: J, body: JSON.stringify({ password: 'sai' }) })).status, 401);
    const cookie = await login(s.base);
    const r = await fetch(s.base + '/api/admin/config', { headers: { cookie } });
    assert.equal(r.status, 200);
    const setCookie = (await fetch(s.base + '/api/admin/login', { method: 'POST', headers: J, body: JSON.stringify({ password: PASSWORD }) })).headers.get('set-cookie')!;
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);
  } finally { s.close(); }
});

test('admin sửa config + validate (tối đa 4 phòng)', async () => {
  const s = await startServer(makeCtx());
  try {
    const cookie = await login(s.base);
    const cfg = await (await fetch(s.base + '/api/admin/config', { headers: { cookie } })).json();
    cfg.rooms[0].priceFromVnd = 123000;
    assert.equal((await fetch(s.base + '/api/admin/config', { method: 'PUT', headers: { ...J, cookie }, body: JSON.stringify(cfg) })).status, 200);
    const chat = await (await fetch(s.base + '/api/chat', { method: 'POST', headers: J, body: JSON.stringify({ message: 'giá phòng Mây' }) })).json();
    assert.match(chat.reply, /123\.000/);
    cfg.rooms.push({ ...cfg.rooms[0], id: 'r5' });
    assert.equal((await fetch(s.base + '/api/admin/config', { method: 'PUT', headers: { ...J, cookie }, body: JSON.stringify(cfg) })).status, 400);
  } finally { s.close(); }
});

test('API key + webhook có chữ ký + quản lý booking', async () => {
  const calls: { url: string; body: string; sig: string }[] = [];
  const fetchImpl = (async (url: any, init: any) => { calls.push({ url: String(url), body: init.body, sig: init.headers['x-signature'] }); return new Response('ok'); }) as typeof fetch;
  const KEY = 'k'.repeat(32);
  const s = await startServer(makeCtx({ INTEGRATION_API_KEY: KEY, BOOKING_WEBHOOK_URL: 'https://hook.example/x', BOOKING_WEBHOOK_SECRET: 'shh' }, null, fetchImpl));
  try {
    const body = { checkIn: '2026-06-15', checkOut: '2026-06-17', guestCount: 2, customerName: 'A', contact: '0912345678', consent: true };
    const a = await fetch(s.base + '/api/bookings', { method: 'POST', headers: { ...J, 'idempotency-key': 'retry-key-123' }, body: JSON.stringify(body) });
    assert.equal(a.status, 201);
    const b = await fetch(s.base + '/api/bookings', { method: 'POST', headers: { ...J, 'idempotency-key': 'retry-key-123' }, body: JSON.stringify(body) });
    assert.equal(b.status, 200);
    assert.equal((await b.json()).duplicate, true);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].sig, 'sha256=' + createHmac('sha256', 'shh').update(calls[0].body).digest('hex'));

    assert.equal((await fetch(s.base + '/api/admin/bookings')).status, 401);
    assert.equal((await fetch(s.base + '/api/admin/bookings', { headers: { authorization: 'Bearer wrong' } })).status, 401);
    const list = await (await fetch(s.base + '/api/admin/bookings', { headers: { authorization: 'Bearer ' + KEY } })).json();
    assert.equal(list.bookings.length, 1);
    const id = list.bookings[0].id;
    const p = await fetch(s.base + '/api/admin/bookings/' + id, { method: 'PATCH', headers: { ...J, 'x-api-key': KEY }, body: JSON.stringify({ status: 'confirmed' }) });
    assert.equal(p.status, 400);
    const p2 = await fetch(s.base + '/api/admin/bookings/' + id, { method: 'PATCH', headers: { ...J, 'x-api-key': KEY }, body: JSON.stringify({ status: 'contacted' }) });
    assert.equal((await p2.json()).booking.status, 'contacted');
    // config admin không mở cho API key
    assert.equal((await fetch(s.base + '/api/admin/config', { headers: { 'x-api-key': KEY } })).status, 401);
  } finally { s.close(); }
});

test('CORS/Origin: domain lạ bị chặn, domain trong allowlist được phép', async () => {
  const s = await startServer(makeCtx());
  try {
    const bad = await fetch(s.base + '/api/chat', { method: 'POST', headers: { ...J, origin: 'https://evil.example' }, body: JSON.stringify({ message: 'hi' }) });
    assert.equal(bad.status, 403);
    const good = await fetch(s.base + '/api/chat', { method: 'POST', headers: { ...J, origin: 'https://site.example' }, body: JSON.stringify({ message: 'hi' }) });
    assert.equal(good.status, 200);
    assert.equal(good.headers.get('access-control-allow-origin'), 'https://site.example');
    const chatPage = await fetch(s.base + '/chat.html');
    assert.match(chatPage.headers.get('content-security-policy')!, /frame-ancestors 'self' http:\/\/localhost:3000 https:\/\/site\.example/);
    const admin = await fetch(s.base + '/admin.html');
    assert.match(admin.headers.get('content-security-policy')!, /frame-ancestors 'none'/);
  } finally { s.close(); }
});

test('UI-02 widget.js và chat.html được phục vụ', async () => {
  const s = await startServer(makeCtx());
  try {
    const w = await fetch(s.base + '/widget.js');
    assert.equal(w.status, 200);
    assert.match(await w.text(), /HomestayChat/);
    assert.equal((await fetch(s.base + '/chat.html')).status, 200);
  } finally { s.close(); }
});

test('rate limit theo IP', async () => {
  const s = await startServer(makeCtx({ IP_RATE_LIMIT_PER_MIN: '3' }));
  try {
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await fetch(s.base + '/api/public/config')).status);
    assert.deepEqual(codes, [200, 200, 200, 429, 429]);
  } finally { s.close(); }
});

test('widget: cấu hình công khai có giá trị mặc định, admin sửa được và bị validate', async () => {
  const s = await startServer(makeCtx());
  try {
    const pub = await (await fetch(s.base + '/api/public/config')).json();
    assert.equal(pub.widget.position, 'right');
    assert.equal(pub.widget.agentName, pub.name, 'agentName trống thì dùng tên homestay');
    assert.equal(pub.widget.quickReplies.length, 4);
    assert.equal(pub.widget.teaser, true);
    const cookie = await login(s.base);
    const cfg = await (await fetch(s.base + '/api/admin/config', { headers: { cookie } })).json();
    cfg.widget = { ...cfg.widget, position: 'left', buttonLabel: '', agentName: 'Trợ lý Mây', quickReplies: ['Giá phòng?'] };
    const put = (b: unknown) => fetch(s.base + '/api/admin/config', { method: 'PUT', headers: { ...J, cookie }, body: JSON.stringify(b) });
    assert.equal((await put(cfg)).status, 200);
    const after = await (await fetch(s.base + '/api/public/config')).json();
    assert.deepEqual([after.widget.position, after.widget.buttonLabel, after.widget.agentName, after.widget.quickReplies], ['left', '', 'Trợ lý Mây', ['Giá phòng?']]);
    assert.equal((await put({ ...cfg, widget: { ...cfg.widget, position: 'middle' } })).status, 400);
    assert.equal((await put({ ...cfg, widget: { ...cfg.widget, quickReplies: ['1', '2', '3', '4', '5', '6', '7'] } })).status, 400);
  } finally { s.close(); }
});

test('rate limit theo IP không áp cho admin đã đăng nhập và API key', async () => {
  const KEY = 'k'.repeat(32);
  const s = await startServer(makeCtx({ IP_RATE_LIMIT_PER_MIN: '3', INTEGRATION_API_KEY: KEY }));
  try {
    const cookie = await login(s.base); // login cũng tính 1 lượt
    for (let i = 0; i < 8; i++) assert.equal((await fetch(s.base + '/api/admin/config', { headers: { cookie } })).status, 200);
    for (let i = 0; i < 8; i++) assert.equal((await fetch(s.base + '/api/admin/bookings', { headers: { authorization: 'Bearer ' + KEY } })).status, 200);
    const guest: number[] = [];
    for (let i = 0; i < 5; i++) guest.push((await fetch(s.base + '/api/public/config')).status);
    assert.ok(guest.includes(429), 'khách vẫn bị giới hạn');
  } finally { s.close(); }
});

test('admin chỉnh giới hạn tin/ngày, có hiệu lực ngay không cần restart', async () => {
  const s = await startServer(makeCtx({ DAILY_CHAT_LIMIT: '1' }));
  try {
    const chat = () => fetch(s.base + '/api/chat', { method: 'POST', headers: J, body: JSON.stringify({ message: 'Giá phòng Mây?' }) });
    assert.equal((await chat()).status, 200);
    assert.equal((await chat()).status, 429);
    assert.equal((await fetch(s.base + '/api/admin/limits', { method: 'PUT', headers: J, body: JSON.stringify({ dailyChatLimit: 5 }) })).status, 401);
    const cookie = await login(s.base);
    const H = { ...J, cookie };
    const put = await fetch(s.base + '/api/admin/limits', { method: 'PUT', headers: H, body: JSON.stringify({ dailyChatLimit: 5 }) });
    assert.equal((await put.json()).limit, 5);
    assert.equal((await chat()).status, 200);
    assert.equal((await fetch(s.base + '/api/admin/limits', { method: 'PUT', headers: H, body: JSON.stringify({ dailyChatLimit: 0 }) })).status, 400);
    const me = await (await fetch(s.base + '/api/admin/me', { headers: { cookie } })).json();
    assert.equal(me.usage.limit, 5);
    const back = await (await fetch(s.base + '/api/admin/limits', { method: 'PUT', headers: H, body: JSON.stringify({ dailyChatLimit: null }) })).json();
    assert.equal(back.limit, 1);
  } finally { s.close(); }
});

test('AI_UPSTREAM: Platform chuyển tiếp ra AI nước ngoài thì trang chính sách báo chuyển dữ liệu ra nước ngoài', async () => {
  const s = await startServer(makeCtx({ LLM_MODE: 'live', LLM_PROVIDER: 'openai', LLM_MODEL: 'thomas-homestay', LLM_API_KEY: 'k', LLM_BASE_URL: 'https://platform.example/v1', AI_UPSTREAM: 'Anthropic (Claude), máy chủ tại Mỹ' }));
  try {
    const p = (await (await fetch(s.base + '/api/public/config')).json()).privacy;
    assert.equal(p.crossBorder, true); assert.equal(p.aiProvider, 'Anthropic (Claude), máy chủ tại Mỹ');
  } finally { s.close(); }
  const s2 = await startServer(makeCtx({ LLM_MODE: 'live', LLM_PROVIDER: 'openai', LLM_MODEL: 'm', LLM_API_KEY: 'k', LLM_BASE_URL: 'https://platform.example/v1' }));
  try { assert.equal((await (await fetch(s2.base + '/api/public/config')).json()).privacy.crossBorder, false); } finally { s2.close(); }
});
