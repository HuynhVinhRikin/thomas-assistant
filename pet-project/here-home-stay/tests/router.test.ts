import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifySmallTalk, spamReason } from '../src/intent.js';
import { getScripts, saveScripts, saveCrm } from '../src/settings.js';
import { checkAvailability, assertSafeCrmUrl, testCrm } from '../src/availability.js';
import { PASSWORD, makeCtx, say, startServer } from './helpers.js';

const countingLlm = () => { const c = { n: 0 }; return { c, llm: { generate: async () => { c.n++; return { text: 'Dạ em trả lời bằng AI ạ.', inputTokens: 10, outputTokens: 5 }; } } }; };

test('INTENT-01 nhận diện chào hỏi / cảm ơn / tạm biệt / ok', () => {
  for (const t of ['hi', 'Hello!', 'helloooo', 'xin chào', 'Chào shop', 'chào bạn ơi', 'alo', 'shop ơi', 'có ai không']) assert.equal(classifySmallTalk(t), 'greeting', t);
  for (const t of ['cảm ơn', 'Cảm ơn bạn nhiều', 'thanks', 'tks', 'thank you!', 'cám ơn nha'.replace('cám', 'cam')]) assert.equal(classifySmallTalk(t), 'thanks', t);
  for (const t of ['bye', 'tạm biệt', 'hẹn gặp lại']) assert.equal(classifySmallTalk(t), 'bye', t);
  for (const t of ['ok', 'oke', 'dạ', 'vâng ạ', 'okk', ':)', '👍', 'haha']) assert.equal(classifySmallTalk(t), 'ack', t);
});

test('INTENT-02 câu thật KHÔNG bị coi là chào hỏi', () => {
  for (const t of ['xin chào, giá phòng bao nhiêu?', 'hi cho mình hỏi phòng trống', 'ok vậy phòng Mây giá bao nhiêu', 'cảm ơn nhưng mình muốn đặt phòng ngày 20/6']) assert.equal(classifySmallTalk(t), null, t);
});

test('INTENT-03 nhận diện spam/vô nghĩa, không bắt nhầm câu thật', () => {
  for (const t of ['', '???', '😀😀😀', 'aaaaaaaaaa', 'asdfghjkl', 'qwrtp', 'http://bit.ly/abc', 'vào www.casino.com nhé', 'k']) assert.ok(spamReason(t), `spam: "${t}"`);
  for (const t of ['Giá phòng bao nhiêu?', 'còn phòng 20/6 không', 'wifi pass', 'phòng Mây', '2 người', 'nhà có bếp không']) assert.equal(spamReason(t), null, t);
  assert.equal(spamReason('giá phòng', ['giá phòng', 'giá phòng', 'giá phòng']), 'flood');
});

test('ROUTE-01 chào hỏi, cảm ơn, ok → trả lời có sẵn, KHÔNG gọi LLM', async () => {
  const { c, llm } = countingLlm();
  const ctx = makeCtx({}, llm);
  const a = await say(ctx, null, 'hello');
  assert.equal(a.source, 'smalltalk'); assert.match(a.reply, /Xin chào|giúp gì/);
  const b = await say(ctx, a.conversationId, 'cảm ơn bạn');
  assert.equal(b.source, 'smalltalk'); assert.match(b.reply, /không có gì/i);
  assert.equal((await say(ctx, a.conversationId, 'ok')).source, 'smalltalk');
  assert.equal(c.n, 0);
});

test('ROUTE-02 spam/vô nghĩa → câu mặc định, KHÔNG gọi LLM', async () => {
  const { c, llm } = countingLlm();
  const ctx = makeCtx({}, llm);
  const r = await say(ctx, null, 'asdfghjkl');
  assert.equal(r.source, 'spam'); assert.match(r.reply, /chưa hiểu/);
  assert.equal((await say(ctx, r.conversationId, 'http://spam.xyz/win')).source, 'spam');
  assert.equal(c.n, 0);
});

test('ROUTE-03 bấm nút gợi ý (label) → truy vấn dữ liệu, KHÔNG gọi LLM', async () => {
  const { c, llm } = countingLlm();
  const ctx = makeCtx({}, llm);
  const rooms = await say(ctx, null, 'Xem các phòng');
  assert.equal(rooms.source, 'label'); assert.match(rooms.reply, /phòng/);
  const price = await say(ctx, rooms.conversationId, 'Giá phòng bao nhiêu?');
  assert.equal(price.source, 'label'); assert.match(price.reply, /500\.000/);
  const contact = await say(ctx, rooms.conversationId, 'Liên hệ chủ homestay');
  assert.equal(contact.source, 'handoff');
  assert.equal(c.n, 0);
});

test('ROUTE-04 câu ngắn hỏi dữ liệu rõ ràng → trả lời thẳng; câu dài/phức tạp → LLM', async () => {
  const { c, llm } = countingLlm();
  const ctx = makeCtx({}, llm);
  const a = await say(ctx, null, 'wifi có không?');
  assert.equal(a.source, 'data');
  const b = await say(ctx, a.conversationId, 'Gia đình mình có hai vợ chồng và ba bạn nhỏ muốn chọn phòng yên tĩnh nhìn ra biển thì chọn phòng nào?');
  assert.equal(b.source, 'llm'); assert.equal(c.n, 1);
  const g = await say(ctx, a.conversationId, 'phòng cho gia đình');
  assert.notEqual(g.source, 'data', '"gia đình" không được hiểu nhầm thành hỏi giá');
});

test('ROUTE-05 kịch bản tuỳ chỉnh: đổi câu trả lời, tắt định tuyến thì đi qua LLM, llmNotes vào prompt', async () => {
  let system = '';
  const llm = { generate: async (sys: string) => { system = sys; return { text: 'Dạ AI ạ.', inputTokens: 1, outputTokens: 1 }; } };
  const ctx = makeCtx({}, llm);
  const sc = getScripts(ctx.db);
  sc.replies.thanks = 'Dạ Here cảm ơn anh chị!';
  sc.llmNotes = 'Luôn mời khách ghé Bãi Sau chiều tối.';
  saveScripts(ctx.db, sc);
  assert.equal((await say(ctx, null, 'cảm ơn')).reply, 'Dạ Here cảm ơn anh chị!');
  const q = await say(ctx, null, 'Cho mình hỏi nếu đi vào dịp lễ thì homestay có chương trình gì đặc biệt cho nhóm bạn không nhỉ?');
  assert.equal(q.source, 'llm'); assert.match(system, /Bãi Sau chiều tối/);
  sc.routing.smalltalk = false; saveScripts(ctx.db, sc);
  assert.equal((await say(ctx, null, 'cảm ơn')).source, 'llm');
});

test('ROUTE-06 đang đặt phòng: "ok" không phá luồng và không gọi LLM', async () => {
  const { c, llm } = countingLlm();
  const ctx = makeCtx({}, llm);
  const a = await say(ctx, null, 'Mình muốn đặt phòng');
  const b = await say(ctx, a.conversationId, 'ok');
  assert.equal(b.state, 'collecting_booking'); assert.match(b.reply, /ngày nhận phòng/);
  assert.equal(c.n, 0);
});

// ---------- CRM + phòng trống ----------
const crmFetch = (rooms: any[], onUrl?: (u: string) => void): typeof fetch => (async (url: any) => {
  const u = String(url); onUrl?.(u);
  if (u.endsWith('/health')) return new Response(JSON.stringify({ ok: true, service: 'here-vt-crm' }));
  if (u.includes('/public/availability')) return new Response(JSON.stringify({ nights: 2, results: rooms }));
  if (u.endsWith('/api/rooms')) return new Response('{}', { status: 401 });
  return new Response('{}', { status: 404 });
}) as any;

test('CRM-01 chặn địa chỉ nội bộ (SSRF)', () => {
  for (const u of ['http://127.0.0.1:3314', 'http://localhost', 'http://169.254.169.254/', 'http://10.0.0.5', 'http://192.168.1.2', 'file:///etc/passwd', 'ftp://x.com', 'http://user:pw@x.com'])
    assert.throws(() => assertSafeCrmUrl(u), u);
  assert.doesNotThrow(() => assertSafeCrmUrl('https://herevt-live-demo.v-servia.id.vn'));
});

test('AVAIL-01 chưa nối CRM: tính theo yêu cầu đặt phòng trong chat, có cảnh báo', async () => {
  const ctx = makeCtx();
  const r = await checkAvailability(ctx.db, '2026-06-10', '2026-06-12', 2);
  assert.equal(r.source, 'local'); assert.ok(r.warning); assert.ok(r.rooms.every((x) => x.available));
  ctx.db.prepare(`INSERT INTO bookings(id, check_in, check_out, guest_count, room_id, customer_name, contact, contact_consent_at, status, idempotency_key, created_at, updated_at) VALUES('B1','2026-06-11','2026-06-13',2,'room-01','A','0900000000','x','pending','k1-xxxxxxxx','x','x')`).run();
  const r2 = await checkAvailability(ctx.db, '2026-06-10', '2026-06-12', 2);
  assert.equal(r2.rooms.find((x) => x.roomId === 'room-01')!.available, false);
  assert.equal((await checkAvailability(ctx.db, '2026-06-13', '2026-06-15', 2)).rooms.find((x) => x.roomId === 'room-01')!.available, true); // yêu cầu trả phòng 13: khách mới nhận phòng 13 không đụng
});

test('AVAIL-02 đã nối CRM: lấy lịch từ CRM; CRM lỗi thì rơi về dữ liệu chat kèm cảnh báo', async () => {
  const ctx = makeCtx();
  saveCrm(ctx.db, { url: 'https://crm.example.com', apiKey: '' });
  const seen: string[] = [];
  const r = await checkAvailability(ctx.db, '2026-06-10', '2026-06-12', 4, crmFetch([{ room_id: 'bai-truoc', room_name: 'Bãi Trước', available: true, max_guests: 4, fits_guests: true }, { room_id: 'bai-sau', room_name: 'Bãi Sau', available: false, max_guests: 2, fits_guests: false }], (u) => seen.push(u)));
  assert.equal(r.source, 'crm'); assert.deepEqual(r.rooms.map((x) => [x.name, x.available]), [['Bãi Trước', true], ['Bãi Sau', false]]);
  assert.match(seen[0], /^https:\/\/crm\.example\.com\/public\/availability\?check_in=2026-06-10&check_out=2026-06-12&guests=4$/);
  const bad = await checkAvailability(ctx.db, '2026-06-10', '2026-06-12', 2, (async () => { throw new Error('ECONNREFUSED'); }) as any);
  assert.equal(bad.source, 'local'); assert.match(bad.warning!, /Không đọc được CRM/);
});

test('AVAIL-03 test kết nối CRM báo từng bước', async () => {
  const ctx = makeCtx();
  saveCrm(ctx.db, { url: 'https://crm.example.com', apiKey: 'sai-key' });
  const r = await testCrm(ctx.db, crmFetch([{ room_id: 'a', room_name: 'A', available: true }]));
  assert.deepEqual(r.steps.map((s) => [s.name, s.ok]), [['Kết nối tới CRM', true], ['Lấy lịch phòng trống', true], ['Xác thực API key', false]]);
  assert.equal(r.ok, false);
});

test('AVAIL-04 chat: nối CRM thì báo phòng trống thật ở bước xác nhận; chưa nối thì không báo', async () => {
  const room = [{ room_id: 'bt', room_name: 'Bãi Trước', available: true, max_guests: 4, fits_guests: true }, { room_id: 'bs', room_name: 'Bãi Sau', available: false, max_guests: 2, fits_guests: false }];
  const ctx = makeCtx({}, null, crmFetch(room));
  saveCrm(ctx.db, { url: 'https://crm.example.com', apiKey: '' });
  const r = await say(ctx, null, 'Mình muốn đặt phòng từ 20/6 đến 22/6 cho 2 người');
  assert.match(r.reply, /còn trống.*Bãi Trước/s); assert.doesNotMatch(r.reply, /Bãi Sau,|, Bãi Sau/);
  assert.match(r.reply, /xác nhận lại/);
  const plain = makeCtx();
  const p = await say(plain, null, 'Mình muốn đặt phòng từ 20/6 đến 22/6 cho 2 người');
  assert.doesNotMatch(p.reply, /còn trống/);
});

// ---------- API admin ----------
test('ADMIN-01 API kịch bản, hội thoại, thống kê, CRM cần đăng nhập và hoạt động', async () => {
  const ctx = makeCtx({}, countingLlm().llm, crmFetch([{ room_id: 'a', room_name: 'A', available: true, max_guests: 2, fits_guests: true }]));
  const s = await startServer(ctx);
  try {
    for (const p of ['/api/admin/scripts', '/api/admin/conversations', '/api/admin/chat-stats', '/api/admin/crm', '/api/admin/availability?checkIn=2026-06-10&checkOut=2026-06-11'])
      assert.equal((await fetch(s.base + p)).status, 401, p);
    const J = { 'content-type': 'application/json' };
    const l = await fetch(s.base + '/api/admin/login', { method: 'POST', headers: J, body: JSON.stringify({ password: PASSWORD }) });
    const cookie = l.headers.get('set-cookie')!.split(';')[0];
    const H = { ...J, cookie };
    const chat = async (m: string, id: string | null) => (await (await fetch(s.base + '/api/chat', { method: 'POST', headers: J, body: JSON.stringify({ conversationId: id, message: m }) })).json());
    const a = await chat('hello', null); await chat('Xem các phòng', a.conversationId); await chat('Gia đình mình có hai vợ chồng và ba bạn nhỏ muốn chọn phòng yên tĩnh nhìn ra biển thì nên chọn phòng nào vậy?', a.conversationId);
    const list = await (await fetch(s.base + '/api/admin/conversations', { headers: H })).json();
    assert.equal(list.conversations.length, 1); assert.equal(list.conversations[0].llmCount, 1);
    const det = await (await fetch(s.base + '/api/admin/conversations/' + a.conversationId, { headers: H })).json();
    assert.deepEqual(det.messages.filter((m: any) => m.role === 'assistant').map((m: any) => m.source), ['smalltalk', 'label', 'llm']);
    assert.ok(det.messages.every((m: any) => m.role === 'user' || typeof m.ms === 'number'));
    const st = await (await fetch(s.base + '/api/admin/chat-stats', { headers: H })).json();
    assert.equal(st.total, 3); assert.equal(st.llm, 1); assert.equal(st.savedPercent, 67); assert.equal(st.topLlm.length, 1);
    // kịch bản
    const put = await fetch(s.base + '/api/admin/scripts', { method: 'PUT', headers: H, body: JSON.stringify({ replies: { thanks: 'Cảm ơn!' }, routing: { spam: false } }) });
    assert.equal(put.status, 200); const sc = await put.json();
    assert.equal(sc.replies.thanks, 'Cảm ơn!'); assert.equal(sc.routing.spam, false); assert.equal(sc.routing.data, true);
    assert.equal((await fetch(s.base + '/api/admin/scripts', { method: 'PUT', headers: H, body: JSON.stringify({ llmNotes: 'x'.repeat(2000) }) })).status, 400);
    // CRM
    assert.equal((await fetch(s.base + '/api/admin/crm', { method: 'PUT', headers: H, body: JSON.stringify({ url: 'http://127.0.0.1:3314' }) })).status, 400);
    const c = await (await fetch(s.base + '/api/admin/crm', { method: 'PUT', headers: H, body: JSON.stringify({ url: 'https://crm.example.com/', apiKey: 'bi-mat' }) })).json();
    assert.deepEqual(c, { url: 'https://crm.example.com', apiKeySet: true });
    assert.doesNotMatch(JSON.stringify(await (await fetch(s.base + '/api/admin/crm', { headers: H })).json()), /bi-mat/); // không trả key ra ngoài
    const av = await (await fetch(s.base + '/api/admin/availability?checkIn=2026-06-10&checkOut=2026-06-12&guests=2', { headers: H })).json();
    assert.equal(av.source, 'crm');
    assert.equal((await fetch(s.base + '/api/admin/availability?checkIn=2026-06-12&checkOut=2026-06-10', { headers: H })).status, 400);
  } finally { s.close(); }
});
