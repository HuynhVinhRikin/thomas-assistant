import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './config.js';

const file = path.join(DATA_DIR, 'admin.json');
const SESSION_MS = 12 * 3600_000;
const COOKIE = 'thomas_sid';

const hash = (pw, salt) => crypto.scryptSync(pw, salt, 64, { N: 16384 }).toString('hex');
export const isConfigured = () => fs.existsSync(file);

export function setCredentials(username, password) {
  if (!/^[\w.@-]{3,40}$/.test(username)) throw new Error('Username 3–40 ký tự (chữ, số, . _ - @)');
  if (password.length < 10) throw new Error('Password tối thiểu 10 ký tự');
  const salt = crypto.randomBytes(16).toString('hex');
  fs.writeFileSync(file, JSON.stringify({ username, salt, hash: hash(password, salt) }), { mode: 0o600 });
  sessions.clear(); // đổi mật khẩu thì đăng xuất mọi phiên
}

function checkPassword(username, password) {
  if (!isConfigured()) return false;
  const a = JSON.parse(fs.readFileSync(file, 'utf8'));
  const h = Buffer.from(hash(String(password), a.salt), 'hex'); // luôn tính hash để thời gian không lộ username đúng/sai
  const okUser = a.username.length === String(username).length && crypto.timingSafeEqual(Buffer.from(a.username), Buffer.from(String(username)));
  return crypto.timingSafeEqual(h, Buffer.from(a.hash, 'hex')) && okUser;
}

// chống dò mật khẩu: 5 lần sai → khoá IP 15 phút
const fails = new Map();
export function lockedFor(ip) {
  const f = fails.get(ip);
  return f && f.until > Date.now() ? Math.ceil((f.until - Date.now()) / 60000) : 0;
}

const sessions = new Map();
export function login(ip, username, password) {
  if (lockedFor(ip)) return { error: 'locked', minutes: lockedFor(ip) };
  if (!checkPassword(username, password)) {
    const f = fails.get(ip) || { n: 0, until: 0 };
    f.n++;
    if (f.n >= 5) { f.until = Date.now() + 15 * 60_000; f.n = 0; }
    fails.set(ip, f);
    return { error: 'invalid' };
  }
  fails.delete(ip);
  const sid = crypto.randomBytes(32).toString('hex');
  sessions.set(sid, Date.now() + SESSION_MS);
  return { sid };
}
export const logout = (sid) => sessions.delete(sid);

export function sessionId(req) {
  const m = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]{64})`));
  return m ? m[1] : null;
}
export function hasSession(req) {
  const sid = sessionId(req);
  const exp = sid && sessions.get(sid);
  if (!exp) return false;
  if (exp < Date.now()) { sessions.delete(sid); return false; }
  return true;
}
export const cookie = (sid, secure) =>
  `${COOKIE}=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${sid ? SESSION_MS / 1000 : 0}${secure ? '; Secure' : ''}`;
