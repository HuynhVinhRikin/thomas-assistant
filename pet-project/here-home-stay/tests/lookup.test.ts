import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeCtx, say } from './helpers.js';
import { saveCrm } from '../src/settings.js';

const LIVE = { LLM_MODE: 'live', LLM_PROVIDER: 'openai', LLM_MODEL: 'x', LLM_API_KEY: 'k' };
function ctxWithLlm(fetchImpl?: typeof fetch) {
  let calls = 0;
  const llm = { async generate() { calls++; return { text: 'Dạ ok ạ.', inputTokens: 1, outputTokens: 1 }; } };
  const ctx = makeCtx(LIVE, llm as any, fetchImpl);
  return { ctx, calls: () => calls };
}

test('chào kiểu "hi e", tin lặp ký tự, xem phòng gõ tay: không gọi AI', async () => {
  const { ctx, calls } = ctxWithLlm();
  const cases: [string, string][] = [['hi e', 'smalltalk'], ['chào e', 'smalltalk'], ['aaaaaaaa', 'spam'], ['aaa', 'spam'], ['Cho mình xem các phòng', 'data']];
  for (const [m, src] of cases) { const r: any = await say(ctx, null, m); assert.equal(r.source, src, m); }
  assert.equal(calls(), 0);
});

test('phàn nàn hoặc muốn đổi đơn: chuyển chủ nhà, không gọi AI', async () => {
  const { ctx, calls } = ctxWithLlm();
  const a: any = await say(ctx, null, 'a muốn complain');
  assert.equal(a.source, 'handoff'); assert.ok(a.reply.includes('xin lỗi'));
  const b: any = await say(ctx, null, 'bữa a đặt 1 phòng rồi a muốn thêm ngày');
  assert.equal(b.source, 'handoff'); assert.match(b.reply, /số điện thoại/);
  assert.equal(calls(), 0);
  const c: any = await say(ctx, b.conversationId, '0912345678');
  assert.equal(c.source, 'lookup_local'); assert.match(c.reply, /không thấy đơn/);
});

test('"đặt phòng chưa được xác nhận à" là hỏi trạng thái, không phải bắt đầu đặt', async () => {
  const { ctx } = ctxWithLlm();
  const r: any = await say(ctx, null, 'đặt phòng chưa được xác nhận à');
  assert.equal(r.source, 'status');
});

test('tra đơn: hỏi SĐT rồi tìm đơn đã gửi qua chat', async () => {
  const { ctx, calls } = ctxWithLlm();
  let r: any = await say(ctx, null, 'đặt phòng');
  const id = r.conversationId;
  for (const m of ['20/1 đến 22/1', '2 khách', 'đồng ý', 'Nguyễn An', '0912345678']) r = await say(ctx, id, m);
  assert.ok(r.bookingRequestId);
  r = await say(ctx, null, 'tra cứu đơn của mình');
  assert.equal(r.source, 'lookup'); assert.match(r.reply, /số điện thoại/);
  r = await say(ctx, r.conversationId, '0912 345 678');
  assert.equal(r.source, 'lookup_local'); assert.ok(r.reply.includes(r.reply.match(/[A-Za-z0-9_-]{6,}/)![0]));
  assert.match(r.reply, /20\/01 → 22\/01|20\/1 → 22\/1|22\/01/);
  assert.equal(calls(), 0);
});

test('hỏi còn phòng theo ngày: trả theo dữ liệu, không gọi AI', async () => {
  const { ctx, calls } = ctxWithLlm();
  const r: any = await say(ctx, null, 'còn phòng 20/1 đến 22/1 cho 2 người không');
  assert.equal(r.source, 'avail_local'); assert.match(r.reply, /còn trống/); assert.equal(calls(), 0);
  const next: any = await say(ctx, r.conversationId, 'đặt phòng');
  assert.ok(!/ngày nhận phòng/.test(next.reply), 'đã có ngày thì không hỏi lại');
});

test('có CRM: phòng trống và tra đơn đọc từ CRM', async () => {
  const urls: string[] = [];
  const fakeFetch = (async (u: any) => {
    urls.push(String(u));
    const j = (b: any, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    if (String(u).includes('public/availability')) return j({ nights: 2, results: [{ room_id: 'A', room_name: 'Bãi Dứa', available: true, total: 1900000, max_guests: 3, fits_guests: true }, { room_id: 'B', room_name: 'Bãi Trước', available: false, total: 0, max_guests: 2, fits_guests: true }] });
    if (String(u).includes('bookings/lookup')) return j({ type: 'by_phone', bookings: [{ booking_id: 'HR1002', room_name: 'Bãi Trước', check_in: '2027-01-05', check_out: '2027-01-07', guests: 2, status: 'Chờ Here xác nhận', total: 1800000 }] });
    return j({}, 404);
  }) as typeof fetch;
  const { ctx, calls } = ctxWithLlm(fakeFetch);
  saveCrm(ctx.db, { url: 'https://crm.example.com', apiKey: 'k' });
  let r: any = await say(ctx, null, 'còn phòng 20/1 đến 22/1 cho 2 người không');
  assert.equal(r.source, 'crm'); assert.match(r.reply, /Bãi Dứa: còn trống, khoảng 1\.900\.000đ/); assert.match(r.reply, /Bãi Trước: đã kín/);
  r = await say(ctx, null, 'cho mình xem lại đơn đã đặt');
  r = await say(ctx, r.conversationId, '0326088399');
  assert.equal(r.source, 'lookup_crm'); assert.match(r.reply, /HR1002/); assert.match(r.reply, /Chờ Here xác nhận/);
  assert.ok(urls.some((u) => u.includes('customer_phone=0326088399')));
  assert.equal(calls(), 0);
});

test('"tra đơn" cũng được nhận; số điện thoại toàn số lặp không bị coi là spam', async () => {
  const { ctx } = ctxWithLlm();
  let r: any = await say(ctx, null, 'tra đơn');
  assert.equal(r.source, 'lookup');
  r = await say(ctx, r.conversationId, '0999999990');
  assert.equal(r.source, 'lookup_local');
});

test('kết quả phòng trống trả kèm thẻ phòng (chỉ phòng còn trống, có tổng tiền)', async () => {
  const fakeFetch = (async (u: any) => {
    const j = (b: any, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    if (String(u).includes('public/availability')) return j({ nights: 1, results: [{ room_id: 'room-01', room_name: 'Phòng Mây', available: true, total: 550000, max_guests: 3, fits_guests: true }, { room_id: 'room-02', room_name: 'Phòng Gió', available: false, total: 0, max_guests: 2, fits_guests: true }] });
    return j({}, 404);
  }) as typeof fetch;
  const { ctx } = ctxWithLlm(fakeFetch);
  saveCrm(ctx.db, { url: 'https://crm.example.com', apiKey: 'k' });
  // hỏi thẳng phòng trống theo ngày
  let r: any = await say(ctx, null, 'còn phòng 18/1 đến 19/1 cho 2 người không');
  assert.equal(r.source, 'crm');
  assert.deepEqual(r.cards.items.map((x: any) => x.name), ['Phòng Mây']);
  assert.equal(r.cards.items[0].total, 550000); assert.equal(r.cards.items[0].nights, 1);
  assert.match(r.cards.intro, /Phòng Gió: đã kín/); assert.match(r.cards.outro, /muốn đặt phòng nào/);
  // đang đặt phòng: đủ ngày + số khách thì báo phòng trống bằng thẻ, câu hỏi đồng ý nằm sau thẻ
  r = await say(ctx, null, 'đặt phòng');
  for (const m of ['18/1', '19/1', '2 khách']) r = await say(ctx, r.conversationId, m);
  assert.deepEqual(r.cards.items.map((x: any) => x.name), ['Phòng Mây']);
  assert.match(r.cards.outro, /đồng ý/); assert.match(r.reply, /Phòng Mây/);
});
