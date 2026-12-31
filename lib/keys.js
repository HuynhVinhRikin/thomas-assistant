import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './config.js';

const file = path.join(DATA_DIR, 'keys.json');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const load = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {});
const save = (o) => fs.writeFileSync(file, JSON.stringify(o, null, 2), { mode: 0o600 });

/** Tạo key mới. Key gốc chỉ trả về đúng 1 lần, ở đĩa chỉ lưu hash. */
export function createKey(name = 'unnamed') {
  const key = 'th_' + crypto.randomBytes(24).toString('hex');
  const all = load();
  all[sha(key)] = { name: String(name).slice(0, 60), created: new Date().toISOString(), prefix: key.slice(0, 7) };
  save(all);
  return key;
}
export function verifyKey(key) {
  if (!key) return null;
  const rec = load()[sha(key)];
  return rec ? { id: sha(key).slice(0, 12), ...rec } : null;
}
export const listKeys = () => Object.entries(load()).map(([h, r]) => ({ id: h.slice(0, 12), ...r }));
export function revokeKey(id) {
  const all = load();
  const h = Object.keys(all).find((x) => x.startsWith(id));
  if (!h) return false;
  delete all[h];
  save(all);
  return true;
}
