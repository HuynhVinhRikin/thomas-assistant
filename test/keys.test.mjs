import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'keys-'));
process.env.ADMIN_TOKEN = 'adm_test_token';
const keys = await import('../lib/keys.js');

test('tạo key rồi admin lấy lại được; danh sách không lộ bản mã hoá', () => {
  const k = keys.createKey('khach-a');
  const [row] = keys.listKeys();
  assert.equal(row.copyable, true);
  assert.equal('enc' in row, false);
  assert.equal(keys.revealKey(row.id), k);
  assert.equal(keys.verifyKey(k).name, 'khach-a');
  assert.equal('enc' in keys.verifyKey(k), false);
  assert.ok(!fs.readFileSync(path.join(process.env.DATA_DIR, 'keys.json'), 'utf8').includes(k), 'file không chứa key gốc dạng rõ');
});
test('key cũ (chỉ có hash) không lấy lại được', () => {
  const f = path.join(process.env.DATA_DIR, 'keys.json');
  const all = JSON.parse(fs.readFileSync(f, 'utf8'));
  const [h, rec] = Object.entries(all)[0]; delete rec.enc; all[h] = rec; fs.writeFileSync(f, JSON.stringify(all));
  assert.equal(keys.revealKey(h.slice(0, 12)), null);
  assert.equal(keys.listKeys()[0].copyable, false);
});
