import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, config } from './config.js';

const file = path.join(DATA_DIR, 'keys.json');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const load = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {});
const save = (o) => fs.writeFileSync(file, JSON.stringify(o, null, 2), { mode: 0o600 });

// Bản sao mã hoá AES-256-GCM của key để admin sao chép lại khi test (khoá mã hoá suy ra từ ADMIN_TOKEN).
// Key tạo trước khi có tính năng này chỉ có hash nên không lấy lại được.
const encKey = () => crypto.createHash('sha256').update('keys-copy:' + config.adminToken).digest();
function seal(plain) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', encKey(), iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), ct].map((b) => b.toString('base64')).join('.');
}
function unseal(blob) {
  try {
    const [iv, tag, ct] = blob.split('.').map((x) => Buffer.from(x, 'base64'));
    const d = crypto.createDecipheriv('aes-256-gcm', encKey(), iv); d.setAuthTag(tag);
    return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
  } catch { return null; }
}

/** Lấy lại key gốc (chỉ admin gọi). null nếu key cũ không có bản sao hoặc ADMIN_TOKEN đã đổi. */
export function revealKey(id) {
  const rec = Object.entries(load()).find(([h]) => h.startsWith(id))?.[1];
  return rec?.enc ? unseal(rec.enc) : null;
}

/** Tạo key mới. Key gốc chỉ trả về đúng 1 lần, ở đĩa chỉ lưu hash. */
export function createKey(name = 'unnamed', model = null) {
  const key = 'th_' + crypto.randomBytes(24).toString('hex');
  const all = load();
  all[sha(key)] = { name: String(name).slice(0, 60), created: new Date().toISOString(), prefix: key.slice(0, 7), model: model || null, enc: seal(key) };
  save(all);
  return key;
}
export function verifyKey(key) {
  if (!key) return null;
  const rec = load()[sha(key)];
  if (!rec) return null;
  const { enc, ...pub } = rec;
  return { id: sha(key).slice(0, 12), ...pub };
}
export const listKeys = () => Object.entries(load()).map(([h, { enc, ...r }]) => ({ id: h.slice(0, 12), ...r, copyable: !!enc }));
/** Gán model Thomas (pipeline đã xuất bản) cho key; null = theo model mặc định ở Tổng quan. */
export function setKeyModel(id, model) {
  const all = load();
  const h = Object.keys(all).find((x) => x.startsWith(id));
  if (!h) return false;
  all[h].model = model || null;
  save(all);
  return true;
}
export function revokeKey(id) {
  const all = load();
  const h = Object.keys(all).find((x) => x.startsWith(id));
  if (!h) return false;
  delete all[h];
  save(all);
  return true;
}
