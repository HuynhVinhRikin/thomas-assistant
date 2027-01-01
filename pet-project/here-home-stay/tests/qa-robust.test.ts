// Bộ Natural Language Robustness (QA 02/01/2027, qa/qa-tesc.md mục 5, NL01–NL24): cùng một ý, 4 kiểu nhắn
// (đúng chính tả / sai chính tả-viết tắt / câu ngắn / câu dài dư thông tin). Dữ liệu Here thật, không AI, không CRM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeCtx } from './helpers.js';
import { seedIfEmpty } from '../src/knowledge.js';
import { handleChat } from '../src/chat.js';
import { normalize } from '../src/util.js';

function here() {
  const ctx = makeCtx();
  seedIfEmpty(ctx.db, 'data/homestay.herevt.json', true);
  ctx.clock = { now: () => new Date('2027-01-02T03:00:00Z') };
  let cid: string | null = null;
  return async (m: string) => { const r: any = await handleChat(ctx, { conversationId: cid, message: m }); cid = r.conversationId; return r; };
}
const one = (m: string) => here()(m);

test('NL-NORM chuẩn hóa chữ chat: phog, 2 ng, hai người, cso, ve sin, vs riêng, dt, lun, sg', () => {
  assert.equal(normalize('phog bai dua'), 'phong bai dua');
  assert.equal(normalize('đi 2 ng nha'), 'di 2 nguoi nha');
  assert.equal(normalize('cho hai người'), 'cho 2 nguoi');
  assert.equal(normalize('Bãi Sau phòng nào'), 'bai sau phong nao', 'không đổi "sau" thành số');
  assert.equal(normalize('cso cho dau oto k'), 'co cho dau oto k');
  assert.equal(normalize('nha ve sin rieng'), 'nha ve sinh rieng');
  assert.equal(normalize('vs rieng k'), 've sinh rieng k');
  assert.equal(normalize('may chieu vs wc'), 'may chieu va wc');
  assert.equal(normalize('số dt lun e'), 'so dien thoai luon e');
  assert.equal(normalize('từ sg xuống'), 'tu sai gon xuong');
});

test('NL-A hỏi giá cuối tuần: đúng giá 750.000đ, không tự tra lịch', async () => {
  for (const m of ['Phòng Bãi Dứa một đêm cuối tuần giá bao nhiêu em?', 'phog bai dua cuoi tuan bn 1 dem e',
    'e ơi cho a hỏi xíu nha, a đang tính đi chơi thôi chưa chốt đâu, phòng Bãi Dứa cuối tuần 1 đêm bao nhiêu á e, báo giá thôi nhé']) {
    const r = await one(m);
    assert.match(r.reply, /750\.000/, m); assert.doesNotMatch(r.reply, /còn trống|theo lịch/, m);
  }
  assert.match((await one('bãi dứa bn e')).reply, /Bãi Dứa/);
});

test('NL-B hỏi phòng trống: nhận "2 ng", "còn k", "hỏi trước thôi" là tra lịch', async () => {
  for (const m of ['Phòng Bãi Dâu cho 2 khách từ 08/01/2027 đến 10/01/2027 còn trống không em?', 'bai dau 2 ng tu 8-10/1/2027 con phog k e',
    'e oi a dang tính đi vũng tàu, đi 2 ng nha e, ngày 08/01/2027 đến 10/01/2027 á, xem dùm a phòng Bãi Dâu còn k, a hỏi trước thôi nha']) {
    const r = await one(m);
    assert.match(r.source, /avail|crm/, m); assert.match(r.reply, /2 khách/, m); assert.doesNotMatch(r.reply, /mấy khách/, m);
  }
  assert.match((await one('còn phòng k e')).reply, /ngày nhận phòng/);
});

test('NL-C đặt phòng: "hai người", "2 ng", "a đặt nha e"', async () => {
  for (const m of ['Anh muốn đặt phòng Bãi Dứa cho hai người từ 08/01/2027 đến 10/01/2027.', 'a muon dạt phog bãi dứa 2 ng 8-10/1/2027 dc k e',
    'okey em a thích Bãi Dứa á, chốt giúp a 2 người nhận 08/01/2027 trả 10/01/2027, bên a chưa gửi số dt nha e, cần gì hỏi a']) {
    const r = await one(m);
    assert.equal(r.source, 'booking', m); assert.match(r.reply, /2 khách, Bãi Dứa/, m);
  }
  const r = await one('a đặt nha e');
  assert.equal(r.source, 'booking'); assert.match(r.reply, /ngày nhận phòng/);
});

test('NL-D 11 người thuê nguyên căn: nói rõ tối đa 10, kể cả câu dài, không xuống AI', async () => {
  for (const m of ['Nhóm anh có 11 người, thuê nguyên căn có được không em?', '11 ng thue nguyen can dc k e',
    'e ơi bên a đi tận 11 ng, a nhắc lại 11 nha, muốn thuê nguyên căn cho thoải mái á, k muốn tách nhóm, đủ k e']) {
    const r = await one(m);
    assert.match(r.reply, /tối đa 10 người nên chưa đủ chỗ cho 11 người/, m); assert.equal(r.source, 'data', m);
  }
  assert.match((await one('nguyên căn e')).reply, /tối đa 10 người/);
});

test('NL-E nhiều ý trong một câu không dấu phẩy: đậu xe + địa chỉ (+ đường vào + số điện thoại)', async () => {
  let r = await one('cso cho dau oto k e dia chi o dau');
  assert.match(r.reply, /ô tô/); assert.match(r.reply, /444\/67 Trần Phú/);
  r = await one('e ơi a tự lái oto từ sg xuống, a mới đi lần đầu á, cho a hoi có chỗ đậu không, đường vào sao, gửi a địa chỉ rồi số dt lun e');
  assert.match(r.reply, /ô tô/); assert.match(r.reply, /444\/67 Trần Phú/); assert.match(r.reply, /way home|Bản đồ/); assert.match(r.reply, /Hotline chủ homestay: 0326 088 399/);
  assert.match((await one('Homestay có chỗ đậu ô tô không và địa chỉ ở đâu em?')).reply, /444\/67/);
});

test('NL-F chi tiết, tiện nghi: "ve sin", "bãi dứa sao e", "đừng đặt phòng"', async () => {
  let r = await one('bai dua co may chieu vs nha ve sin rieng k e');
  assert.match(r.reply, /máy chiếu/); assert.match(r.reply, /dùng chung/);
  r = await one('bãi dứa sao e');
  assert.match(r.reply, /phòng Bãi Dứa: tối đa 2 khách/); assert.doesNotMatch(r.reply, /Bãi Trước/);
  r = await one('e cho a coi chi tiet phog Bãi Dứa nha, a tính coi phim làm việc nữa, có máy chiếu bàn làm việc k, wc riêng hay chung e, đừng đặt phòng nha');
  assert.notEqual(r.source, 'booking'); assert.match(r.reply, /Máy chiếu/); assert.match(r.reply, /Bàn làm việc/); assert.match(r.reply, /chung/);
  assert.doesNotMatch(r.reply, /ngày nhận phòng|muốn đặt/);
});
