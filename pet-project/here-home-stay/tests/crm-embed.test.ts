import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PASSWORD, makeCtx, say, startServer } from './helpers.js';
import { seedIfEmpty, getHomestay } from '../src/knowledge.js';
import { checkAvailability, lookupBookings, cancelBooking, testCrm } from '../src/availability.js';
import { createBooking } from '../src/bookings.js';

// App thật + CRM nhúng thật (here-vt-crm, ghi vào thư mục tạm). Chủ thao tác qua /crm/api như trên giao diện admin.
const dir = mkdtempSync(join(tmpdir(), 'crm-'));
const ctx = makeCtx({ DATABASE_PATH: join(dir, 'h.sqlite') });
seedIfEmpty(ctx.db, 'data/homestay.herevt.json', true);
const srv = await startServer(ctx);
after(() => srv.close());
const crm = ctx.crm!;
let cookie = '';
const admin = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(srv.base + path, { method, headers: { 'content-type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => ({})) as any, setCookie: r.headers.get('set-cookie') };
};
const login = await admin('POST', '/api/admin/login', { password: PASSWORD });
cookie = (login.setCookie ?? '').split(';')[0];
const room = (a: any, name: string) => a.rooms.find((r: any) => r.name === name);

test('CRMX-01 CRM nhúng nạp được, admin "kiểm tra kết nối" dùng CRM nhúng', async () => {
  assert.ok(crm);
  const t = await testCrm(ctx.db, ctx.fetchImpl, crm);
  assert.equal(t.ok, true, JSON.stringify(t));
});

test('CRMX-02 chủ khoá phòng ở CRM: chat báo kín, nguồn crm', async () => {
  const before = await checkAvailability(ctx.db, '2027-03-15', '2027-03-17', 2, fetch, crm);
  assert.equal(before.source, 'crm'); assert.equal(room(before, 'Bãi Trước').available, true);
  const k = await admin('POST', '/crm/api/admin/blocks', { room: 'BAI_TRUOC', from: '2027-03-15', to: '2027-03-17' });
  assert.equal(k.status, 200, JSON.stringify(k.json));
  const r = await say(ctx, null, 'ngày 15/03/2027 đến 17/03/2027 còn phòng không');
  assert.equal(r.source, 'crm'); assert.match(r.reply, /Bãi Trước: đã kín/); assert.doesNotMatch(r.reply, /chưa nối lịch thật/);
});

test('CRMX-03 chủ tạo đơn tay ở CRM: chat thấy phòng kín', async () => {
  const b = await admin('POST', '/crm/api/admin/bookings', { room: 'BAI_SAU', check_in: '2027-03-20', check_out: '2027-03-22', guests: 2, customer_name: 'Khach CRM', customer_phone: '0987654321' });
  assert.equal(b.status, 200, JSON.stringify(b.json));
  const a = await checkAvailability(ctx.db, '2027-03-20', '2027-03-22', 2, fetch, crm);
  assert.equal(room(a, 'Bãi Sau').available, false); assert.equal(room(a, 'Bãi Dứa').available, true);
});

test('CRMX-04 sửa phòng ở CRM: chat đổi sức chứa, giá, và kiểm tra khách theo số mới', async () => {
  const u = await admin('POST', '/crm/api/admin/rooms/BAI_DAU', { max_guests: 4, price_weekday: 900000, max_guests_confirmed: true });
  assert.equal(u.status, 200, JSON.stringify(u.json));
  await new Promise((r) => setTimeout(r, 30)); // đồng bộ chạy khi response kết thúc
  const h = getHomestay(ctx.db).rooms.find((r) => r.id === 'BAI_DAU')!;
  assert.equal(h.maxGuests, 4); assert.equal(h.priceFromVnd, 900000);
  const a = await say(ctx, null, 'phòng Bãi Dâu nhận mấy khách, giá bao nhiêu');
  assert.match(a.reply, /tối đa 4 khách/); assert.match(a.reply, /900\.000đ/);
});

test('CRMX-05 đơn tạo từ chat sang CRM; tra cứu và hủy qua CRM', async () => {
  const { booking } = createBooking(ctx, { roomId: 'BAI_DUA', checkIn: '2027-04-10', checkOut: '2027-04-12', guestCount: 2, customerName: 'Khach Chat', contact: '0911222333', consent: true });
  assert.ok(booking.id);
  const l = await lookupBookings(ctx.db, '0911222333', fetch, crm);
  assert.equal(l.source, 'crm'); assert.equal(l.found.length, 1); assert.equal(l.found[0].room, 'Bãi Dứa');
  const bad = await cancelBooking(ctx.db, l.found[0].id, '0900000000', fetch, crm);
  assert.equal(bad.ok, false); assert.equal(bad.handoff, true);
  const ok = await cancelBooking(ctx.db, l.found[0].id, '0911222333', fetch, crm);
  assert.equal(ok.ok, true); assert.equal(ok.source, 'crm');
  const a = await checkAvailability(ctx.db, '2027-04-10', '2027-04-12', 2, fetch, crm);
  assert.equal(room(a, 'Bãi Dứa').available, true);
});

test('CRMX-06 số điện thoại chưa có đơn: trả rỗng, không báo lỗi', async () => {
  const l = await lookupBookings(ctx.db, '0999999999', fetch, crm);
  assert.deepEqual(l.found, []); assert.equal(l.error, undefined);
});

test('CRMX-07 mỗi câu trả lời lưu thời gian từng chặng; admin xem được từng câu và trung bình', async () => {
  const r = await say(ctx, null, 'ngày 15/03/2027 đến 17/03/2027 còn phòng không');
  const d = await admin('GET', `/api/admin/conversations/${r.conversationId}`);
  const m = d.json.messages.find((x: any) => x.role === 'assistant');
  assert.ok(m.timings, 'có timings'); assert.ok('code' in m.timings && 'crm' in m.timings);
  assert.ok(m.timings.code + m.timings.crm >= 0);
  const s = await admin('GET', '/api/admin/chat-stats?days=1');
  assert.ok(s.json.stages.all.n >= 1); assert.ok('crm' in s.json.stages.all.stages);
});

test('CRMX-07b admin xem thông tin khách bot đang nhớ: chi tiết hội thoại và dòng tóm tắt ở danh sách', async () => {
  const r = await say(ctx, null, 'nhà mình 2 người, sđt 0911222444');
  const d = await admin('GET', `/api/admin/conversations/${r.conversationId}`);
  assert.equal(d.json.conversation.customer.guests, 2); assert.equal(d.json.conversation.customer.contact, '0911222444');
  assert.equal(d.json.conversation.draft, undefined, 'không trả nguyên draft');
  const l = await admin('GET', '/api/admin/conversations?limit=50');
  assert.match(l.json.conversations.find((c: any) => c.id === r.conversationId).info, /2 khách · SĐT 0911222444/);
});

test('CRMX-08 ảnh phòng từ CRM hiện trên thẻ phòng của chat (đường dẫn /img/ trên domain chat), ảnh minh họa có nhãn', async () => {
  const h = getHomestay(ctx.db);
  const dua = h.rooms.find((r) => r.name === 'Bãi Dứa')!, truoc = h.rooms.find((r) => r.name === 'Bãi Trước')!;
  assert.equal(dua.crmPhoto, '/img/photo-bai-dua-desk.jpg'); assert.equal(dua.photoIllustrative, false);
  assert.equal(truoc.crmPhoto, '/img/photo-bai-truoc.jpg'); assert.equal(truoc.photoIllustrative, true);
  const r: any = await say(ctx, null, 'Xem các phòng');
  assert.ok(r.cards?.items?.length >= 4, JSON.stringify(r).slice(0, 300));
  const c = (n: string) => r.cards.items.find((x: any) => x.name === n);
  assert.equal(c('Bãi Dứa').photo, '/img/photo-bai-dua-desk.jpg'); assert.ok(!c('Bãi Dứa').illustrative);
  assert.equal(c('Bãi Trước').photo, '/img/photo-bai-truoc.jpg'); assert.equal(c('Bãi Trước').illustrative, true);
  const img = await fetch(srv.base + '/img/photo-bai-truoc.jpg');
  assert.equal(img.status, 200); assert.match(img.headers.get('content-type') ?? '', /image/);
});

test('CRMX-09 đặt qua chat: xác nhận ngay trên lịch, không chờ chủ nhà', async () => {
  let id: string | null = null, reply = '';
  for (const m of ['đặt phòng ngày 10/05/2027 đến 12/05/2027 2 khách', 'Bãi Dứa', 'đồng ý', 'Khách Thử', '0911222555']) {
    const r = await say(ctx, id, m); id = r.conversationId; reply = r.reply;
  }
  assert.match(reply, /đặt phòng thành công/); assert.match(reply, /HR\d+/); assert.doesNotMatch(reply, /chờ/);
  const d = await admin('GET', '/crm/api/dashboard');
  const b = d.json.bookings.find((x: any) => x.customer_phone === '0911222555');
  assert.equal(b.status_code, 'confirmed'); assert.equal(d.json.requests, undefined);
  assert.match((await say(ctx, id, 'đơn của mình xác nhận chưa')).reply, /đã xác nhận/);
});

test('CRMX-10 phòng vừa bị người khác lấy: không báo thành công, không ghi đơn treo', async () => {
  const args = { roomId: 'BAI_SAU', checkIn: '2027-05-20', checkOut: '2027-05-22', guestCount: 2, customerName: 'A', consent: true };
  createBooking(ctx, { ...args, contact: '0911222666' });
  assert.throws(() => createBooking(ctx, { ...args, contact: '0911222777' }), /không trống/);
  assert.equal((ctx.db.prepare('SELECT COUNT(*) n FROM bookings WHERE contact = ?').get('0911222777') as any).n, 0);
});

test('CRMX-LIVE2 test lần 2 trên live: phòng đã kín, đặt 2 phòng cho 4 khách, "thứ 7 này có phòng không"', async () => {
  const k = await admin('POST', '/crm/api/admin/blocks', { room: 'BAI_DAU', from: '2027-04-08', to: '2027-04-10' });
  assert.equal(k.status, 200, JSON.stringify(k.json));
  let r = await say(ctx, null, 'đặt Bãi Dâu 08-10/04/2027 cho 2 người');
  assert.match(r.reply, /Bãi Dâu đã kín/); assert.doesNotMatch(r.reply, /đồng ý để lại/);
  assert.match(r.reply, /Bãi Trước/);
  r = await say(ctx, r.conversationId, 'Bãi Trước');
  assert.match(r.reply, /Bãi Trước/); assert.doesNotMatch(r.reply, /Bãi Dâu/);

  r = await say(ctx, null, 'a muốn đặt Bãi Trước 12/4/2027 đến 14/4/2027 cho 4 người');
  r = await say(ctx, r.conversationId, 'lấy thêm Bãi Dứa');
  assert.doesNotMatch(r.reply, /chưa thấy phòng nào trống/); assert.match(r.reply, /Bãi Trước \+ Bãi Dứa/);

  r = await say(ctx, null, 'thứ 7 này có phòng không em');
  assert.match(r.source, /^(crm|avail_local)$/, r.reply); // đồng hồ test khác lịch CRM: chỉ cần tra lịch 1 đêm, không liệt kê phòng assert.match(r.reply, /Em đang xem 1 đêm/); assert.doesNotMatch(r.reply, /homestay có 4 phòng/);
});

test('CRMX-PICKED đã chọn Bãi Dâu và phòng còn trống: chỉ báo Bãi Dâu còn trống, không chèn thẻ các phòng khác', async () => {
  let r = await say(ctx, null, 'Đặt phòng Bãi Dâu');
  r = await say(ctx, r.conversationId, '2 khách');
  r = await say(ctx, r.conversationId, '20/5/2027 đến 21/5/2027');
  assert.match(r.reply, /Bãi Dâu còn trống/); assert.doesNotMatch(r.reply, /các phòng còn trống/);
  assert.ok(!r.cards, 'không có thẻ phòng');
});
