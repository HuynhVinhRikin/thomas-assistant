import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tkb-'));
process.env.DATA_DIR = dir;
const kb = await import('../lib/tenant-kb.js');
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('TKB-01 nạp, thay tài liệu trùng tên, xóa; không lẫn giữa các key', () => {
  kb.add('aaaaaa', { title: 'Giá', text: 'Sơn gel 150k' });
  const r = kb.add('aaaaaa', { title: 'Giá', text: 'Sơn gel 170k' });
  assert.equal(r.docs.length, 1);
  assert.match(kb.block('aaaaaa', 'sơn gel bao nhiêu'), /170k/);
  assert.equal(kb.block('bbbbbb', 'sơn gel'), '');
  assert.equal(kb.block('admin', 'sơn gel'), '');
  assert.equal(kb.remove('aaaaaa', r.docs[0].id).docs.length, 0);
  assert.throws(() => kb.add('aaaaaa', { title: '', text: 'x' }), /tên/);
  assert.throws(() => kb.add('../x', { title: 'a', text: 'x' }), /key/);
});

test('TKB-02 kho lớn: chỉ gửi đoạn liên quan, không vượt ngân sách', () => {
  const filler = Array.from({ length: 12 }, (_, i) => `Mục ${i}: ${'nội dung chung của tiệm. '.repeat(15)}`).join('\n\n');
  kb.add('cccccc', { title: 'Dài', text: filler + '\n\nTiệm có chỗ đậu xe máy miễn phí trước cửa.' });
  const got = kb.pick('cccccc', 'đậu xe ở đâu');
  assert.ok(got.some((c) => c.text.includes('đậu xe máy')));
  assert.ok(got.reduce((a, c) => a + c.text.length, 0) <= kb.LIMITS.budget);
});
