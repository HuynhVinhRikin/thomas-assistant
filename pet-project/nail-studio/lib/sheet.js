// Hai cách nối Google Sheet, cùng một giao diện call('list' | 'upsert'):
//  - link file Sheet + khóa service account (data/google-key.json): ghi thẳng qua Sheets API
//  - link Apps Script (…/exec) + mã bí mật
import { createSign } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

const TAB = 'LichHen';
const KEYS = ['id', 'createdAt', 'date', 'time', 'end', 'services', 'minutes', 'price', 'name', 'phone', 'status', 'source', 'note', 'staff'];
const TITLES = ['Mã lịch', 'Tạo lúc', 'Ngày', 'Giờ', 'Kết thúc', 'Dịch vụ', 'Số phút', 'Tạm tính (đ)', 'Tên khách', 'SĐT', 'Trạng thái', 'Nguồn', 'Ghi chú', 'Thợ'];
const sheetIdOf = (url) => /^https:\/\/docs\.google\.com\/spreadsheets\/d\/([\w-]+)/.exec(url)?.[1];

export function serviceEmail(keyFile) {
  return keyFile && existsSync(keyFile) ? JSON.parse(readFileSync(keyFile, 'utf8')).client_email : null;
}

export function createSheet({ keyFile, fetchImpl = fetch }) {
  let token = null;
  const ready = new Set();

  async function accessToken() {
    const now = Math.floor(Date.now() / 1000);
    if (token && token.exp - 60 > now) return token.value;
    const key = JSON.parse(readFileSync(keyFile, 'utf8'));
    const aud = 'https://oauth2.googleapis.com/token';
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: key.client_email, scope: 'https://www.googleapis.com/auth/spreadsheets', aud, iat: now, exp: now + 3600 })}`;
    const sig = createSign('RSA-SHA256').update(unsigned).sign(key.private_key, 'base64url');
    const res = await fetchImpl(aud, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${sig}` }), signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`Google từ chối khóa (HTTP ${res.status})`);
    token = { value: (await res.json()).access_token, exp: now + 3600 };
    return token.value;
  }

  async function api(id, method, path, body) {
    const res = await fetchImpl(`https://sheets.googleapis.com/v4/spreadsheets/${id}${path}`, { method, headers: { authorization: `Bearer ${await accessToken()}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(8000) });
    if (res.status === 403 || res.status === 404) throw new Error(`Chưa được quyền. Chia sẻ file Sheet cho ${serviceEmail(keyFile)} với quyền Người chỉnh sửa.`);
    if (!res.ok) throw new Error(`Google Sheets HTTP ${res.status}`);
    return res.json();
  }
  const values = async (id, range) => (await api(id, 'GET', `/values/${encodeURIComponent(range)}`)).values ?? [];
  // RAW: SĐT giữ số 0, chữ khách gõ không bị hiểu là công thức
  const put = (id, range, rows) => api(id, 'PUT', `/values/${encodeURIComponent(range)}?valueInputOption=RAW`, { values: rows });

  /** Lần đầu: tạo tab LichHen, định dạng chữ, dòng tiêu đề, danh sách trạng thái. */
  async function prepare(id) {
    if (ready.has(id)) return;
    const { sheets } = await api(id, 'GET', '?fields=sheets.properties');
    let tab = sheets.map((s) => s.properties).find((p) => p.title === TAB);
    if (!tab) {
      const first = sheets[0].properties;
      // file mới chỉ có dòng tiêu đề thì dùng luôn tab đầu, không đè dữ liệu của người khác
      if ((await values(id, `'${first.title.replace(/'/g, "''")}'!A1:N3`)).length <= 1) {
        await api(id, 'POST', ':batchUpdate', { requests: [{ updateSheetProperties: { properties: { sheetId: first.sheetId, title: TAB }, fields: 'title' } }] });
        tab = first;
      } else tab = (await api(id, 'POST', ':batchUpdate', { requests: [{ addSheet: { properties: { title: TAB } } }] })).replies[0].addSheet.properties;
      const status = { sheetId: tab.sheetId, startRowIndex: 1, startColumnIndex: 10, endColumnIndex: 11 };
      await api(id, 'POST', ':batchUpdate', { requests: [
        { repeatCell: { range: { sheetId: tab.sheetId, startColumnIndex: 0, endColumnIndex: KEYS.length }, cell: { userEnteredFormat: { numberFormat: { type: 'TEXT' } } }, fields: 'userEnteredFormat.numberFormat' } },
        { repeatCell: { range: { sheetId: tab.sheetId, startRowIndex: 0, endRowIndex: 1 }, cell: { userEnteredFormat: { textFormat: { bold: true } } }, fields: 'userEnteredFormat.textFormat.bold' } },
        { updateSheetProperties: { properties: { sheetId: tab.sheetId, gridProperties: { frozenRowCount: 1 } }, fields: 'gridProperties.frozenRowCount' } },
        { setDataValidation: { range: status, rule: { condition: { type: 'ONE_OF_LIST', values: ['Đã đặt', 'Đã đến', 'Vắng', 'Đã hủy'].map((v) => ({ userEnteredValue: v })) }, showCustomUi: true } } },
      ] });
      await put(id, `${TAB}!A1:N1`, [TITLES]);
    }
    ready.add(id);
  }

  async function direct(id, action, { row }) {
    await prepare(id);
    const rows = await values(id, `${TAB}!A2:N`);
    if (action === 'list') return { rows: rows.filter((r) => r[2]).map((r) => Object.fromEntries(KEYS.map((k, i) => [k, String(r[i] ?? '')]))) };
    const cells = [KEYS.map((k) => String(row[k] ?? ''))];
    const i = rows.findIndex((r) => r[0] === row.id);
    if (i >= 0) await put(id, `${TAB}!A${i + 2}:N${i + 2}`, cells);
    else await api(id, 'POST', `/values/${encodeURIComponent(TAB + '!A:N')}:append?valueInputOption=RAW`, { values: cells });
    return {};
  }

  return async function call({ url, secret }, action, payload = {}) {
    const id = sheetIdOf(url);
    if (id) {
      if (!serviceEmail(keyFile)) throw new Error('Link này là file Sheet nhưng chưa có khóa data/google-key.json.');
      return direct(id, action, payload);
    }
    const res = await fetchImpl(url, { method: 'POST', redirect: 'follow', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ secret, action, ...payload }), signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`Sheet HTTP ${res.status}`);
    const j = await res.json().catch(() => null);
    if (!j?.ok) throw new Error(j?.error ? `Sheet báo: ${j.error}` : 'Link không trả về dữ liệu.');
    return j;
  };
}
