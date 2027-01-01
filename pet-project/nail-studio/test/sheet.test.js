import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSheet } from '../lib/sheet.js';

test('ghi thẳng Sheets API: tạo tab, thêm dòng, sửa đúng dòng', async () => {
  const keyFile = join(mkdtempSync(join(tmpdir(), 'nail-')), 'k.json');
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  writeFileSync(keyFile, JSON.stringify({ client_email: 'bot@x.test', private_key: privateKey }));
  let title = 'Untitled';
  const grid = [['tiêu đề']];
  const fetchImpl = async (url, o) => {
    const u = decodeURIComponent(String(url));
    const ok = (j) => ({ ok: true, status: 200, json: async () => j });
    if (u.includes('oauth2')) return ok({ access_token: 't' });
    if (u.includes('?fields=')) return ok({ sheets: [{ properties: { sheetId: 7, title } }] });
    if (u.endsWith(':batchUpdate')) { title = 'LichHen'; return ok({ replies: [] }); }
    if (u.includes(':append')) { grid.push(...JSON.parse(o.body).values); return ok({}); }
    const row = /!A(\d+)/.exec(u)?.[1];
    if (o.method === 'PUT') { grid[row - 1] = JSON.parse(o.body).values[0]; return ok({}); }
    return ok({ values: grid.slice(Number(row) - 1) });
  };
  const call = createSheet({ keyFile, fetchImpl });
  const conf = { url: 'https://docs.google.com/spreadsheets/d/abc123/edit?gid=1' };
  const row = { id: 'M1', date: '2027-01-05', time: '15:00', phone: '0912345678', status: 'Đã đặt', staff: 'Vy' };
  await call(conf, 'upsert', { row });
  await call(conf, 'upsert', { row: { ...row, status: 'Đã hủy' } });
  const { rows } = await call(conf, 'list');
  assert.equal(title, 'LichHen');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'Đã hủy');
  assert.equal(rows[0].phone, '0912345678');
});
