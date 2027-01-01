import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeCtx, say } from './helpers.js';
import { saveCrm } from '../src/settings.js';
import { fixTypos, isOffTopic } from '../src/text.js';

const LIVE = { LLM_MODE: 'live', LLM_PROVIDER: 'openai', LLM_MODEL: 'x', LLM_API_KEY: 'k' };
function make(fetchImpl?: typeof fetch) {
  const seen: { system: string; msgs: any[] }[] = [];
  const llm = { async generate(system: string, msgs: any[]) { seen.push({ system, msgs }); return { text: 'Dạ AI ạ.', inputTokens: 1, outputTokens: 1 }; } };
  return { ctx: makeCtx(LIVE, llm as any, fetchImpl), seen };
}

test('sửa lỗi gõ: phonhf, phìnhg, phòngm, phog -> phong; không sửa nhầm "phường"', () => {
  for (const t of ['phonhf', 'phìnhg', 'phòngm', 'phog']) assert.equal(fixTypos(t), 'phong', t);
  assert.equal(fixTypos('Phường Thử Nghiệm'), 'phuong thu nghiem');
});

test('ngoài phạm vi: thời tiết, toán, thơ, giá vàng, bitcoin không gọi AI', async () => {
  const { ctx, seen } = make();
  for (const q of ['hôm nay thời tiết thế nào', '1+1 bằng mấy', 'viết cho mình bài thơ về mùa thu', 'giá bitcoin hôm nay', 'giá vàng hôm nay bao nhiêu']) {
    const r: any = await say(ctx, null, q);
    assert.ok(['offtopic', 'data'].includes(r.source), q);
    assert.notEqual(r.source, 'data', q + ' không được ra bảng giá phòng');
    assert.equal(r.source, 'offtopic', q);
  }
  assert.equal(seen.length, 0);
  assert.equal(((await say(ctx, null, 'giá phòng bao nhiêu')) as any).source, 'data');
});

test('gõ sai dấu vẫn hiểu ý đặt / hỏi phòng trống / đổi / hủy, không gọi AI', async () => {
  const { ctx, seen } = make();
  let r: any = await say(ctx, null, 'phonhf còn trống ko'); assert.equal(r.source, 'avail_ask');
  r = await say(ctx, null, 'tôi muốn đặt phìnhg'); assert.equal(r.source, 'booking');
  r = await say(ctx, null, 'update phòngm dợi lịch'); assert.equal(r.source, 'handoff');
  r = await say(ctx, null, 'huỷ phìn'); assert.equal(r.source, 'cancel'); assert.match(r.reply, /số điện thoại/);
  r = await say(ctx, null, 'dc nuoi cho k'); assert.equal(r.source, 'data'); assert.match(r.reply, /thú cưng|chưa có thông tin/);
  r = await say(ctx, null, 'bạn là ai vậy'); assert.equal(r.source, 'data');
  assert.equal(seen.length, 0);
});

test('hỏi chính sách hủy vẫn chỉ đọc chính sách, không mở luồng hủy', async () => {
  const { ctx } = make();
  const r: any = await say(ctx, null, 'chính sách hủy phòng thế nào?');
  assert.equal(r.source, 'data');
});

test('AI: lịch sử không chứa câu mẫu của code, "Ngày hôm nay" chỉ thêm khi hỏi về ngày, câu "chưa có thông tin" trơ trọi bị thay', async () => {
  const { ctx, seen } = make();
  await say(ctx, null, 'xin chào');                                  // code trả lời
  const a: any = await say(ctx, null, 'homestay có view đẹp không nhỉ, ở tầng mấy vậy bạn?');
  assert.equal(a.source, 'llm');
  assert.equal(seen.at(-1)!.msgs.some((m) => /DEMO|Xin chào/.test(m.content) && m.role === 'assistant'), false);
  assert.doesNotMatch(seen.at(-1)!.system, /Ngày hôm nay/);
  await say(ctx, a.conversationId, 'hôm nay homestay còn tầng nào đẹp không nhỉ, cho mình biết');
  assert.match(seen.at(-1)!.system, /Ngày hôm nay/);
  const llm2 = { async generate() { return { text: 'Chưa có thông tin xác nhận.', inputTokens: 1, outputTokens: 1 }; } };
  const c2 = makeCtx(LIVE, llm2 as any);
  const r: any = await say(c2, null, 'homestay có bể bơi riêng cho trẻ em không bạn nhỉ');
  assert.equal(r.source, 'llm_guard'); assert.match(r.reply, /liên hệ/);
});

async function bookViaChat(ctx: any, phone = '0912345678') {
  let r: any = await say(ctx, null, 'đặt phòng');
  for (const m of ['20/1 đến 22/1', '2 khách', 'đồng ý', 'Nguyễn An', phone]) r = await say(ctx, r.conversationId, m);
  return r.bookingRequestId as string;
}

test('hủy đơn thật (chưa nối CRM): hỏi SĐT, đọc chính sách, khách đồng ý mới hủy', async () => {
  const { ctx } = make();
  const id = await bookViaChat(ctx);
  let r: any = await say(ctx, null, 'mình muốn hủy đơn');
  assert.equal(r.source, 'cancel');
  r = await say(ctx, r.conversationId, '0912345678');
  assert.match(r.reply, new RegExp(id)); assert.match(r.reply, /xác nhận hủy/); assert.deepEqual(r.quickReplies, ['Đồng ý hủy', 'Không hủy']);
  assert.equal((ctx.db.prepare('SELECT status FROM bookings WHERE id = ?').get(id) as any).status, 'pending', 'chưa đồng ý thì chưa hủy');
  r = await say(ctx, r.conversationId, 'Đồng ý hủy');
  assert.match(r.reply, /đã hủy đơn/);
  assert.equal((ctx.db.prepare('SELECT status FROM bookings WHERE id = ?').get(id) as any).status, 'closed');
  r = await say(ctx, null, 'mình muốn hủy đơn'); r = await say(ctx, r.conversationId, '0912345678');
  assert.match(r.reply, /không hủy qua chat được/);
});

test('hủy đơn: khách nói "không" thì giữ nguyên; sai SĐT thì không lộ đơn của người khác', async () => {
  const { ctx } = make();
  const id = await bookViaChat(ctx);
  let r: any = await say(ctx, null, 'hủy đơn'); r = await say(ctx, r.conversationId, '0987654321');
  assert.match(r.reply, /không thấy đơn/); assert.doesNotMatch(r.reply, new RegExp(id));
  r = await say(ctx, null, 'hủy đơn'); r = await say(ctx, r.conversationId, '0912345678'); r = await say(ctx, r.conversationId, 'không');
  assert.match(r.reply, /giữ nguyên/);
  assert.equal((ctx.db.prepare('SELECT status FROM bookings WHERE id = ?').get(id) as any).status, 'pending');
});

test('hủy đơn có CRM: gọi đúng cancel với SĐT chủ đơn', async () => {
  const calls: { url: string; body: any }[] = [];
  const j = (b: any, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
  const f = (async (u: any, init: any) => {
    const url = String(u);
    if (url.includes('bookings/lookup')) return j({ type: 'by_phone', bookings: [{ booking_id: 'HR1005', status_code: 'confirmed', status: 'Đã xác nhận', room_name: 'Bãi Dứa', check_in: '2027-01-14', check_out: '2027-01-17', guests: 2 }] });
    if (url.includes('/cancel')) { calls.push({ url, body: JSON.parse(init.body) }); return j({ booking_id: 'HR1005', status_code: 'cancelled', refund_note: 'Đơn chưa đóng tiền.' }); }
    return j({}, 404);
  }) as typeof fetch;
  const { ctx } = make(f);
  saveCrm(ctx.db, { url: 'https://crm.example.com', apiKey: 'k' });
  let r: any = await say(ctx, null, 'huỷ phìn'); r = await say(ctx, r.conversationId, '0326 088 399');
  assert.match(r.reply, /HR1005/);
  r = await say(ctx, r.conversationId, 'đồng ý');
  assert.match(r.reply, /đã hủy đơn HR1005/); assert.match(r.reply, /chưa đóng tiền/);
  assert.equal(calls.length, 1); assert.match(calls[0].url, /api\/bookings\/HR1005\/cancel$/); assert.equal(calls[0].body.customer_phone, '0326088399');
});

test('isOffTopic: chỉ chặn chủ đề chắc chắn lạc đề; câu chưa rõ (nối tiếp, đúng chủ đề mà thiếu từ) không bị chặn', () => {
  for (const q of ['con cai kia thi sao', 'nau mi duoc khong', 'dan meo theo duoc khong', 'ben em lay sao', 'cho toi noi chuyen voi quan ly']) assert.equal(isOffTopic(q), false, q);
  for (const q of ['hom nay thoi tiet the nao', '1+1 bang may', 'gia bitcoin hom nay', 'viet code python', 'ai la tong thong my', 'quan an nao ngon nhat']) assert.equal(isOffTopic(q), true, q);
});

test('đang đặt phòng mà hỏi chính sách hủy: trả chính sách, không tự dừng việc đặt; nhắc lại ý đặt không gọi AI', async () => {
  const { ctx, seen } = make();
  let r: any = await say(ctx, null, 'tôi muốn đặt phìnhg');
  r = await say(ctx, r.conversationId, 'đặt phòng');
  assert.equal(r.state, 'collecting_booking'); assert.equal(seen.length, 0);
  r = await say(ctx, r.conversationId, 'chính sách hủy phòng thế nào?');
  assert.equal(r.state, 'collecting_booking'); assert.match(r.reply, /chính sách hủy/);
});

// Hồi quy từ hội thoại thật (02/01/2027): khách nói "ngày 5 anh trả", rồi "ngày 5/12", bot ghi đè ngày nhận và kẹt "Ngày trả phòng phải sau ngày nhận phòng"
test('ngày: "ngày 5 anh trả" sau khi đã có ngày nhận là ngày trả, tra phòng luôn', async () => {
  const { ctx, seen } = make();
  let r: any = await say(ctx, null, 'okie mai còn phòng k e'); assert.equal(r.source, 'avail_local');
  r = await say(ctx, r.conversationId, 'anh đi 2 người ngày 5 anh trả');
  assert.equal(r.source, 'avail_local'); assert.match(r.reply, /02\/06\/2026 → 05\/06\/2026 \(3 đêm, 2 khách\)/);
  r = await say(ctx, r.conversationId, 'a nhận phòng ngày nào?');
  assert.equal(r.source, 'draft_recap'); assert.match(r.reply, /nhận phòng 02\/06\/2026, trả phòng 05\/06\/2026, 2 khách/);
  assert.doesNotMatch(r.reply, /14:00/);
  assert.equal(seen.length, 0);
});

test('ngày: đã tra phòng theo ngày mà khách kể thêm số người thì tra lại đúng ngày đó, không hỏi lại "đi ngày nào"', async () => {
  const { ctx } = make();
  let r: any = await say(ctx, null, 'okie mai còn phòng k e');
  r = await say(ctx, r.conversationId, 'anh đi 2 người');
  assert.equal(r.source, 'avail_local'); assert.match(r.reply, /02\/06\/2026 → 03\/06\/2026 \(1 đêm, 2 khách\)/); assert.doesNotMatch(r.reply, /đi ngày nào/);
  // "ngày 5/12" (quá 30 đêm): nói rõ hai ngày đang hiểu, không lẳng lặng đổi ngày nhận
  r = await say(ctx, r.conversationId, 'ngày 5/12 e');
  assert.equal(r.source, 'avail_ask'); assert.match(r.reply, /nhận phòng 02\/06\/2026, trả phòng 05\/12\/2026/);
  r = await say(ctx, r.conversationId, 'ngày 5 anh trả');
  assert.match(r.reply, /02\/06\/2026 → 05\/06\/2026/);
});

test('ngày: trả trước ngày nhận thì nói ngày nhận đang giữ; "nhận phòng ngày …" sửa được, không kẹt', async () => {
  const { ctx } = make();
  let r: any = await say(ctx, null, 'đặt phòng ngày 20/6');
  r = await say(ctx, r.conversationId, '2 người');
  r = await say(ctx, r.conversationId, '5/06');
  assert.match(r.reply, /đang ghi nhận nhận phòng 20\/06\/2026/); assert.match(r.reply, /nhận phòng ngày …/);
  r = await say(ctx, r.conversationId, 'nhận phòng ngày 3/6');
  assert.match(r.reply, /trả phòng/);
  r = await say(ctx, r.conversationId, '5/6');
  assert.match(r.reply, /03\/06\/2026 → 05\/06\/2026, 2 khách/);
});

test('ngày: "trả ngày 5", "ngày 5 về" vẫn hiểu; "ngày 5/12 trả" không nhầm thành ngày 5', async () => {
  const { checkoutFrom } = await import('../src/chat.js');
  assert.equal(checkoutFrom('ngày 5 anh trả', '2026-06-02'), '2026-06-05');
  assert.equal(checkoutFrom('ngay 5 ve', '2026-06-02'), '2026-06-05');
  assert.equal(checkoutFrom('tra ngay 5', '2026-06-02'), '2026-06-05');
  assert.equal(checkoutFrom('ngày 1 anh trả', '2026-06-02'), '2026-07-01');
  assert.equal(checkoutFrom('ngày 5/12 anh trả', '2026-06-02'), null);
  assert.equal(checkoutFrom('ngày 5 anh đi 2 người', '2026-06-02'), null);
});

// Hồi quy từ chat thật (02/01/2027): "mai a ghé còn phòng k" mà bot hỏi dồn ngày trả, số khách như đang đặt phòng
test('phòng trống: chỉ có ngày nhận thì tra luôn 1 đêm, không hỏi dồn; nói thêm số đêm / số người thì tra lại', async () => {
  const { ctx, seen } = make();
  let r: any = await say(ctx, null, 'mai a ghé còn phòng k');
  assert.equal(r.source, 'avail_local');
  assert.match(r.reply, /02\/06\/2026 → 03\/06\/2026 \(1 đêm\)/); assert.match(r.reply, /còn trống/);
  assert.doesNotMatch(r.reply, /ghi nhận nhận phòng|trả phòng ngày nào và đi mấy khách/);
  assert.match(r.reply, /ở mấy đêm hay đi mấy người/);
  r = await say(ctx, r.conversationId, 'a đi 3 người');
  assert.match(r.reply, /\(1 đêm, 3 khách\)/); assert.match(r.reply, /tối đa 2 khách/);
  r = await say(ctx, r.conversationId, 'ở 2 đêm');
  assert.match(r.reply, /02\/06\/2026 → 04\/06\/2026 \(2 đêm, 3 khách\)/);
  assert.equal(seen.length, 0, 'không gọi AI');
});
