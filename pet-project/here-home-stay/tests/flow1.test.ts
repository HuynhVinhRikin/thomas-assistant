import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeCtx, say } from './helpers.js';
import { seedIfEmpty } from '../src/knowledge.js';

const herevt = () => { const ctx = makeCtx(); seedIfEmpty(ctx.db, 'data/homestay.herevt.json', true); return ctx; };
const run = async (ctx: ReturnType<typeof herevt>, msgs: string[]) => {
  let id: string | null = null; let last: any;
  for (const m of msgs) { last = await say(ctx, id, m); id = last.conversationId; }
  return { last, id: id! };
};

test('FLOW-01 số khách vượt sức chứa phòng đã chọn bị từ chối, không tạo yêu cầu', async () => {
  const ctx = herevt();
  const { last } = await run(ctx, ['đặt phòng Bãi Trước 10/03/2027 đến 12/03/2027 cho 6 người']);
  assert.match(last.reply, /tối đa 2 khách/);
  assert.match(last.reply, /liên hệ chủ homestay/);
  assert.equal(last.state, 'collecting_booking');
  const r2 = await say(ctx, last.conversationId, '2 người');
  assert.match(r2.reply, /đồng ý để lại tên/);
  assert.equal((ctx.db.prepare('SELECT COUNT(*) n FROM bookings').get() as any).n, 0);
});

test('FLOW-02 không chọn phòng nhưng vượt mọi phòng cũng bị từ chối', async () => {
  const { last } = await run(herevt(), ['đặt phòng 10/03/2027 đến 12/03/2027 cho 9 khách']);
  assert.match(last.reply, /Mỗi phòng bên em nhận tối đa 2 khách/);
});

test('FLOW-03 API đặt phòng công khai cũng chặn vượt sức chứa', async () => {
  const { createBooking } = await import('../src/bookings.js');
  const ctx = herevt();
  assert.throws(() => createBooking(ctx, { checkIn: '2027-03-10', checkOut: '2027-03-12', guestCount: 6, roomId: 'BAI_TRUOC', customerName: 'A', contact: '0912345678', consent: true }), /tối đa 2 khách/);
});

test('FLOW-04 nhập SĐT sai thì báo rõ và vẫn hỏi lại, rồi nhận số đúng', async () => {
  const ctx = herevt();
  const { last, id } = await run(ctx, ['đặt phòng Bãi Dứa 05/04/2027 đến 07/04/2027 2 khách', 'đồng ý', 'Trần Bình', '12345']);
  assert.match(last.reply, /Số điện thoại chưa đúng/);
  const r2 = await say(ctx, id, 'abc');
  assert.match(r2.reply, /Số điện thoại chưa đúng/);
  const r3 = await say(ctx, id, '0933445566');
  assert.equal(r3.state, 'booking_requested');
});

test('FLOW-05 lọc phòng theo nhu cầu: rẻ nhất, có tiện nghi, không đoán khi không có', async () => {
  const ctx = herevt();
  const cheap = await say(ctx, null, 'phòng nào rẻ nhất vậy');
  assert.match(cheap.reply, /giá thấp nhất/);
  assert.match(cheap.reply, /Bãi Dứa/);
  assert.doesNotMatch(cheap.reply, /Bãi Trước/);
  const proj = await say(ctx, null, 'phòng nào có máy chiếu?');
  assert.match(proj.reply, /có máy chiếu: Bãi Dứa/);
  // phòng chưa xác nhận tiện nghi: nói chưa xác nhận, không ngầm hiểu là không có
  assert.match(proj.reply, /Bãi Sau[^\n]*chưa xác nhận/);
  const none = await say(ctx, null, 'phòng nào có hồ bơi riêng?');
  assert.match(none.reply, /chưa thấy phòng nào ghi/);
});

test('FLOW-06 đòi gặp nhân viên được ghi nhận cho chủ nhà', async () => {
  const ctx = herevt();
  const r = await say(ctx, null, 'cho mình gặp nhân viên');
  assert.match(r.reply, /ghi nhận/);
  assert.ok(r.handoff);
  const row = ctx.db.prepare('SELECT human_requested_at h FROM conversations WHERE id = ?').get(r.conversationId) as any;
  assert.ok(row.h);
});

test('FLOW-07 "đặt thêm một phòng nữa" sau khi đã đặt thì mở luồng đặt mới', async () => {
  const ctx = herevt();
  const { id } = await run(ctx, ['đặt phòng Bãi Dâu 01/05/2027 đến 03/05/2027 2 khách', 'đồng ý', 'Vũ Lan', '0955667788']);
  const r = await say(ctx, id, 'cho mình đặt thêm một phòng nữa');
  assert.equal(r.state, 'collecting_booking');
});

test('FLOW-08 chỉ xin hotline thì không ghi nhận là cần gặp người; hỏi "còn không" thì xin ngày; tiện nghi hiện có dấu', async () => {
  const ctx = herevt();
  const hot = await say(ctx, null, 'cho mình xin hotline với');
  assert.match(hot.reply, /hotline/);
  assert.equal((ctx.db.prepare('SELECT human_requested_at h FROM conversations WHERE id = ?').get(hot.conversationId) as any).h, null);
  const avail = await say(ctx, null, 'phòng bãi sau còn không bạn');
  assert.match(avail.reply, /Bãi Sau còn trống không/);
  const proj = await say(ctx, null, 'phòng nào có máy chiếu?');
  assert.match(proj.reply, /có máy chiếu/);
});
