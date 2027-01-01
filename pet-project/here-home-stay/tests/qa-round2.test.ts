// Phiếu test QA (02/01/2027): 8 case chatbot fail, giữ lại làm test hồi quy. Dữ liệu Here thật, không AI, không CRM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeCtx } from './helpers.js';
import { seedIfEmpty } from '../src/knowledge.js';
import { handleChat } from '../src/chat.js';

function here() {
  const ctx = makeCtx();
  seedIfEmpty(ctx.db, 'data/homestay.herevt.json', true);
  ctx.clock = { now: () => new Date('2027-01-02T03:00:00Z') };
  let cid: string | null = null;
  return async (m: string) => { const r: any = await handleChat(ctx, { conversationId: cid, message: m }); cid = r.conversationId; return r; };
}

test('QA2-C03 xem danh sách rồi nhắn "Bãi Trước nhé e": ghi nhận phòng, hỏi ngày, không liệt kê lại', async () => {
  const say = here();
  await say('cho anh xem các phòng');
  const r = await say('Bãi Trước nhé e');
  assert.equal(r.source, 'booking'); assert.match(r.reply, /ngày nhận phòng/); assert.doesNotMatch(r.reply, /Bãi Dứa|Bãi Dâu/);
});

test('QA2-C05/C06 "08–10/01/2027" và "08-10/01" là nhận 8, trả 10 (không phải tháng 10), hỏi trống thì tra luôn', async () => {
  for (const q of ['Bãi Dâu có trống 08–10/01/2027 không em?', 'Bãi Dâu có trống 08-10/01 không em?', 'có phòng từ 8 đến 10/1 không em']) {
    const r = await here()(q);
    assert.match(r.reply, /08\/01\/2027 → 10\/01\/2027 \(2 đêm/, q);
  }
  const r = await here()('đặt phòng từ 20/6 đến 18/6');
  assert.match(r.reply, /sau ngày nhận/, '"20/6 đến 18/6": số 6 của ngày đầu không bị đọc thành khoảng 6–18');
});

test('QA2-C07/C09 đổi sang 10 người thuê nguyên căn: bỏ phòng cũ, giữ ngày; 11 người: nguyên căn tối đa 10, giữ 10', async () => {
  const say = here();
  await say('đặt Bãi Dâu 08-10/01 cho 2 người');
  let r = await say('Anh đổi kế hoạch, 10 người thuê nguyên căn');
  assert.match(r.reply, /10 khách, thuê nguyên căn/); assert.doesNotMatch(r.reply, /mấy khách|Bãi Dâu nhận tối đa/);
  r = await say('Vậy nhóm anh đổi thành 11 người được không?');
  assert.match(r.reply, /tối đa 10 khách/); assert.doesNotMatch(r.reply, /tối đa 8|mấy khách/); assert.match(r.reply, /giữ 10 khách/);
  r = await here()('nhóm 9 người có phòng không em');
  assert.match(r.reply, /nguyên căn/); assert.doesNotMatch(r.reply, /ít nhất 5 phòng/);
});

test('QA2-C10 "Có chỗ đậu ô tô không? Cho anh địa chỉ và hotline": đủ ba ý', async () => {
  const r = await here()('Có chỗ đậu ô tô không? Cho anh địa chỉ và hotline nhé');
  assert.match(r.reply, /ô tô/); assert.match(r.reply, /444\/67 Trần Phú/); assert.match(r.reply, /Hotline chủ homestay: 0326 088 399/);
  assert.equal((await here()('cho anh xin hotline')).source, 'handoff', 'chỉ xin số thì vẫn như cũ');
});

test('QA2-C14 bấm "Xem chi tiết" sau khi tra lịch: hiện chi tiết, không chọn phòng / mở luồng đặt', async () => {
  const say = here();
  await say('có phòng 08-10/01 không em');
  const r = await say('Cho mình xem chi tiết phòng Bãi Dứa');
  assert.equal(r.source, 'data'); assert.match(r.reply, /máy chiếu/i); assert.doesNotMatch(r.reply, /mấy khách|đã cập nhật/);
});

test('QA2-C23 "Mai anh đi 2 người. Mốt a về" sau lời chào: tra lịch mai → mốt, 2 khách, không chào lại', async () => {
  const say = here();
  await say('chào em');
  const r = await say('Mai anh đi 2 người. Mốt a về');
  assert.match(r.reply, /03\/01\/2027 → 04\/01\/2027 \(1 đêm, 2 khách\)/); assert.doesNotMatch(r.reply, /Xin chào|ở mấy đêm/);
});

test('QA2-H3 phòng khách hỏi đã kín: không mời đặt phòng đó, thẻ phòng chỉ có phòng còn trống', async () => {
  const say = here();
  for (const m of ['đặt Bãi Dâu 08-10/01 cho 2 người', 'đồng ý', 'Tên Lan', '0901234567']) await say(m);
  const r = await say('Bãi Dâu có trống 08-10/01 không em?');
  assert.match(r.reply, /Bãi Dâu: (đã kín|không còn|hết)/i, r.reply);
  assert.doesNotMatch(r.reply, /muốn đặt Bãi Dâu/);
  assert.ok(!r.cards || r.cards.items.every((x: any) => x.name !== 'Bãi Dâu'), 'thẻ không có Bãi Dâu');
});

test('QA2-M2P đặt nhiều phòng: "a đặt 2 phòng đc k" ở bước đồng ý hỏi thêm phòng; "lấy thêm" là thêm, "đổi qua" là đổi; đặt xong mỗi phòng một đơn', async () => {
  let say = here();
  await say('đặt Bãi Trước 3/1 đến 8/1 cho 2 người');
  let r = await say('a đặt 2 phòng đc k e');
  assert.match(r.reply, /lấy thêm phòng nào/); assert.deepEqual(r.quickReplies, ['Bãi Sau', 'Bãi Dứa', 'Bãi Dâu']);
  r = await say('Bãi Dứa');
  assert.match(r.reply, /thêm phòng Bãi Dứa/); assert.match(r.reply, /Bãi Trước \+ Bãi Dứa \(2 phòng\)/);
  for (const m of ['đồng ý', 'Tên Minh']) await say(m);
  r = await say('0901234567');
  assert.equal((r.reply.match(/BK-/g) ?? []).length, 2, r.reply);
  say = here();
  await say('đặt Bãi Trước 3/1 đến 5/1 cho 2 người');
  assert.match((await say('thôi đổi qua Bãi Dứa')).reply, /2 khách, Bãi Dứa ạ/);
  say = here();
  r = await say('đặt Bãi Trước 10/1 đến 12/1 cho 4 người');
  assert.match(r.reply, /4 khách cần 2 phòng/); assert.doesNotMatch(r.reply, /mấy khách/, 'giữ số khách, không hỏi lại');
  assert.match((await say('Bãi Sau')).reply, /4 khách, Bãi Trước \+ Bãi Sau \(2 phòng\)/);
});

test('QA2-FOCUS xem chi tiết Bãi Dâu rồi "okie a đặt phòng này": đặt Bãi Dâu, không hỏi lại chọn phòng', async () => {
  const say = here();
  await say('Cho mình xem chi tiết phòng Bãi Dâu');
  let r = await say('okie a đặt phòng này');
  assert.equal(r.source, 'booking');
  r = await say('2 khách');
  assert.doesNotMatch(r.reply, /chọn phòng nào/);
  r = await say('10/1 đến 12/1');
  assert.match(r.reply, /Bãi Dâu/); assert.doesNotMatch(r.reply, /Bãi Trước/);
  const s2 = here();
  await s2('Cho mình xem chi tiết phòng Bãi Dâu');
  await s2('đặt Bãi Trước cho a'); await s2('2 khách');
  r = await s2('10/1 đến 12/1');
  assert.match(r.reply, /Bãi Trước/, 'nêu phòng khác thì theo phòng khách nêu'); assert.doesNotMatch(r.reply, /Bãi Dâu/);
  const s3 = here();
  await s3('Cho mình xem chi tiết phòng Bãi Dâu');
  await s3('wifi mạnh không em');
  await s3('đặt phòng'); await s3('2 khách'); r = await s3('10/1 đến 12/1');
  assert.doesNotMatch(r.reply, /Bãi Dâu/, 'cách một lượt thì không tự chọn');
});

test('QA2-LIVE3 hỏi quanh homestay, "bãi sau có đông không", "không cần đâu bạn": không ra bảng giá / danh sách phòng / chỗ đậu xe', async () => {
  for (const m of ['gần đây có quán cafe ngắm hoàng hôn không em', 'có cà phê gần đó không', 'quanh đây có gì ăn ngon không', 'bãi sau có đông không em']) {
    const r = await here()(m);
    assert.match(r.reply, /Trạm Bình Minh/, m); assert.doesNotMatch(r.reply, /giá tham khảo|có 4 phòng/, m);
  }
  const r = await here()('không cần đâu bạn');
  assert.equal(r.source, 'smalltalk'); assert.doesNotMatch(r.reply, /ô tô/);
  assert.match((await here()('phòng bãi sau giá bao nhiêu')).reply, /Bãi Sau/, 'hỏi giá phòng Bãi Sau vẫn như cũ');
});

test('QA2-C03b/C15 chọn phòng thì nói rõ tên phòng; "Không" trơn ngoài luồng đặt không gọi AI', async () => {
  const say = here();
  await say('Xem các phòng');
  assert.match((await say('Bãi trước nhé e')).reply, /ghi nhận phòng Bãi Trước/);
  const s2 = here();
  await s2('Cho mình xem chi tiết phòng Bãi Dứa');
  const r = await s2('Không');
  assert.equal(r.source, 'smalltalk');
});

test('QA2-FOCUS2 xem chi tiết Bãi Dâu rồi "a chọn phòng nà": đặt Bãi Dâu, nói rõ tên phòng, không gọi AI', async () => {
  const say = here();
  await say('Cho mình xem chi tiết phòng Bãi Dâu');
  const r = await say('a chọn phòng nà');
  assert.equal(r.source, 'booking'); assert.match(r.reply, /ghi nhận phòng Bãi Dâu/); assert.doesNotMatch(r.reply, /số điện thoại/);
  const s2 = here();
  await s2('Cho mình xem chi tiết phòng Bãi Dứa');
  assert.match((await s2('phòng đó nha e')).reply, /ghi nhận phòng Bãi Dứa/);
});

test('GUARD-CONTACT AI tự xin tên/SĐT thì chặn', async () => {
  const { guardReply } = await import('../src/chat.js');
  assert.equal(guardReply('Dạ anh/chị chọn phòng nà, cho em xin tên và số điện thoại để em kiểm tra phòng ạ.'), null);
  assert.ok(guardReply('Dạ phòng Bãi Dứa có máy chiếu ạ.'));
});

test('QA-R04/R09/R15/R19 bộ mở rộng: wifi chưa có dữ liệu, "đặt 2 phòng", bãi biển đông, máy sấy tóc ≠ giặt sấy', async () => {
  let r = await here()('wifi mạnh không em');
  assert.match(r.reply, /wifi em chưa có/); assert.doesNotMatch(r.reply, /Dạ tiện nghi:/);
  r = await here()('a đặt 2 phòng được không em');
  assert.match(r.reply, /ghi nhận đặt 2 phòng/);
  r = await here()('bãi sau có đông không em');
  assert.match(r.reply, /đông hay vắng em chưa có thông tin/);
  r = await here()('phòng có máy sấy tóc không em');
  assert.match(r.reply, /máy sấy tóc/); assert.doesNotMatch(r.reply, /giặt sấy: Bãi Dứa/);
  assert.match((await here()('có máy giặt không')).reply, /giặt sấy: Bãi Dứa/, 'máy giặt vẫn như cũ');
});
