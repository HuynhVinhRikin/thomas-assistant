import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { createBooking, updateBookingStatus } from '../src/bookings.js';
import { getHomestay } from '../src/knowledge.js';
import { SheetSync, SheetsClient, homestayFromRows } from '../src/sheets.js';
import { PASSWORD, makeCtx, startServer } from './helpers.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const sa = { client_email: 'bot@proj.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() };

/** Google giả: kiểm tra chữ ký JWT, giữ các tab trong bộ nhớ, hiểu get/update/append/clear. */
function fakeGoogle(tabs: Record<string, string[][]>) {
  const log: string[] = [];
  let failSheets = false;
  const parse = (range: string) => {
    const m = range.match(/^([^!]+)!([A-Z]+)(\d*)(?::([A-Z]+)(\d*))?$/)!;
    return { tab: m[1], start: Number(m[3] || 1), end: m[5] ? Number(m[5]) : undefined };
  };
  const f = (async (url: any, init: any = {}) => {
    const u = new URL(String(url));
    if (u.hostname === 'oauth2.googleapis.com') {
      const assertion = new URLSearchParams(init.body).get('assertion')!;
      const [h, c, sig] = assertion.split('.');
      assert.ok(createVerify('RSA-SHA256').update(`${h}.${c}`).verify(publicKey, sig, 'base64url'), 'chữ ký JWT phải đúng');
      assert.equal(JSON.parse(Buffer.from(c, 'base64url').toString()).iss, sa.client_email);
      return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }));
    }
    assert.equal(init.headers.authorization, 'Bearer tok');
    if (failSheets) return new Response('{}', { status: 500 });
    const rest = decodeURIComponent(u.pathname.split('/values/')[1]);
    const method = init.method;
    log.push(`${method} ${rest}`);
    if (method === 'GET') {
      const { tab, start, end } = parse(rest);
      return new Response(JSON.stringify({ values: (tabs[tab] ?? []).slice(start - 1, end) }));
    }
    const body = init.body ? JSON.parse(init.body) : {};
    if (rest.endsWith(':clear')) { const { tab, start } = parse(rest.replace(':clear', '')); tabs[tab] = (tabs[tab] ?? []).slice(0, start - 1); return new Response('{}'); }
    if (rest.endsWith(':append')) { const { tab } = parse(rest.replace(':append', '')); (tabs[tab] ??= []).push(...body.values); return new Response('{}'); }
    const { tab, start } = parse(rest);
    const t = (tabs[tab] ??= []);
    body.values.forEach((r: string[], i: number) => { t[start - 1 + i] = r.map(String); });
    return new Response('{}');
  }) as typeof fetch;
  return { f, log, tabs, fail: (v: boolean) => { failSheets = v; } };
}

const seedTabs = () => ({
  Homestay: [['key', 'value', 'ghi_chu'], ['name', 'Here Test'], ['address', 'Vũng Tàu'], ['phone', '326088399'], ['brandColor', '#112233'], ['policy.pets', 'Có, báo trước']],
  Rooms: [['id', 'name', 'maxGuests', 'priceFromVnd', 'amenities', 'description', 'photos'], ['R1', 'Bãi Dứa', '2', '600.000đ', 'Wifi, Máy chiếu', 'Phòng đẹp', ''], ['R2', 'Bãi Dâu', '', '', '', '', '']],
  FAQ: [['question', 'answer'], ['Có bếp không?', 'Có']],
  Bookings: [['id', 'createdAt', 'status']] as string[][],
});

function setup(tabs = seedTabs()) {
  const g = fakeGoogle(tabs);
  const ctx = makeCtx();
  const sync = new SheetSync(ctx, new SheetsClient('SHEET', sa, g.f));
  ctx.sheets = sync;
  return { g, ctx, sync, tabs };
}

test('đọc cấu hình từ sheet: ép kiểu, sửa số 0 đầu của SĐT, bỏ ký tự trong giá', async () => {
  const { ctx, sync } = setup();
  const r = await sync.syncAll();
  assert.equal(r.ok, true, String(r.error));
  const h = getHomestay(ctx.db);
  assert.equal(h.name, 'Here Test');
  assert.equal(h.contact.phone, '0326088399');
  assert.equal(h.brandColor, '#112233');
  assert.equal(h.rooms[0].priceFromVnd, 600000);
  assert.deepEqual(h.rooms[0].amenities, ['Wifi', 'Máy chiếu']);
  assert.equal(h.rooms[1].maxGuests, null);
  assert.equal(h.faq.length, 1);
  assert.equal(h.policies.pets, 'Có, báo trước');
});

test('dữ liệu sheet sai thì giữ bản cũ và báo lỗi', async () => {
  const tabs = seedTabs();
  for (let i = 3; i <= 6; i++) tabs.Rooms.push([`R${i}`, `Phòng ${i}`, '2', '1', '', '', '']); // 6 phòng, vượt tối đa 4
  const { ctx, sync } = setup(tabs);
  const before = getHomestay(ctx.db).name;
  const r = await sync.syncAll();
  assert.equal(r.ok, false);
  assert.match(r.error!, /chưa hợp lệ/);
  assert.equal(getHomestay(ctx.db).name, before);
  assert.equal(sync.lastError, r.error);
});

test('booking: đẩy lên sheet, chủ đổi status trên sheet thì app nhận lại, đổi ở app thì ghi lên sheet', async () => {
  const { ctx, sync, tabs } = setup();
  await sync.syncAll();
  const { booking } = createBooking(ctx, { checkIn: '2026-06-15', checkOut: '2026-06-17', guestCount: 2, customerName: 'Nguyễn A', contact: '0912345678', consent: true });
  await sync.syncBookings();
  const row = tabs.Bookings.find((r) => r[0] === booking.id)!;
  assert.ok(row, 'booking phải xuất hiện trên sheet');
  assert.equal(row[2], 'pending');
  assert.equal(row[8], '0912345678'); // giữ số 0 đầu

  row[2] = 'contacted'; // chủ sửa trên sheet
  await sync.syncBookings();
  assert.equal((ctx.db.prepare('SELECT status FROM bookings WHERE id = ?').get(booking.id) as any).status, 'contacted');

  updateBookingStatus(ctx, booking.id, 'closed'); // đổi ở app
  await sync.syncBookings();
  assert.equal(tabs.Bookings.find((r) => r[0] === booking.id)![2], 'closed');
  assert.equal(tabs.Bookings.filter((r) => r[0] === booking.id).length, 1, 'không tạo dòng trùng');
});

test('admin sửa cấu hình: ghi lên sheet trước; sheet lỗi thì 502 và không đổi bản local', async () => {
  const { g, ctx, sync, tabs } = setup();
  await sync.syncAll();
  const s = await startServer(ctx);
  try {
    const login = await fetch(s.base + '/api/admin/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) });
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    const cfg = await (await fetch(s.base + '/api/admin/config', { headers: { cookie } })).json();
    cfg.rooms[0].priceFromVnd = 777000;
    const ok = await fetch(s.base + '/api/admin/config', { method: 'PUT', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(cfg) });
    assert.equal(ok.status, 200);
    assert.equal(tabs.Rooms[1][3], '777000');
    assert.equal(getHomestay(ctx.db).rooms[0].priceFromVnd, 777000);

    g.fail(true);
    cfg.rooms[0].priceFromVnd = 1;
    const bad = await fetch(s.base + '/api/admin/config', { method: 'PUT', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(cfg) });
    assert.equal(bad.status, 502);
    assert.equal(getHomestay(ctx.db).rooms[0].priceFromVnd, 777000);

    const syncRes = await fetch(s.base + '/api/admin/sync', { method: 'POST', headers: { cookie } });
    assert.equal(syncRes.status, 502);
  } finally { s.close(); sync.stop(); }
});

test('homestayFromRows báo lỗi rõ khi thiếu tên', () => {
  assert.throws(() => homestayFromRows([['key', 'value']], [['id']], [['q']]), /name/);
});

test('widget.* trên sheet: đọc đúng, dòng thiếu dùng mặc định, ghi lại đủ', async () => {
  const tabs = seedTabs();
  tabs.Homestay.push(['widget.position', 'left'], ['widget.buttonLabel', ''], ['widget.quickReplies', 'Giá?, Phòng trống?'], ['widget.teaser', 'FALSE']);
  const { ctx, sync } = setup(tabs);
  assert.equal((await sync.syncAll()).ok, true);
  const w = getHomestay(ctx.db).widget;
  assert.deepEqual([w.position, w.buttonLabel, w.quickReplies, w.teaser], ['left', '', ['Giá?', 'Phòng trống?'], false]);
  assert.equal(w.agentRole, 'Trợ lý ảo của homestay', 'thiếu dòng thì dùng mặc định');
  const h = getHomestay(ctx.db);
  h.widget.agentName = 'Trợ lý X';
  await sync.saveConfig(h);
  assert.ok(tabs.Homestay.some((r) => r[0] === 'widget.agentName' && r[1] === 'Trợ lý X'));
});
