// Hồi quy theo báo cáo UAT Here Vũng Tàu 01/01/2027 (HERE-01 … HERE-10). Dữ liệu: data/homestay.herevt.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { saveHomestay } from '../src/knowledge.js';
import { plausiblePhone } from '../src/bookings.js';
import { makeCtx, say } from './helpers.js';

const here = JSON.parse(readFileSync(new URL('../data/homestay.herevt.json', import.meta.url), 'utf8'));
const ctxHere = () => { const c = makeCtx(); saveHomestay(c.db, here); return c; };
const run = async (msgs: string[]) => { const ctx = ctxHere(); let id: string | null = null; const out: any[] = []; for (const m of msgs) { const r: any = await say(ctx, id, m); id = r.conversationId; out.push(r); } return out; };

test('HERE-01 "Hỏi phòng trống" là tra lịch, không mở luồng đặt', async () => {
  const [a] = await run(['Hỏi phòng trống']);
  assert.notEqual(a.state, 'collecting_booking');
  assert.match(a.reply, /ngày nhận phòng.*số khách/);
  const [, b] = await run(['Hỏi phòng trống', '20/02/2099 đến 22/02/2099, 2 khách']);
  assert.match(b.reply, /20\/02\/2099 → 22\/02\/2099/); assert.notEqual(b.state, 'collecting_booking');
});

test('HERE-02/03 hỏi một phòng cụ thể: không hỏi lại, nói đúng phòng đó trước', async () => {
  const [a] = await run(['Mình chỉ muốn hỏi phòng trống thôi, 8/1/2099 đến 10/1/2099, 2 người, phòng Bãi Dứa còn không và tổng bao nhiêu?']);
  assert.match(a.reply.split('\n')[1], /Bãi Dứa/);
  assert.doesNotMatch(a.reply, /cho em xin ngày|đi mấy khách/);
});

test('HERE-04 "Trước khi đồng ý, …?" không phải sự đồng ý: trả lời rồi hỏi lại đồng ý', async () => {
  const [, b, c] = await run(['đặt phòng Bãi Dứa 12/01/2099 đến 14/01/2099 2 khách', 'Trước khi đồng ý, tổng tiền phòng Bãi Dứa 2 đêm là bao nhiêu?', 'nếu đồng ý thì sao']);
  assert.doesNotMatch(b.reply, /xin tên/); assert.match(b.reply, /đồng ý để lại tên/);
  assert.doesNotMatch(c.reply, /xin tên/);
  for (const m of ['chưa đồng ý', 'không đồng ý']) { const [, x] = await run(['đặt phòng Bãi Dứa 12/01/2099 đến 14/01/2099 2 khách', m]); assert.notEqual(x.state, 'collecting_booking', m); }
  const [, ok] = await run(['đặt phòng Bãi Dứa 12/01/2099 đến 14/01/2099 2 khách', 'đồng ý']);
  assert.match(ok.reply, /tên/);
});

test('HERE-05 xem chi tiết phòng đủ tiện nghi; câu gộp bếp + đậu xe + giặt sấy + địa chỉ không sót ý', async () => {
  const [a] = await run(['Cho mình xem chi tiết phòng Bãi Dứa']);
  for (const k of [/máy chiếu/i, /bàn làm việc/i, /cây xanh/i, /vệ sinh chung|WC: Dùng chung/i, /giặt sấy/i, /ban công/i]) assert.match(a.reply, k);
  const [b] = await run(['Nhà có bếp không, chỗ đậu xe thế nào, có giặt sấy không và địa chỉ ở đâu?']);
  for (const k of [/bếp/, /ô tô|đậu/, /giặt/, /444|Trần Phú/]) assert.match(b.reply, k);
});

test('HERE-06/08 nêu tiện nghi mong muốn (Việt hoặc Anh): gợi ý đúng phòng, nói WC và giá', async () => {
  const [a] = await run(['Mình đi 2 người, thích phòng có máy chiếu và bàn làm việc, nhà vệ sinh riêng hay chung vậy? Giá bao nhiêu?']);
  assert.match(a.reply, /Bãi Dứa/); assert.match(a.reply, /chung/); assert.match(a.reply, /550\.000/);
  const [b] = await run(['Hi, do you have a room with a projector and private bathroom? How much is it per night?']);
  assert.match(b.reply, /Bãi Dứa/); assert.match(b.reply, /000đ/); assert.doesNotMatch(b.reply, /chỉ hỗ trợ/);
});

test('HERE-07 "chưa đặt, chỉ hỏi" chính sách: không mở luồng đặt, trả từng ý', async () => {
  const [a] = await run(['Mình chưa đặt phòng, chỉ hỏi giờ nhận/trả phòng, có cho mang thú cưng và tiền cọc bao nhiêu?']);
  assert.notEqual(a.state, 'collecting_booking');
  for (const k of [/giờ nhận/, /thú cưng/, /đặt cọc/]) assert.match(a.reply, k);
  assert.match(a.reply, /0326 088 399/);
});

test('HERE-09 11 người thuê nguyên căn: báo tối đa 10, không vào luồng đặt từng phòng', async () => {
  const [a] = await run(['Nhóm mình có 11 người lớn, muốn thuê nguyên căn. Có đủ chỗ không và giá bao nhiêu?']);
  assert.match(a.reply, /tối đa 10 người/); assert.match(a.reply, /11/);
  assert.notEqual(a.state, 'collecting_booking'); assert.doesNotMatch(a.reply, /mỗi phòng/i);
});

test('HERE-10 số điện thoại giả bị từ chối trước khi tra', async () => {
  for (const p of ['0000000000', '0111111111', '0123456789']) assert.equal(plausiblePhone(p), false, p);
  for (const p of ['0912345678', '0326088399', '0987654321', '84912345678']) assert.equal(plausiblePhone(p), true, p);
  const [, b] = await run(['mình muốn tra cứu phòng đã đặt', '0000000000']);
  assert.match(b.reply, /chưa hợp lệ/); assert.doesNotMatch(b.reply, /không thấy đơn/);
});

test('Không lộ "(bản DEMO)" / "[SỐ MẪU, chưa xác nhận]" cho khách, kể cả dữ liệu cũ trong CSDL', async () => {
  const ctx = makeCtx();
  const old = JSON.parse(JSON.stringify(here));
  old.greeting = 'Xin chào! Em là trợ lý của Here Vũng Tàu (bản DEMO). Anh/chị cần gì ạ?';
  old.rooms[0].description = 'Giá cuối tuần 800.000đ, lễ 1.000.000đ [SỐ MẪU, chưa xác nhận]. Sức chứa là số mẫu.';
  saveHomestay(ctx.db, old);
  const { getHomestay } = await import('../src/knowledge.js');
  const h = getHomestay(ctx.db);
  assert.doesNotMatch(h.greeting, /DEMO/i);
  assert.doesNotMatch(h.rooms[0].description, /SỐ MẪU|số mẫu/);
  const r: any = await say(ctx, null, 'cho mình xem các phòng');
  assert.doesNotMatch(r.reply, /DEMO|SỐ MẪU|số mẫu/i);
});

test('"chủ home là ai" giữa lúc đặt phòng: trả bằng dữ liệu (không bịa tên), rồi hỏi tiếp bước đặt', async () => {
  const ctx = ctxHere();
  for (const q of ['chủ home là ai', 'chủ nhà tên gì vậy', 'ai quản lý homestay']) {
    const r: any = await say(ctx, null, q);
    assert.equal(r.source, 'data', q); assert.match(r.reply, /chủ homestay trực tiếp quản lý/, q);
  }
  let r: any = await say(ctx, null, 'đặt phòng');
  for (const m of ['18/1', '19/1', '2 khách']) r = await say(ctx, r.conversationId, m);
  r = await say(ctx, r.conversationId, 'chủ home là ai');
  assert.match(r.reply, /chủ homestay trực tiếp quản lý/); assert.match(r.reply, /đồng ý/);
});

test('Thuộc tính phòng đọc từ TRƯỜNG dữ liệu: WC, tiện nghi; phòng chưa xác nhận thì nói chưa xác nhận (CONV-01)', async () => {
  const ctx = ctxHere();
  const cases: [string, RegExp, RegExp?][] = [
    ['Bãi Dứa wc riêng hay chung vậy e', /nhà vệ sinh dùng chung/, /riêng/],
    ['Ủa Bãi Dứa có máy chiếu mà đúng k? wc riêng hả e', /dùng chung, không phải riêng; có máy chiếu/],
    ['phòng nào có máy chiếu vậy e', /có máy chiếu: Bãi Dứa/, /máy chiếu vậy e/],
    ['Bãi Dâu có máy chiếu thật hả e?', /chưa được xác nhận/, /có máy chiếu\./],
    ['phòng nào wc riêng', /chưa có phòng nào được xác nhận có nhà vệ sinh riêng/],
    ['does bai dua have a private bathroom', /dùng chung/],
  ];
  for (const [q, yes, no] of cases) {
    const r: any = await say(ctx, null, q);
    assert.equal(r.source, 'data', q); assert.match(r.reply, yes, q);
    if (no) assert.doesNotMatch(r.reply, no, q);
  }
});
