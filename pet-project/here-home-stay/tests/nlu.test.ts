// Cách B: AI chỉ hiểu câu (JSON), code trả lời bằng dữ liệu. AI thật được thay bằng fetch giả trả JSON cố định.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeCtx, say } from './helpers.js';
import { saveHomestay } from '../src/knowledge.js';
import { parseNlu, toCanonical, reconcileNlu } from '../src/nlu.js';

const here = JSON.parse(readFileSync('data/homestay.herevt.json', 'utf8'));
const LIVE = { LLM_MODE: 'live', LLM_PROVIDER: 'openai', LLM_MODEL: 'qwen3:0.6b', LLM_API_KEY: 'k', LLM_BASE_URL: 'https://platform.example/v1', NLU_MODE: 'on', INTENT_MODE: 'off', PLATFORM_TURN_LOG: 'off' };

function ctxWith(nlu: Record<string, unknown>) {
  const writer: string[] = [];
  const nluCalls: string[] = [];
  const llm = { async generate(_s: string, msgs: any[]) { writer.push(String(msgs.at(-1)?.content)); return { text: 'AI tự viết', inputTokens: 1, outputTokens: 1 }; } };
  const fetchImpl = (async (url: any, init: any) => {
    const j = JSON.parse(init?.body ?? '{}');
    const user = String(j.messages?.at(-1)?.content ?? '').replace(/ \/no_think$/, '');
    nluCalls.push(user);
    const out = nlu[user] ?? { y: ['khac'] };
    return new Response(JSON.stringify({ choices: [{ message: { content: typeof out === 'string' ? out : JSON.stringify(out) } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const ctx = makeCtx(LIVE, llm as any, fetchImpl);
  saveHomestay(ctx.db, here);
  return { ctx, writer, nluCalls };
}

test('parseNlu: lấy JSON trong câu trả lời, bỏ ý định lạ, sai khuôn thì null', () => {
  assert.deepEqual(parseNlu('<think>x</think> ok {"y":["hoi_coc","bay_bong"]}')?.y, ['hoi_coc']);
  assert.equal(parseNlu('không có json'), null);
  assert.equal(parseNlu('{"y":[]}'), null);
  assert.equal(parseNlu('{"y":["hoi_gia"],"so_khach":"hai"}'), null);
  assert.deepEqual(toCanonical({ y: ['hoi_gia', 'hoi_wc'], phong: 'Bãi Sau' }).map((x) => x.q), ['giá phòng Bãi Sau bao nhiêu', 'Bãi Sau nhà vệ sinh riêng hay chung']);
});

test('B: câu luật không bắt được → AI hiểu ý → trả lời bằng dữ liệu, AI không tự viết', async () => {
  const { ctx, writer } = ctxWith({ 'anh đi 2 người có phòng k e': { y: ['hoi_phong_cho_so_nguoi'], so_khach: 2 } });
  const r: any = await say(ctx, null, 'anh đi 2 người có phòng k e');
  assert.equal(r.source, 'nlu');
  assert.match(r.reply, /Bãi Dứa: tối đa 2 khách, giá tham khảo từ 550\.000đ/);
  assert.equal(writer.length, 0);
});

test('B: AI trả JSON hỏng → quay về cách cũ (AI tự viết), không lỗi', async () => {
  const { ctx, writer } = ctxWith({ 'anh đi 2 người có phòng k e': 'xin lỗi tôi không hiểu' });
  const r: any = await say(ctx, null, 'anh đi 2 người có phòng k e');
  assert.equal(r.source, 'llm'); assert.equal(writer.length, 1);
});

test('B: đang đặt, "nếu đổi qua Bãi Sau thì tổng bn? wc riêng k?" → trả đủ 2 ý, KHÔNG đổi phòng đang đặt', async () => {
  const { ctx } = ctxWith({
    'nếu đổi qua Bãi Sau thì tổng bn e? phòng đó wc riêng k?': { y: ['hoi_gia', 'hoi_wc'], phong: 'Bãi Sau', gia_dinh: true },
    'cọc nhiêu e?': { y: ['hoi_coc'] },
  });
  let r: any = await say(ctx, null, 'đặt phòng Bãi Dứa');
  for (const m of ['12/6/2026 đến 14/6/2026', '2 khách']) r = await say(ctx, r.conversationId, m);
  r = await say(ctx, r.conversationId, 'nếu đổi qua Bãi Sau thì tổng bn e? phòng đó wc riêng k?');
  assert.equal(r.source, 'nlu');
  assert.match(r.reply, /Bãi Sau/); assert.match(r.reply, /nhà vệ sinh chưa được xác nhận/);
  assert.match(r.reply, /giữ yêu cầu: .*Bãi Dứa/); // vẫn giữ Bãi Dứa
  assert.doesNotMatch(r.reply, /xin tên/);
  r = await say(ctx, r.conversationId, 'cọc nhiêu e?');
  assert.match(r.reply, /đặt cọc/); assert.match(r.reply, /Bãi Dứa/);
});

test('B: sau khi báo phòng trống, "thì Bãi Dứa đó e" / "đặt luôn cho a đi e" mở luồng đặt, không lặp lại giá (CONV-01d T5–T6)', async () => {
  const { ctx } = ctxWith({ 'đặt luôn cho a đi e': { y: ['dat_phong'] } });
  let r: any = await say(ctx, null, 'Bãi Dứa 12/6/2026 tới 14/6/2026 còn trống ko e');
  assert.match(r.reply, /Bãi Dứa: còn trống/);
  r = await say(ctx, r.conversationId, 'thì Bãi Dứa đó e, a nói rồi mà');
  assert.equal(r.state, 'collecting_booking'); assert.match(r.reply, /mấy khách/);
  // cuộc khác: đi thẳng bằng ý đặt phòng do AI hiểu
  r = await say(ctx, null, 'Bãi Dứa 12/6/2026 tới 14/6/2026 còn trống ko e');
  r = await say(ctx, r.conversationId, 'Bãi Sau thì sao');
  assert.notEqual(r.state, 'collecting_booking', 'câu hỏi không phải chọn phòng');
  r = await say(ctx, r.conversationId, 'đặt luôn cho a đi e');
  assert.equal(r.state, 'collecting_booking'); assert.match(r.reply, /mấy khách/);
});

test('"tụi a thích xem phim, phòng nào chiếu phim được ko" → máy chiếu: Bãi Dứa', async () => {
  const { ctx } = ctxWith({});
  const r: any = await say(ctx, null, 'tụi a thích xem phim, phòng nào chiếu phim được ko');
  assert.match(r.reply, /máy chiếu: Bãi Dứa/);
});

// Đúng 12 lượt của báo cáo retest 01/01/2027 (tester), lỗi BUG 01–04
const RETEST = [
  'anh đi 2 người có phòng k e', '2 người ở phòng nào?', 'phòng nào có máy chiếu vậy e', 'Ủa Bãi Dứa có máy chiếu mà đúng k? wc riêng hả e',
  'a muốn ở Bãi Dứa tối 8/1/2099, còn phòng ko?', '10/1 nha e', 'a đổi sang 12/1/2099 đến 14/1/2099 nha, vẫn Bãi Dứa, tính lại giá giúp a',
  'nếu đổi qua Bãi Sau thì tổng bn e? phòng đó wc riêng k?', 'a chỉ so sánh thôi, vẫn Bãi Dứa nha. cọc nhiêu e?', 'a chưa đồng ý nha, chỉ xem giá thôi', 'không đặt nữa nhé e',
];
test('Retest 01/01/2027: hỏi lịch không mở đặt, nhớ 2 người, "chưa đồng ý, chỉ xem giá" dừng hỏi thông tin', async () => {
  const { ctx } = ctxWith({
    'anh đi 2 người có phòng k e': { y: ['hoi_phong_cho_so_nguoi'], so_khach: 2 },
    'nếu đổi qua Bãi Sau thì tổng bn e? phòng đó wc riêng k?': { y: ['hoi_gia', 'hoi_wc'], phong: 'Bãi Sau', gia_dinh: true },
    'a chỉ so sánh thôi, vẫn Bãi Dứa nha. cọc nhiêu e?': { y: ['hoi_coc'], phong: 'Bãi Dứa' },
  });
  const out: any[] = [];
  let id: string | null = null;
  for (const m of RETEST) { const r: any = await say(ctx, id, m); id = r.conversationId; out.push(r); if (process.env.SHOW) console.log(`> ${m}\n${r.source} ${r.state}: ${r.reply}\n`); }
  assert.match(out[0].reply, /ngày nào/);                                    // T1: hỏi ngày
  assert.notEqual(out[4].state, 'collecting_booking');                       // BUG 01: hỏi lịch chưa phải đặt
  assert.doesNotMatch(out[4].reply, /ghi nhận yêu cầu đặt phòng|mấy khách/); // BUG 02: đã biết 2 người
  assert.match(out[5].reply, /Bãi Dứa: còn trống/); assert.match(out[5].reply, /2 khách/);
  assert.doesNotMatch(out[5].reply, /mấy khách/);
  assert.match(out[6].reply, /Bãi Dứa/);
  for (const i of [7, 8]) assert.doesNotMatch(out[i].reply, /xin tên|cho em xin số/); // BUG 04
  assert.match(out[8].reply, /cọc/);
  assert.notEqual(out[9].state, 'collecting_booking');                       // BUG 03
  assert.match(out[9].reply, /chưa lưu thông tin/); assert.doesNotMatch(out[9].reply, /đồng ý để lại/);
  assert.equal((ctx.db.prepare('SELECT COUNT(*) c FROM bookings').get() as any).c, 0);
});

test('Đang chờ đồng ý mà khách nói "chưa đồng ý nha, chỉ xem giá thôi": dừng xin thông tin, giữ ngày/phòng để đặt lại', async () => {
  const { ctx } = ctxWith({});
  let r: any = await say(ctx, null, 'đặt phòng Bãi Dứa 12/01/2099 đến 14/01/2099 2 khách');
  assert.match(r.reply, /đồng ý/);
  r = await say(ctx, r.conversationId, 'a chưa đồng ý nha, chỉ xem giá thôi');
  assert.equal(r.state, 'chatting'); assert.match(r.reply, /chưa lưu thông tin/);
  r = await say(ctx, r.conversationId, 'thôi đặt phòng đi e');
  assert.equal(r.state, 'collecting_booking'); assert.match(r.reply, /12\/01\/2099 → 14\/01\/2099, 2 khách, Bãi Dứa/);
});

test('reconcileNlu: AI nhầm "giá"→giờ nhận trả, "WC"→giường thì sửa theo chữ trong câu (Golden demo câu 5–6)', async () => {
  const { reconcileNlu } = await import('../src/nlu.js');
  assert.deepEqual(reconcileNlu({ y: ['hoi_gio_nhan_tra'] }, 'Nếu đổi sang 12/1 đến 14/1 thì giá bao nhiêu?').y, ['hoi_gia']);
  assert.deepEqual(reconcileNlu({ y: ['hoi_gia', 'hoi_giuong'], phong: 'Bãi Sau' }, 'Còn Bãi Sau cùng ngày đó thì bao nhiêu? WC riêng không?').y, ['hoi_gia', 'hoi_wc']);
  assert.deepEqual(reconcileNlu({ y: ['hoi_gio_nhan_tra'] }, 'mấy giờ nhận phòng e').y, ['hoi_gio_nhan_tra']);
  assert.deepEqual(reconcileNlu({ y: ['khac'] }, 'cách biển bao nhiêu mét').y, ['khac']);
});

test('Golden demo: đang đặt Bãi Dứa, hỏi giá ngày mới + Bãi Sau WC → trả đúng ý dù AI đoán nhầm', async () => {
  const { ctx } = ctxWith({
    'Nếu đổi sang 12/1/2099 đến 14/1/2099 thì giá bao nhiêu?': { y: ['hoi_gio_nhan_tra'] },
    'Còn Bãi Sau cùng ngày đó thì bao nhiêu? WC riêng không?': { y: ['hoi_gia', 'hoi_giuong'], phong: 'Bãi Sau', gia_dinh: true },
  });
  let r: any = await say(ctx, null, 'Anh đi 2 người từ 8/1/2099 đến 10/1/2099, kiểm tra phòng Bãi Dứa giúp anh.');
  r = await say(ctx, r.conversationId, 'Nếu đổi sang 12/1/2099 đến 14/1/2099 thì giá bao nhiêu?');
  assert.doesNotMatch(r.reply, /giờ nhận/); assert.match(r.reply, /Bãi Dứa/); assert.match(r.reply, /giá|đ/);
  r = await say(ctx, r.conversationId, 'Còn Bãi Sau cùng ngày đó thì bao nhiêu? WC riêng không?');
  assert.doesNotMatch(r.reply, /giường/); assert.match(r.reply, /nhà vệ sinh/); assert.match(r.reply, /Bãi Sau/);
  if (process.env.SHOW) console.log(r.reply);
});

test('CONV-01e (live 0.3.3): "ở 2 đêm", "tới 17", "2 đứa", chỗ làm việc + coi phim, phòng đã chọn, "chốt Bãi Dứa luôn, cọc bao nhiêu"', async () => {
  const { ctx } = ctxWith({});
  const show = (r: any, m: string) => { if (process.env.SHOW) console.log(`> ${m}\n${r.source} ${r.state}: ${r.reply}\n`); return r; };
  const go = async (id: string | null, m: string) => show(await say(ctx, id, m), m);
  let r: any = await go(null, 'phòng nào có chỗ ngồi làm việc với coi phim đc v e');
  assert.match(r.reply, /máy chiếu/); assert.match(r.reply, /bàn làm việc/);
  r = await go(r.conversationId, 'tụi a 2 đứa. ok Bãi Dứa nha. tầm 15/1/2099 qua, ở 2 đêm, còn trống hông e');
  assert.match(r.reply, /15\/01\/2099 → 17\/01\/2099/); assert.match(r.reply, /2 khách/);
  r = await go(r.conversationId, 'wc trong phòng hay ở ngoài e? có ban công k');
  assert.match(r.reply, /Bãi Dứa/); assert.doesNotMatch(r.reply, /Bãi Trước|Bãi Sau|Bãi Dâu/);
  r = await go(r.conversationId, 'vậy chốt Bãi Dứa luôn e. mà cọc trước bao nhiêu');
  assert.equal(r.state, 'collecting_booking'); assert.match(r.reply, /cọc/); assert.match(r.reply, /đồng ý/);
  // chỉ nói ngày trả kiểu "tới 17" sau khi hỏi lịch 1 ngày
  let q: any = await go(null, 'Bãi Dứa 15/1/2099 còn phòng ko e?');
  q = await go(q.conversationId, 'tới 17 nha');
  assert.match(q.reply, /15\/01\/2099 → 17\/01\/2099/);
  assert.equal((ctx.db.prepare('SELECT COUNT(*) c FROM bookings').get() as any).c, 0);
});

test('Nhớ thông tin khách trong cuộc chat: SĐT đưa từ trước, đặt đơn thứ 2, tra đơn không hỏi lại', async () => {
  const { ctx } = ctxWith({});
  const show = (r: any, m: string) => { if (process.env.SHOW) console.log(`> ${m}\n${r.source} ${r.state}: ${r.reply}\n`); return r; };
  let id: string | null = null;
  const go = async (m: string) => { const r: any = show(await say(ctx, id, m), m); id = r.conversationId; return r; };
  await go('a đi 2 người, sđt a 0912345678 nha, có gì e gọi');
  let r = await go('đặt phòng Bãi Dứa 12/01/2099 đến 14/01/2099');
  assert.doesNotMatch(r.reply, /mấy khách/); assert.match(r.reply, /số 0912345678/);
  r = await go('đồng ý');
  assert.match(r.reply, /xin tên/); assert.doesNotMatch(r.reply, /số điện thoại/);
  r = await go('Minh Anh');
  assert.equal(r.state, 'booking_requested');
  // đơn thứ 2 cùng cuộc chat: không hỏi lại tên, SĐT, số khách
  r = await go('đặt thêm phòng Bãi Sau 20/01/2099 đến 21/01/2099');
  assert.doesNotMatch(r.reply, /mấy khách/); assert.match(r.reply, /tên Minh Anh, số 0912345678/);
  r = await go('đồng ý');
  assert.equal(r.state, 'booking_requested');
  // tra đơn: dùng luôn số đã biết
  r = await go('kiểm tra đơn của a');
  assert.doesNotMatch(r.reply, /cho em xin số/); assert.match(r.reply, /0912345678/);
});

test('Giữ chuyến đi, tôn trọng quyền riêng tư: từ chối để lại liên hệ thì quên SĐT; bảo xóa thì xóa; đặt lại không hỏi lại ngày', async () => {
  const { ctx } = ctxWith({});
  const show = (r: any, m: string) => { if (process.env.SHOW) console.log(`> ${m}\n${r.source} ${r.state}: ${r.reply}\n`); return r; };
  let id: string | null = null;
  const go = async (m: string) => { const r: any = show(await say(ctx, id, m), m); id = r.conversationId; return r; };
  const known = () => JSON.parse((ctx.db.prepare('SELECT draft FROM conversations WHERE id = ?').get(id) as any).draft).known ?? {};
  await go('sđt a 0912345678');
  let r = await go('đặt phòng Bãi Dứa 12/01/2099 đến 14/01/2099 2 khách');
  assert.match(r.reply, /liên hệ qua số 0912345678/);
  r = await go('không');                                   // từ chối để lại liên hệ
  assert.match(r.reply, /không lưu thông tin liên hệ/);
  assert.equal(known().contact, undefined);                // đã quên SĐT
  assert.equal(known().checkIn, '2099-01-12'); assert.equal(known().guests, 2); // chuyến đi vẫn giữ
  r = await go('thôi đặt phòng đi e');                     // quay lại đặt: không hỏi lại ngày, số khách
  assert.match(r.reply, /12\/01\/2099 → 14\/01\/2099, 2 khách, Bãi Dứa/); assert.doesNotMatch(r.reply, /dùng lại số/);
  r = await go('đồng ý'); r = await go('Lan 0987654321');
  assert.equal(r.state, 'booking_requested');
  r = await go('xóa số điện thoại của a đi e');
  assert.match(r.reply, /không lưu và không dùng lại/); assert.match(r.reply, /yêu cầu BK-/);
  assert.equal(known().contact, undefined); assert.equal(known().name, undefined);
  r = await go('đặt thêm Bãi Sau 20/01/2099 đến 21/01/2099');
  assert.doesNotMatch(r.reply, /dùng lại|0987654321|Lan/); assert.match(r.reply, /đồng ý để lại tên/);
});

test('CONV-02 gia đình có bé: đếm cả bé, trả sức chứa + chính sách trẻ em từ dữ liệu, không lặp danh sách; "bể bơi" không phải trẻ em', async () => {
  const { extractGuests, CHILD } = await import('../src/chat.js');
  assert.equal(extractGuests('nhà c có 2 vợ chồng với 1 bé 5 tuổi', false), 3);
  assert.equal(extractGuests('2 lớn 2 trẻ em', false), 4);
  assert.equal(extractGuests('4 người gồm 2 lớn 2 bé', false), 4);
  assert.equal(extractGuests('còn 2 phòng không', false), null);
  assert.equal(CHILD.test('co be boi khong'), false);
  const { ctx } = ctxWith({ 'hi e, nhà c có 2 vợ chồng với 1 bé 5 tuổi, ở chung 1 phòng đc ko': { y: ['hoi_gia', 'hoi_phong_cho_so_nguoi'], so_khach: 2 } });
  const r: any = await say(ctx, null, 'hi e, nhà c có 2 vợ chồng với 1 bé 5 tuổi, ở chung 1 phòng đc ko');
  assert.match(r.reply, /tối đa 2 khách/); assert.match(r.reply, /3 người tính cả bé/); assert.match(r.reply, /Bé ở chung phòng/);
  assert.equal((r.reply.match(/Bãi Dứa/g) ?? []).length <= 1, true);
});

test('Bug admin 01/01/2027: gõ bậy hỏi lại; "mai thứ 2 tuần sau a trả" là ngày; 6 người cần 3 phòng; AI xưng tôi/bạn bị chặn; bảng giá không còn câu "chưa phải giá cuối cùng"', async () => {
  const { extractDates, isGibberish, guardReply } = await import('../src/chat.js');
  assert.equal(isGibberish('dábdklajsbnd'), true);
  for (const ok of ['xem phòng', 'homestay', 'Bãi Dứa', 'ok', 'checkin']) assert.equal(isGibberish(ok), false, ok);
  assert.deepEqual(extractDates('mai thứ 2 tuần sau a trả', '2027-01-01', true), ['2027-01-02', '2027-01-04']);
  assert.equal(guardReply('Chào anh/chị! Tôi đang chờ nhận phòng. Nếu bạn có câu hỏi…'), null);
  const { ctx } = ctxWith({ 'dábdklajsbnd': { y: ['hoi_gia'] } });
  let r: any = await say(ctx, null, 'dábdklajsbnd');
  assert.equal(r.source, 'gibberish');
  r = await say(ctx, null, 'Hỏi phòng trống');
  r = await say(ctx, r.conversationId, 'mai thứ 2 tuần sau a trả');
  assert.match(r.reply, /còn trống/);
  r = await say(ctx, null, 'anh đi 6 người đủ phòng k em');
  assert.match(r.reply, /cần ít nhất 3 phòng/);
  r = await say(ctx, null, 'giá phòng bao nhiêu');
  assert.doesNotMatch(r.reply, /chưa phải giá cuối cùng/);
});

test('Thông tin khách: admin xem được (cả tên/SĐT), Monitor nhận bản không tên/SĐT, AI nhận thông tin khách trước khi trả lời', async () => {
  const { customerInfo, customerLine } = await import('../src/chat.js');
  const h = here;
  const ci = customerInfo({ active: true, awaiting: 'consent', guests: 2, checkIn: '2099-01-15', checkOut: '2099-01-17', roomId: h.rooms.find((r: any) => r.name === 'Bãi Dứa').id, known: { contact: '0912345678', name: 'Lan' } } as any, h);
  assert.equal(customerLine(ci), '2 khách · 15/01/2099 → 17/01/2099 · Bãi Dứa · có tên · có SĐT · đang đặt, chờ đồng ý để lại liên hệ');
  assert.match(customerLine(ci, true), /tên Lan · SĐT 0912345678/);
  // AI: ngữ cảnh có thông tin khách, không có số điện thoại
  const sys: string[] = [];
  const llm = { async generate(s: string) { sys.push(s); return { text: 'Dạ em gửi anh/chị ạ.', inputTokens: 1, outputTokens: 1 }; } };
  const ctx = makeCtx({ ...LIVE, NLU_MODE: 'off' }, llm as any, (async () => new Response('{}', { status: 500 })) as any);
  saveHomestay(ctx.db, here);
  let r: any = await say(ctx, null, 'nhà a 2 người, sđt 0912345678');
  r = await say(ctx, r.conversationId, 'ở bên đó buổi tối có chỗ nào đi dạo vui vui không em nhỉ, gợi ý giúp a');
  assert.equal(r.source, 'llm');
  assert.match(sys.at(-1)!, /Thông tin khách đã cho trong cuộc chat \(dùng lại, KHÔNG hỏi lại\): 2 khách · có SĐT/);
  assert.doesNotMatch(sys.at(-1)!, /0912345678/);
});

test('Live 0.3.8: câu kể số người không rơi xuống AI; "thứ 7 này tới chủ nhật còn phòng không" tra lịch luôn, không hỏi lại số khách', async () => {
  const { ctx, writer } = ctxWith({});
  let r: any = await say(ctx, null, 'nhà a 2 vợ chồng với 1 bé, tính đi Vũng Tàu');
  assert.equal(r.source, 'guests_noted'); assert.match(r.reply, /3 người \(tính cả bé\)/); assert.match(r.reply, /cần 2 phòng/);
  r = await say(ctx, r.conversationId, 'Bãi Dứa thứ 7 này tới chủ nhật còn phòng không e?');
  assert.match(r.reply, /→/); assert.match(r.reply, /3 khách/); assert.doesNotMatch(r.reply, /số khách/);
  assert.equal(writer.length, 0);
});

test('Live 0.3.9: "thứ 7 tuần sau tới chủ nhật" là 9–10/1 (không phải tuần này); 3 người thì gợi ý đặt 2 phòng còn trống', async () => {
  const { extractDates } = await import('../src/chat.js');
  assert.deepEqual(extractDates('thứ 7 tuần sau tới chủ nhật bên e còn phòng k', '2027-01-01', true), ['2027-01-09', '2027-01-10']);
  assert.deepEqual(extractDates('thứ 7 này tới chủ nhật', '2027-01-01', true), ['2027-01-02', '2027-01-03']);
  const { ctx } = ctxWith({});
  let r: any = await say(ctx, null, 'nhà c 2 vợ chồng với 1 bé 4 tuổi, tính đi VT');
  r = await say(ctx, r.conversationId, 'thứ 7 tuần sau tới chủ nhật bên e còn phòng k');
  assert.match(r.reply, /3 người có thể đặt 2 phòng/);
});

test('CONV-03 nhóm bạn thuê nguyên căn: "bao nguyên cái nhà cuối tuần sau" trả mục nguyên căn + lịch cả nhà; câu nhiều ý thiếu 1 ý (karaoke) vẫn trả phần có dữ liệu', async () => {
  const { ctx, writer } = ctxWith({});
  let r: any = await say(ctx, null, 'ê e, nhóm a 8 đứa bạn muốn bao nguyên cái nhà cuối tuần sau được ko');
  assert.match(r.reply, /tối đa 10 người/); assert.match(r.reply, /8 khách/); assert.match(r.reply, /cả 4 phòng đang trống/);
  assert.doesNotMatch(r.reply, /"ê e"/);
  r = await say(ctx, r.conversationId, 'bao nguyên căn giá sao e, có bếp nấu lẩu với chỗ hát karaoke ko');
  assert.match(r.reply, /Có bếp/); assert.match(r.reply, /Còn "chỗ hát karaoke" thì em chưa có thông tin/);
  assert.equal(writer.length, 0);
});

test('CONV-03b: "chốt nguyên căn luôn" mở luồng đặt nguyên căn (9 khách, cả nhà tối đa 10), dùng lại ngày đã nói; "a hỏi bạn a đã rồi báo e sau" là hoãn', async () => {
  const { ctx } = ctxWith({});
  let r: any = await say(ctx, null, 'hi e, tụi a nhóm 9 người muốn thuê nguyên căn 9/1/2099 tới 10/1/2099');
  assert.match(r.reply, /tối đa 10 người/);
  r = await say(ctx, r.conversationId, 'ok vậy a chốt nguyên căn luôn nha e');
  assert.equal(r.state, 'collecting_booking');
  assert.match(r.reply, /09\/01\/2099 → 10\/01\/2099, 9 khách, thuê nguyên căn/); assert.doesNotMatch(r.reply, /tối đa 2 khách/);
  r = await say(ctx, r.conversationId, 'khoan, a hỏi bạn a đã rồi báo e sau');
  assert.notEqual(r.state, 'collecting_booking'); assert.doesNotMatch(r.reply, /giá tham khảo/);
  const r2: any = await say(ctx, null, 'đậu được mấy xe máy e');
  assert.doesNotMatch(r2.reply, /Dạ Có/);
});

test('CONV-03c: "thuê nguyên căn + ngày" chỉ tư vấn + lịch cả nhà; "chốt nguyên căn" mới đặt; không báo "không phòng nào trống phù hợp 9 khách"', async () => {
  const { ctx } = ctxWith({});
  let r: any = await say(ctx, null, 'nhóm a 9 người thuê nguyên căn 16/1/2099 tới 17/1/2099 nha');
  assert.notEqual(r.state, 'collecting_booking'); assert.match(r.reply, /cả 4 phòng đang trống/);
  r = await say(ctx, r.conversationId, 'ok vậy a chốt nguyên căn luôn nha e');
  assert.equal(r.state, 'collecting_booking'); assert.match(r.reply, /9 khách, thuê nguyên căn/);
  assert.doesNotMatch(r.reply, /phù hợp 9 khách/);
});

test('CONV-04 so sánh phòng: bảng từng mục; câu sau áp cặp phòng; "bên kia 450k" không để AI bịa giá; AI viết số tiền lạ bị chặn', async () => {
  const { badMoney } = await import('../src/chat.js');
  assert.equal(badMoney(here, 'A có thể thuê phòng ở Here Vũng Tàu với giá 450.000đ/đêm.'), true);
  assert.equal(badMoney(here, 'Bãi Dứa giá 550.000đ/đêm'), false);
  assert.equal(badMoney(here, 'gọi hotline 0326 088 399'), false);
  const { ctx, writer } = ctxWith({});
  let r: any = await say(ctx, null, 'e ơi a đang phân vân giữa Bãi Dứa với Bãi Sau, khác nhau sao e');
  assert.match(r.reply, /so sánh Bãi Dứa và Bãi Sau/); assert.match(r.reply, /Nhà vệ sinh dùng chung[\s\S]*Chưa xác nhận: nhà vệ sinh/);
  r = await say(ctx, r.conversationId, 'phòng nào rẻ hơn, cuối tuần thì sao');
  assert.match(r.reply, /cuối tuần 750k/); assert.match(r.reply, /Bãi Dứa rẻ hơn 50k/);
  r = await say(ctx, r.conversationId, 'để a so với bên khác đã, bên kia có 450k thôi');
  assert.match(r.reply, /so sánh thoải mái/); assert.doesNotMatch(r.reply, /450/);
  assert.equal(writer.length, 0);
  const llm = { async generate() { return { text: 'Dạ bên em có phòng giá 450.000đ/đêm ạ.', inputTokens: 1, outputTokens: 1 }; } };
  const c2 = makeCtx({ ...LIVE, NLU_MODE: 'off' }, llm as any, (async () => new Response('{}', { status: 500 })) as any); saveHomestay(c2.db, here);
  const g: any = await say(c2, null, 'mình muốn hỏi chút về chuyện ở bên đó mùa mưa có ổn không nhỉ bạn ơi');
  assert.equal(g.source, 'llm_guard');
});

test('CONV-04b: "cuối tuần cái nào rẻ hơn" so theo giá cuối tuần; Agoda 400k không bịa; "để a tính lại rồi nhắn e sau" là hoãn; "tính lại giá giúp a" không phải hoãn', async () => {
  const { ctx } = ctxWith({});
  let r: any = await say(ctx, null, 'a đang phân vân Bãi Dứa hay Bãi Dâu, cái nào ok hơn e');
  r = await say(ctx, r.conversationId, 'cuối tuần cái nào rẻ hơn');
  assert.match(r.reply, /rẻ hơn 50k\/đêm \(giá cuối tuần\)/);
  r = await say(ctx, r.conversationId, 'trên agoda thấy có chỗ 400k à');
  assert.match(r.reply, /so sánh thoải mái/); assert.doesNotMatch(r.reply, /400/);
  r = await say(ctx, r.conversationId, 'thôi để a tính lại rồi nhắn e sau nha');
  assert.match(r.reply, /thong thả cân nhắc/);
  const { canon } = await import('../src/text.js');
  assert.doesNotMatch(canon('a doi sang 12/1 den 14/1 nha, tinh lai gia giup a'), /suy nghi/);
});

test('CONV-05 đổi giữa chừng: "thêm 1 người nữa thành 3 người" là 3 (vượt sức chứa thì báo); "thôi lấy lại Bãi Dứa, 2 người như cũ, 1 đêm thôi" là sửa, không phải từ chối', async () => {
  const { extractGuests, guestDelta } = await import('../src/chat.js');
  assert.equal(extractGuests('thêm 1 người nữa thành 3 người được ko', false), 3);
  assert.equal(extractGuests('thêm 1 người nữa', false), null); assert.equal(guestDelta('thêm 1 người nữa'), 1);
  const { ctx } = ctxWith({});
  let r: any = await say(ctx, null, 'đặt giúp a Bãi Dứa 20/1/2099 tới 22/1/2099, 2 người');
  r = await say(ctx, r.conversationId, 'à đổi lại 21/1/2099 tới 23/1/2099 nha e');
  assert.match(r.reply, /đã cập nhật/); assert.match(r.reply, /21\/01\/2099 → 23\/01\/2099, 2 khách, Bãi Dứa/);
  r = await say(ctx, r.conversationId, 'thêm 1 người nữa thành 3 người được ko');
  assert.match(r.reply, /Bãi Dứa nhận tối đa 2 khách, không đủ chỗ cho 3 khách/); assert.doesNotMatch(r.reply, /1 khách/);
  // live 0.4.4: vượt sức chứa thì giữ 2 khách cũ, nói cần 2 phòng/nguyên căn, không hỏi lại "đi mấy khách", không "đã cập nhật"
  assert.match(r.reply, /cần đặt 2 phòng/); assert.match(r.reply, /tạm giữ 2 khách/);
  assert.doesNotMatch(r.reply, /đi mấy khách|đã cập nhật/);
  r = await say(ctx, r.conversationId, 'vậy đổi qua Bãi Sau luôn');
  assert.match(r.reply, /đã cập nhật/); assert.match(r.reply, /21\/01\/2099 → 23\/01\/2099, 2 khách, Bãi Sau/); assert.doesNotMatch(r.reply, /đi mấy khách/);
  r = await say(ctx, r.conversationId, 'thôi lấy lại Bãi Dứa, 2 người như cũ, 1 đêm thôi');
  assert.equal(r.state, 'collecting_booking'); assert.doesNotMatch(r.reply, /chưa chắc ý/);
  assert.match(r.reply, /21\/01\/2099 → 22\/01\/2099, 2 khách, Bãi Dứa/);
  const r2: any = await say(ctx, null, 'đặt Bãi Dứa 20/1/2099 tới 21/1/2099 1 người');
  const r3: any = await say(ctx, r2.conversationId, 'thêm 1 người nữa nha');
  assert.match(r3.reply, /2 khách/);
});

test('NLU-GIA AI đoán hỏi giá cho câu không có chữ nào về tiền thì bỏ', () => {
  assert.deepEqual(reconcileNlu({ y: ['hoi_gia'] }, 'gần đây có quán cafe ngắm hoàng hôn không').y, ['khac']);
  assert.ok(reconcileNlu({ y: ['hoi_gia'] }, 'phòng rẻ nhất').y.includes('hoi_gia'));
  assert.ok(reconcileNlu({ y: ['hoi_gia'] }, 'mấy tiền một đêm').y.includes('hoi_gia'));
});
