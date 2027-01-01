import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../lib/store.js';
import { createChat, matchServices, matchStaff } from '../lib/chat.js';
import { safeReply } from '../lib/llm.js';
import { parseDate, parseTime } from '../lib/text.js';

const shop = JSON.parse(readFileSync(new URL('../data/shop.json', import.meta.url)));
const clock = () => new Date('2027-01-04T10:00:00+07:00'); // thứ 2
const setup = (extra = {}) => {
  const store = createStore({ file: join(mkdtempSync(join(tmpdir(), 'nail-')), 'b.json'), clock, ...extra });
  const chat = createChat({ shop, store, clock });
  return { store, say: async (m, id = 'c1') => (await chat.reply(id, m)).reply };
};

test('hiểu ngày giờ', () => {
  assert.equal(parseDate('3h chiều mai', '2027-01-04'), '2027-01-05');
  assert.equal(parseDate('mình tên Mai', '2027-01-04'), null);
  assert.equal(parseDate('thứ 7', '2027-01-04'), '2027-01-09');
  assert.equal(parseDate('31/2', '2027-01-04'), null);
  assert.equal(parseTime('3h chiều'), 900);
  assert.equal(parseTime('3h'), 900);
  assert.equal(parseTime('10 giờ rưỡi'), 630);
  assert.equal(parseTime('2 gel'), null);
  assert.deepEqual(matchServices(shop, 'tháo gel'), ['thao-gel']);
});

test('đặt lịch đủ bước rồi hủy', async () => {
  const { store, say } = setup();
  assert.match(await say('sơn gel 3h chiều mai'), /thợ nào/);
  assert.match(await say('Vy'), /còn chỗ/);
  assert.match(await say('Lan 0912345678'), /Tạm tính 150k/);
  const done = await say('Đồng ý');
  const [b] = store.list();
  assert.equal(b.date, '2027-01-05');
  assert.equal(b.time, '15:00');
  assert.equal(b.name, 'Lan');
  assert.equal(b.staff, 'Vy');
  assert.match(done, new RegExp(b.id));
  assert.match(await say(`hủy lịch ${b.id} 0912345678`), /đã hủy/);
  assert.equal(store.list()[0].status, 'Đã hủy');
});

test('kín thợ thì không đặt, gợi ý giờ khác', async () => {
  const { store, say } = setup();
  for (let i = 0; i < 3; i++) await store.create(shop, { services: ['son-gel'], date: '2027-01-05', time: 900, name: 'K', phone: '0912345678' });
  assert.match(await say('đặt sơn gel 15h ngày mai'), /kín thợ/);
  assert.equal(store.list().length, 3);
});

test('ngoài giờ mở cửa', async () => {
  const { say } = setup();
  assert.match(await say('đặt sơn gel 9h tối mai'), /Tiệm mở/);
});

test('hỏi giá giữa chừng vẫn giữ lịch đang đặt; từ chối cho số thì quên', async () => {
  const { store, say } = setup();
  await say('đặt sơn gel');
  assert.match(await say('chăm sóc chân giá bao nhiêu?'), /180k[\s\S]*ngày nào/);
  await say('mai 10h ai cũng được');
  assert.match(await say('mình không muốn cho số đâu'), /không lưu/);
  assert.equal(store.list().length, 0);
});

test('Sheet: đẩy lịch lên, đọc dòng chủ tiệm gõ tay, mất mạng thì đẩy lại sau', async () => {
  let down = true;
  const sheet = [{ id: '', date: '5/1/2027', time: '15h', end: '', minutes: '60', status: 'Đã đặt' }];
  const fetchImpl = async (_u, o) => {
    if (down) throw new Error('mất mạng');
    const body = JSON.parse(o.body);
    if (body.action === 'upsert') sheet.push(body.row);
    return { ok: true, json: async () => ({ ok: true, rows: sheet }) };
  };
  const { store } = setup({ sheetUrl: 'https://sheet.test', sheetSecret: 's', fetchImpl });
  const r = await store.create(shop, { services: ['son-gel'], date: '2027-01-05', time: 600, name: 'Lan', phone: '0912345678' });
  assert.ok(r.ok && r.booking.pending);
  down = false;
  await store.refresh();
  assert.equal(sheet.length, 2);
  assert.equal(sheet[1].pending, undefined);
  assert.equal(store.list().find((x) => !x.id).time, '15:00');
});

test('chặn AI bịa giá hoặc tự nhận đã đặt', () => {
  assert.equal(safeReply('Sơn gel giá 99k ạ', shop), null);
  assert.equal(safeReply('Em đã đặt lịch cho chị rồi', shop), null);
  assert.equal(safeReply('Sơn gel 150k ạ', shop), 'Sơn gel 150k ạ');
});

test('muốn làm móng thì hỏi món; hỏi gửi xe thì trả lời gửi xe, không phải địa chỉ', async () => {
  const { say } = setup();
  assert.match(await say('mình muốn làm móng'), /dịch vụ nào/);
  assert.match(await say('tiệm có chỗ đậu xe không', 'c2'), /Xe máy gửi miễn phí/);
  assert.match(await say('gửi xe đâu em', 'c3'), /Xe máy gửi miễn phí/);
  assert.match(await say('tiệm có wifi không', 'c4'), /chưa rõ/);
});

test('đúng thợ: thợ đó bận thì mời giờ khác hoặc thợ khác, không tự đổi', async () => {
  const { store, say } = setup();
  await store.create(shop, { services: ['son-gel'], staff: 'thao', date: '2027-01-05', time: 900, name: 'K', phone: '0912345678' });
  const busy = await say('đặt sơn gel 3h chiều mai với chị Thảo');
  assert.match(busy, /thợ Thảo đã có khách/);
  assert.match(busy, /còn thợ Vy, Ngân/);
  assert.match(await say('vậy chọn thợ Ngân, 3h chiều'), /còn chỗ/);
  await say('Hà 0987654321');
  assert.match(await say('ok'), /Thợ: Ngân/);
});

test('ai cũng được thì giao thợ rảnh; dòng gõ tay không ghi thợ vẫn chiếm chỗ', async () => {
  const { store, say } = setup();
  const book = (staff) => store.create(shop, { services: ['son-gel'], staff, date: '2027-01-05', time: 900, name: 'K', phone: '0912345678' });
  assert.equal((await book('any')).booking.staff, 'Thảo');
  assert.equal((await book('any')).booking.staff, 'Vy');
  store.list().push({ date: '2027-01-05', time: '15:00', end: '16:00', staff: '', status: 'Đã đặt' });
  assert.equal((await book('ngan')).ok, false);
  assert.match(await say('tiệm có thợ nào'), /3 thợ/);
});

test('tên thợ không lẫn với chữ thường và tên khách', () => {
  assert.equal(matchStaff(shop, 'chăm sóc tay thảo mộc'), null);
  assert.equal(matchStaff(shop, 'chuyển khoản ngân hàng được không'), null);
  assert.equal(matchStaff(shop, 'chị Thảo 0912345678', { naming: true }), null);
  assert.equal(matchStaff(shop, 'thợ nào cũng được'), 'any');
});

test('nối Sheet sau khi đã có lịch: lịch cũ được đẩy lên, không mất', async () => {
  let url = '';
  const sheet = [];
  const fetchImpl = async (_u, o) => {
    const body = JSON.parse(o.body);
    if (body.action === 'upsert') sheet.push(body.row);
    return { ok: true, json: async () => ({ ok: true, rows: sheet }) };
  };
  const { store } = setup({ sheet: () => ({ url, secret: 's' }), fetchImpl });
  await store.create(shop, { services: ['son-gel'], date: '2027-01-05', time: 600, name: 'Lan', phone: '0912345678' });
  url = 'https://sheet.test';
  await store.refresh();
  assert.equal(sheet.length, 1);
  assert.equal(store.list().length, 1);
});

test('mỗi lượt được gửi sang Platform, đã che tên và số điện thoại', async () => {
  const sent = [];
  const store = createStore({ file: join(mkdtempSync(join(tmpdir(), 'nail-')), 'b.json'), clock });
  const chat = createChat({ shop, store, clock, report: async (t) => sent.push(t) });
  for (const m of ['đặt sơn gel 3h chiều mai ai cũng được', 'Lan 0912 345 678', 'đồng ý']) await chat.reply('c1', m);
  assert.equal(sent.length, 3);
  assert.equal(new Set(sent.map((x) => x.turn_id)).size, 3);
  const all = JSON.stringify(sent);
  assert.ok(!/0912|345 678|(?<!\p{L})Lan(?!\p{L})/u.test(all), all);
});
