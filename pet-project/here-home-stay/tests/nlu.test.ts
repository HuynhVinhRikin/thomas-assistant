// Cách B: AI chỉ hiểu câu (JSON), code trả lời bằng dữ liệu. AI thật được thay bằng fetch giả trả JSON cố định.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeCtx, say } from './helpers.js';
import { saveHomestay } from '../src/knowledge.js';
import { parseNlu, toCanonical } from '../src/nlu.js';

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
  assert.match(r.reply, /Em ghi nhận: .*Bãi Dứa/); // vẫn giữ Bãi Dứa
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
