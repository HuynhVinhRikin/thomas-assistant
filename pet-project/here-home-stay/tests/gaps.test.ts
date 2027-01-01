import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PASSWORD, makeCtx, startServer } from './helpers.js';
import { getHomestay, seedIfEmpty } from '../src/knowledge.js';
import { syncPoliciesFromCrm } from '../src/availability.js';
import { groupGaps } from '../src/gaps.js';
import type { CrmEmbed } from '../src/crm.js';

const J = { 'content-type': 'application/json' };

test('GAPS-01 gom câu thiếu dữ liệu theo chủ đề khách hỏi, mục chưa điền lên trước', () => {
  const ctx = makeCtx();
  seedIfEmpty(ctx.db, 'data/homestay.herevt.json', true);
  const h = getHomestay(ctx.db);
  const a = 'Dạ … hiện em chưa có thông tin chính thức ạ.';
  const items = groupGaps([
    { q: 'mang theo bé cún được k', a, at: '2027-01-02T01:00:00Z' },
    { q: 'có cho mang chó không', a, at: '2027-01-02T02:00:00Z' },
    { q: 'nhận phòng mấy giờ', a, at: '2027-01-01T01:00:00Z' },
    { q: 'cách biển bao xa', a, at: '2027-01-01T01:00:00Z' },
    { q: 'có karaoke không', a, at: '2027-01-01T01:00:00Z' },
    { q: 'giá phòng', a: 'Dạ giá tham khảo 600.000đ', at: '2027-01-01T01:00:00Z' }, // không thiếu dữ liệu: bỏ qua
  ], h);
  assert.deepEqual(items.map((x) => x.id), ['pets', 'hours', 'distance', 'other']);
  assert.equal(items[0].n, 2);
  assert.equal(items[0].where, 'policy');
  assert.equal(items[0].lastAt, '2027-01-02T02:00:00Z');
  assert.deepEqual(items[3].examples, ['có karaoke không']);
  h.policies.pets = 'Không nhận thú cưng.';
  assert.equal(groupGaps([{ q: 'mang cún được k', a, at: 'x' }, { q: 'mấy giờ nhận phòng', a, at: 'x' }], h)[1].filled, true, 'đã điền thì xuống cuối');
});

test('GAPS-02 chính sách điền ở CRM sang kbase chat: mục đã điền ghi đè, mục trống giữ nguyên, giờ nhận trả tách giờ', () => {
  const ctx = makeCtx();
  seedIfEmpty(ctx.db, 'data/homestay.herevt.json', true);
  const h0 = getHomestay(ctx.db);
  h0.policies.deposit = 'Cọc 50%.';
  (ctx.db.prepare('UPDATE kv SET value = ? WHERE key = ?')).run(JSON.stringify(h0), 'homestay');
  const P = (label: string, value: string) => ({ label, value: value || 'Chưa xác nhận', confirmed: !!value });
  const crm = { call: () => ({ policies: {
    pets: P('Thú cưng', 'Nhận chó mèo nhỏ, phụ thu 100.000đ/đêm.'), deposit: P('Đặt cọc', ''),
    check_in_out: P('Giờ nhận và trả phòng', 'Nhận phòng từ 14h, trả phòng trước 12h.'), breakfast: P('Ăn sáng', 'Không phục vụ ăn sáng.'),
  } }) } as unknown as CrmEmbed;
  assert.equal(syncPoliciesFromCrm(ctx.db, crm), 1);
  const h = getHomestay(ctx.db);
  assert.equal(h.policies.pets, 'Nhận chó mèo nhỏ, phụ thu 100.000đ/đêm.');
  assert.equal(h.policies.deposit, 'Cọc 50%.', 'CRM để trống thì không xóa dữ liệu chat');
  assert.equal(h.checkInTime, '14:00'); assert.equal(h.checkOutTime, '12:00');
  assert.equal(h.faq.find((f) => f.question === 'Ăn sáng')?.answer, 'Không phục vụ ăn sáng.');
  assert.equal(syncPoliciesFromCrm(ctx.db, crm), 0, 'chạy lại không đổi gì');
});

test('GAPS-03 chat: "bé cún" là thú cưng không phải trẻ em, "cách biển bao xa" không báo giá; trang Chưa có dữ liệu liệt kê', async () => {
  const ctx = makeCtx();
  seedIfEmpty(ctx.db, 'data/homestay.herevt.json', true);
  const s = await startServer(ctx);
  try {
    const say = async (m: string) => (await (await fetch(s.base + '/api/chat', { method: 'POST', headers: J, body: JSON.stringify({ message: m }) })).json()).reply as string;
    const pet = await say('mình có mang theo 1 bé cún nhỏ được k');
    assert.match(pet, /thú cưng/); assert.doesNotMatch(pet, /tính cả bé|trẻ em/);
    const sea = await say('cách biển bao xa, đi bộ được k');
    assert.match(sea, /biển/); assert.doesNotMatch(sea, /giá tham khảo|đ\/đêm/);
    const login = await fetch(s.base + '/api/admin/login', { method: 'POST', headers: J, body: JSON.stringify({ password: PASSWORD }) });
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    assert.equal((await fetch(s.base + '/api/admin/gaps')).status, 401);
    const g = await (await fetch(s.base + '/api/admin/gaps', { headers: { cookie } })).json();
    assert.deepEqual(g.items.map((x: any) => x.id).sort(), ['distance', 'pets']);
    assert.equal(g.open, 2);
  } finally { s.close(); }
});
