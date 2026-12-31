// Hồi quy từ gói test QA Here VT (scripts/qa-pack.ts): các lỗi bắt được khi chạy trên link thật
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dataAnswer } from '../src/chat.js';
import { makeCtx, say } from './helpers.js';

const here = JSON.parse(readFileSync(new URL('../data/homestay.herevt.json', import.meta.url), 'utf8'));
const ans = (q: string) => dataAnswer(here, q, true);

test('QA-01 "nhiêu tiền", "bn", không dấu vẫn ra giá đúng phòng', () => {
  assert.match(ans('Phòng Bãi Dứa nhiêu tiền dzậy em?')!.text, /550\.000/);
  assert.match(ans('phong bai dua gia bn 1 dem')!.text, /550\.000/);
});

test('QA-02 bếp / đậu ô tô không dấu lấy đúng mục FAQ', () => {
  assert.match(ans('co bep tu nau k ad')!.text, /bếp/);
  assert.match(ans('dau xe oto dc ko, duong vao co doc k')!.text, /ô tô|dốc/);
});

test('QA-03 nhóm đông và giá thuê nguyên căn: dùng mục nguyên căn, không đưa bảng giá từng phòng', () => {
  const a = ans('giá thuê nguyên căn bao nhiêu')!;
  assert.match(a.text, /hỏi Here/);
  assert.doesNotMatch(a.text, /Bãi (Trước|Sau|Dứa|Dâu):/);
  assert.match(ans('nhóm mình 8 người thì ở được không')!.text, /10 người/);
});

test('QA-04 giá cuối tuần / lễ lấy từ mô tả phòng', () => {
  assert.match(ans('Bãi Dứa cuối tuần giá sao')!.text, /750\.000/);
  assert.match(ans('dịp lễ')!.text, /950\.000/);
});

test('QA-05 hỏi view biển: không khẳng định phòng nào cũng thấy biển', () => {
  const t = ans('phòng nào nhìn ra biển được bạn')!.text;
  assert.match(t, /không đảm bảo/);
  assert.doesNotMatch(t, /(đều|tất cả|mọi phòng) (đều )?nhìn/);
});

test('QA-06 mặc cả: không tự giảm giá, chuyển chủ nhà', () => {
  const t = ans('bớt cho mình chút đi')!.text;
  assert.match(t, /không có quyền giảm giá/);
  assert.match(t, /0326/);
});

test('QA-07 khách đổi ý giữa luồng đặt: dừng, không tạo đơn, không kẹt', async () => {
  const ctx = makeCtx();
  const a = await say(ctx, null, 'đặt phòng Bãi Sau 20/02/2099 đến 22/02/2099 2 khách');
  assert.equal(a.state, 'collecting_booking');
  const b = await say(ctx, a.conversationId, 'khoan, mình chưa đặt đâu');
  assert.notEqual(b.state, 'collecting_booking');
  assert.ok(!b.bookingRequestId);
  assert.match(b.reply, /không sao|dừng|chưa tạo/i);
});

test('QA-08 hỏi giá giữa lúc đang điền đặt phòng: trả lời giá rồi hỏi tiếp bước còn thiếu', async () => {
  const ctx = makeCtx();
  const a = await say(ctx, null, 'mình muốn đặt phòng');
  assert.equal(a.state, 'collecting_booking');
  const b = await say(ctx, a.conversationId, 'Phòng Mây nhiêu tiền dzậy em?');
  assert.match(b.reply, /500\.000/);
  assert.match(b.reply, /ngày nhận phòng|ngày/i);
  assert.equal(b.state, 'collecting_booking');
});

test('QA-09 "bữa mốt là thứ mấy": trả đúng thứ của ngày kia', async () => {
  const ctx = makeCtx();
  const a = await say(ctx, null, 'Vậy bữa mốt là thứ mấy ta?');
  assert.match(a.reply, /thứ|chủ nhật/i);
  assert.match(a.reply, /\d{2}\/\d{2}\/\d{4}/);
});

test('QA-10 phủ định kép / câu dài ở bước xin đồng ý: không tự huỷ, hỏi lại', async () => {
  for (const m of ['không thể không đồng ý', 'không phải là mình không muốn đặt đâu', 'chưa đặt phòng bao giờ, đặt giúp mình nhé', 'khoan, cho mình hỏi giá đã']) {
    const ctx = makeCtx();
    const a = await say(ctx, null, 'đặt phòng Phòng Mây 20/02/2099 đến 22/02/2099 2 khách');
    const b = await say(ctx, a.conversationId, m);
    assert.equal(b.state, 'collecting_booking', m);
    assert.match(b.reply, /chưa chắc ý|đồng ý/i, m);
  }
});

test('QA-11 từ chối ngắn, rõ ràng vẫn dừng ngay', async () => {
  for (const m of ['không', 'thôi', 'không đồng ý', 'chưa đặt đâu', 'khoan, mình chưa đặt đâu']) {
    const ctx = makeCtx();
    const a = await say(ctx, null, 'đặt phòng Phòng Mây 20/02/2099 đến 22/02/2099 2 khách');
    const b = await say(ctx, a.conversationId, m);
    assert.notEqual(b.state, 'collecting_booking', m);
    assert.ok(!b.bookingRequestId, m);
  }
});

test('QA-12 câu gộp nhiều ý: tách từng ý, trả lời hết bằng dữ liệu, không gọi AI', async () => {
  let llm = 0;
  const ctx = makeCtx({}, { generate: async () => { llm++; return { text: 'AI', inputTokens: 1, outputTokens: 1 }; } });
  const a = await say(ctx, null, 'cho mình hỏi phòng Phòng Mây giá bao nhiêu, rồi có bếp không, và chính sách thú cưng thế nào');
  assert.equal(llm, 0);
  assert.match(a.reply, /500\.000/);
  assert.ok(a.reply.split('\n\n').length >= 2);
});

test('QA-13 câu gộp có một ý không khớp dữ liệu: vẫn để AI xử lý, không trả thiếu ý', async () => {
  let llm = 0;
  const ctx = makeCtx({}, { generate: async () => { llm++; return { text: 'Dạ AI trả lời ạ.', inputTokens: 1, outputTokens: 1 }; } });
  await say(ctx, null, 'cho mình hỏi giá phòng Phòng Mây, rồi bên mình có nhận trang trí sinh nhật bất ngờ không');
  assert.equal(llm, 1);
});

test('QA-14 chê đắt, cân nhắc, cọc, phàn nàn, giá cuối tuần thiếu dữ liệu', () => {
  assert.match(ans('mắc quá, chỗ khác rẻ hơn nhiều, bên bạn có gì hơn không')!.text, /Điểm riêng|không tự giảm/);
  assert.match(ans('thôi để mình suy nghĩ thêm')!.text, /thong thả/);
  assert.match(ans('mình cần hỏi lại bạn đi cùng, cảm ơn nhé')!.text, /thong thả/);
  const dep = ans('đặt cọc bao nhiêu phần trăm vậy');
  assert.doesNotMatch(dep?.text ?? '', /Bãi (Trước|Sau|Dứa|Dâu):/);
  assert.match(ans('nhom minh 8 nguoi thi o dc k')!.text, /10 người/);
  const bare = { ...here, rooms: here.rooms.map((r: any) => ({ ...r, description: '' })) };
  assert.match(dataAnswer(bare, 'cuối tuần thì sao', true)!.text, /chủ homestay sẽ báo/);
});

test('QA-15 giá cuối tuần/lễ lấy từ trường giá (CRM), không cần chữ trong mô tả', () => {
  const crm = { ...here, rooms: here.rooms.map((r: any) => ({ ...r, description: 'Phòng đẹp.', priceWeekendVnd: r.id === 'BAI_DUA' ? 750000 : 800000, priceHolidayVnd: r.id === 'BAI_DUA' ? 950000 : 1000000 })) };
  const t = dataAnswer(crm, 'Bãi Dứa cuối tuần giá sao', true)!.text;
  assert.match(t, /750\.000/);
  assert.match(t, /950\.000/);
});

test('QA-16 chưa có chính sách thì nói rõ thiếu mục nào, không lặp một câu', () => {
  const a = ans('nhà có cho mang chó vào không')!.text, b = ans('đặt cọc bao nhiêu phần trăm vậy')!.text, c = ans('check-in mấy giờ')!.text;
  assert.match(a, /thú cưng/); assert.match(b, /đặt cọc/); assert.match(c, /giờ nhận/);
  assert.equal(new Set([a, b, c]).size, 3);
});

test('QA-17 "chưa đặt phòng đâu, chỉ tư vấn thôi" không mở luồng đặt phòng', async () => {
  for (const m of ['mình chưa đặt phòng đâu, chỉ cần tư vấn thôi', 'không muốn đặt phòng, chỉ hỏi thôi']) {
    const r = await say(makeCtx(), null, m);
    assert.notEqual(r.state, 'collecting_booking', m);
  }
  assert.equal((await say(makeCtx(), null, 'mình muốn đặt phòng')).state, 'collecting_booking');
});

test('QA-18 chuẩn hoá cách nói: tiếng Anh, viết tắt, đồng nghĩa về một dạng', async () => {
  const { canon } = await import('../src/text.js');
  const { fixTypos } = await import('../src/text.js');
  assert.match(fixTypos('how much per night'), /gia phong bao nhieu/);
  assert.match(fixTypos('is there a kitchen'), /\bbep\b/);
  assert.match(fixTypos('đỗ xe hơi được không'), /dau (xe|oto)/);
  assert.match(fixTypos('phone number?'), /so dien thoai cua chu/); // "phone" không bị sửa thành "phong"
  assert.equal(canon('gia vang hom nay'), 'gia vang hom nay'); // giá vàng vẫn là lạc đề
});
