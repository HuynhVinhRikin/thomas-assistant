// Cấu hình kết nối: trang /admin ghi vào data/settings.json (ưu tiên hơn .env), có hiệu lực ngay.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { dirname } from 'node:path';

const FIELDS = { SHEET_URL: '', SHEET_SECRET: '', LLM_BASE_URL: '', LLM_API_KEY: '', LLM_MODEL: 'qwen3:0.6b', WIDGET_ALLOWED_ORIGINS: '' };
const SECRETS = ['SHEET_SECRET', 'LLM_API_KEY'];

export function createSettings({ file, env }) {
  let saved = {};
  try { saved = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const write = () => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file + '.tmp', JSON.stringify(saved, null, 1), { mode: 0o600 }); renameSync(file + '.tmp', file); };
  const get = (k) => saved[k] ?? env[k] ?? FIELDS[k];
  // chưa đặt mật khẩu thì sinh một cái, không bao giờ để trang admin mở trống
  if (!env.ADMIN_PASSWORD && !saved.ADMIN_PASSWORD) { saved.ADMIN_PASSWORD = randomBytes(9).toString('base64url'); write(); }
  const password = env.ADMIN_PASSWORD || saved.ADMIN_PASSWORD;
  const hash = (s) => createHash('sha256').update(String(s)).digest();

  return {
    get, password,
    check: (given) => timingSafeEqual(hash(given), hash(password)),
    origins: () => get('WIDGET_ALLOWED_ORIGINS').split(/[\s,]+/).filter(Boolean),
    /** Cho trang admin: khóa bí mật chỉ báo đã có hay chưa. */
    view: () => Object.fromEntries(Object.keys(FIELDS).map((k) => [k, SECRETS.includes(k) ? Boolean(get(k)) : get(k)])),
    /** Trả về câu lỗi, hoặc null nếu đã lưu. Ô bí mật để trống = giữ khóa cũ. */
    save(input) {
      const next = {};
      for (const k of Object.keys(FIELDS)) {
        if (typeof input[k] !== 'string') continue;
        const v = input[k].trim();
        if (v.length > 500) return `${k} quá dài.`;
        if (SECRETS.includes(k) && !v) continue;
        next[k] = v;
      }
      if (next.SHEET_URL && !/^https:\/\/\S+$/.test(next.SHEET_URL)) return 'Link Google Sheet phải bắt đầu bằng https://';
      if (next.LLM_BASE_URL && !/^https?:\/\/\S+$/.test(next.LLM_BASE_URL)) return 'Địa chỉ API phải bắt đầu bằng http:// hoặc https://';
      const list = (next.WIDGET_ALLOWED_ORIGINS ?? '').split(/[\s,]+/).filter(Boolean);
      try { if (next.WIDGET_ALLOWED_ORIGINS !== undefined) next.WIDGET_ALLOWED_ORIGINS = list.map((u) => { const o = new URL(u).origin; if (!/^https?:/.test(o)) throw 0; return o; }).join(','); }
      catch { return 'Website khách ghi dạng https://tentiem.vn'; }
      // đổi sang máy chủ AI khác mà không nhập key mới: không gửi key cũ sang đó
      if (next.LLM_BASE_URL !== undefined && next.LLM_BASE_URL !== get('LLM_BASE_URL') && !next.LLM_API_KEY) next.LLM_API_KEY = '';
      Object.assign(saved, next);
      write();
      return null;
    },
  };
}
