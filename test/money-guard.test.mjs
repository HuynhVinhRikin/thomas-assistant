import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mg-'));
const G = await import('../lib/money-guard.js');
const SRC = ['Phòng Bãi Dứa: 550.000đ/đêm ngày thường, 750k cuối tuần. Phụ thu 100k/khách.'];

test('MG-01 đọc số tiền: 550k, 1,2tr, 1.200.000đ, 550.000; bỏ số nhỏ, năm, giờ', () => {
  assert.deepEqual(G.amounts('giá 550k, 1,2tr hoặc 1.200.000đ, 550.000 ạ'), [550000, 1200000, 1200000, 550000]);
  assert.deepEqual(G.amounts('năm 2027, 14h, 2 khách, 30 phút'), []);
});

test('MG-02 cho qua số có trong dữ liệu và số tính được (đơn giá × đêm, cộng hai khoản); cờ số bịa', () => {
  assert.deepEqual(G.check('Dạ phòng Bãi Dứa 550k/đêm ạ', SRC).flagged, []);
  assert.deepEqual(G.check('2 đêm là 1.100.000đ ạ', SRC).flagged, [], '550k × 2');
  assert.deepEqual(G.check('một đêm thường một đêm cuối tuần: 1,3tr', SRC).flagged, [], '550k + 750k');
  assert.deepEqual(G.check('Dạ giá 450k/đêm ạ', SRC).flagged, [450000]);
  assert.deepEqual(G.check('Dạ giá 450k/đêm ạ', []).flagged, [450000]);
});

test('MG-03 chế độ: warn giữ câu, block thay câu, off bỏ qua; câu trả lời cũ của model không làm nguồn', () => {
  assert.deepEqual(G.apply('giá 450k', SRC, 'warn'), { text: 'giá 450k', flagged: [450000], blocked: false });
  assert.equal(G.apply('giá 450k', SRC, 'block').text, G.FALLBACK);
  assert.equal(G.apply('giá 450k', SRC, 'off').flagged.length, 0);
  const src = G.sourcesOf([{ role: 'system', content: SRC[0] }, { role: 'assistant', content: 'giá 450k' }, { role: 'user', content: 'rẻ hơn không' }]);
  assert.deepEqual(G.check('vẫn 450k ạ', src).flagged, [450000]);
  assert.equal(G.getMode(), 'warn', 'mặc định chỉ cảnh báo');
  assert.equal(G.setMode('block'), 'block'); assert.throws(() => G.setMode('x'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, 'money-guard.json'), 'utf8')).mode, 'block');
});
