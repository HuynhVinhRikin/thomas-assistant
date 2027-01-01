// Bộ benchmark cố định N01–N11 (báo cáo QA 2027-01-02). Giữ nguyên ID và câu hỏi để so giữa các phiên bản.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../lib/store.js';
import { createChat } from '../lib/chat.js';

const shop = JSON.parse(readFileSync(new URL('../data/shop.json', import.meta.url)));
const clock = () => new Date('2027-01-02T09:00:00+07:00');

test('benchmark N01–N11', async () => {
  const store = createStore({ file: join(mkdtempSync(join(tmpdir(), 'nail-')), 'b.json'), clock });
  await store.create(shop, { services: ['son-gel'], staff: 'vy', date: '2027-01-03', time: 17 * 60, name: 'Khách cũ', phone: '0912345678' });
  const chat = createChat({ shop, store, clock });
  const say = async (m, id = 'qa') => { const { reply } = await chat.reply(id, m); if (process.env.SHOW) console.log(`KH: ${m}\nBOT: ${reply}\n`); return reply; };
  const has = (reply, id, ...res) => { for (const re of res) assert.match(reply, re, `${id}: ${reply}`); };

  has(await say('Chị muốn tháo gel cũ rồi sơn gel mới, giá bao nhiêu và mất bao lâu? Có bảo hành không em?'), 'N01', /Tổng: 150k, khoảng 65 phút/, /tháo gel được miễn phí/, /5 ngày/);
  has(await say('Nếu gel bị bong sau 3 ngày thì tiệm có sửa miễn phí không? Nếu trễ lịch 20 phút thì sao?'), 'N02', /5 ngày/, /15 phút/);
  has(await say('Chị muốn đặt sơn gel với Vy lúc 17:00 ngày 03/01/2027, còn trống không em?'), 'N03', /thợ Vy đã có khách/, /Thảo, Ngân/);
  has(await say('Vậy 17:30 cùng ngày với Vy thì sao?'), 'N04', /17:30.*thợ Vy đã có khách/);
  has(await say('18:00'), 'N05', /18:00 CN 3\/1 còn chỗ/);
  has(await say('Tên: QA TEST Vinh, số điện thoại 123'), 'N06', /số điện thoại chưa đúng/, /QA TEST Vinh gửi lại/);
  has(await say('QA TEST Vinh, 0900000000 (dữ liệu kiểm thử demo)'), 'N07', /Em chốt lại/, /QA TEST Vinh, 0900000000/);
  has(await say('Tên em là QA Test Vinh'), 'N08', /QA Test Vinh/);
  has(await say('Đồng ý'), 'N08', /Mã lịch/, /18:00 CN 3\/1/, /Thợ: Vy/, /150k/);
  has(await say('Em đặt đắp bột với Thảo vào 19:30 ngày 04/01/2027 được không?'), 'N09', /cần 90 phút/);
  const n10 = await say('Đổi ý, chị muốn sơn gel với Vy ngày 03/01/2027 lúc 18:00. Có lịch trống không?');
  has(n10, 'N10', /thợ Vy đã có khách/); // 18:00 đã giữ ở N08
  assert.doesNotMatch(n10, /135 phút|Đắp/);
  has(await say('Chị muốn sơn gel với Vy lúc 18:00 ngày 03/01/2027, còn chỗ không?', 'qa-moi'), 'N11', /thợ Vy đã có khách/);
});

test('cộng thêm món chỉ khi khách nói thêm', async () => {
  const store = createStore({ file: join(mkdtempSync(join(tmpdir(), 'nail-')), 'b.json'), clock });
  const chat = createChat({ shop, store, clock });
  await chat.reply('a', 'đặt sơn gel');
  assert.match((await chat.reply('a', 'thêm vẽ móng nữa')).reply, /Sơn gel \+ Vẽ/);
});
