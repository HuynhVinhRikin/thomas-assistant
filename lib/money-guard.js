// Bộ lọc số tiền ở đầu ra (P2): số tiền trong câu model viết phải có trong dữ liệu khách gửi lên
// (system prompt, lịch sử, câu khách, kết quả tool), hoặc tính được từ số có sẵn (đơn giá × số đêm, cộng hai khoản).
// Nằm ở Platform nên khách sửa code bên họ cũng không mất. Chế độ: off | warn (chỉ ghi Monitor) | block (thay câu).
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';

export const MODES = ['off', 'warn', 'block'];
export const FALLBACK = 'Dạ phần giá này em chưa có thông tin xác nhận, anh/chị liên hệ trực tiếp để được báo giá chính xác giúp em nhé.';
const MIN = 50_000, MAX = 100_000_000;

const file = path.join(DATA_DIR, 'money-guard.json');
let mode = 'warn';
try { const m = JSON.parse(fs.readFileSync(file, 'utf8')).mode; if (MODES.includes(m)) mode = m; } catch {}
export const getMode = () => mode;
export function setMode(m) {
  if (!MODES.includes(m)) throw Object.assign(new Error('Chế độ phải là off, warn hoặc block'), { status: 400, code: 'invalid_mode' });
  mode = m;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ mode }), { mode: 0o600 });
  return mode;
}

const MONEY = /(\d{1,3}(?:[.,]\d{3})+|\d+(?:[.,]\d+)?)\s*(k\b|nghìn|ngàn|tr\b|triệu|củ|đ\b|đồng|vnđ|vnd)?/gi;
/** Các số tiền trong một đoạn chữ: "550k", "1,2tr", "1.200.000đ", "550.000". strict: chỉ lấy số có đơn vị hoặc dấu phân cách nghìn. */
export function amounts(text, strict = true) {
  const out = [];
  for (const m of String(text || '').matchAll(MONEY)) {
    const raw = m[1], unit = (m[2] || '').toLowerCase();
    let v = Number(raw.replace(/[.,](?=\d{3}\b)/g, '').replace(',', '.'));
    if (!Number.isFinite(v)) continue;
    if (unit === 'k' || unit === 'nghìn' || unit === 'ngàn') v *= 1000;
    else if (unit === 'tr' || unit === 'triệu' || unit === 'củ') v *= 1_000_000;
    v = Math.round(v);
    if (v < MIN || v > MAX) continue;
    if (strict && !unit && !/[.,]\d{3}/.test(raw)) continue;
    out.push(v);
  }
  return out;
}

/** Số tiền được phép: có trong nguồn, hoặc đơn giá × 2..30, hoặc tổng hai số có sẵn. */
function allowedSet(sources) {
  const base = [...new Set(sources.flatMap((s) => amounts(s, false)))].slice(0, 300);
  const ok = new Set(base);
  for (const a of base) for (let n = 2; n <= 30; n++) ok.add(a * n);
  const few = base.slice(0, 60);
  for (let i = 0; i < few.length; i++) for (let j = i; j < few.length; j++) ok.add(few[i] + few[j]);
  return ok;
}

/** Kiểm câu model viết. sources: các đoạn chữ khách gửi lên (system, lịch sử, câu khách, kết quả tool). */
export function check(text, sources) {
  const found = amounts(text);
  if (!found.length) return { flagged: [] };
  const ok = allowedSet(sources);
  return { flagged: [...new Set(found.filter((v) => !ok.has(v)))] };
}

/** Áp theo chế độ hiện tại: trả câu gửi khách và số bị cờ (để ghi Monitor). */
export function apply(text, sources, m = mode) {
  if (m === 'off' || !text) return { text, flagged: [], blocked: false };
  const { flagged } = check(text, sources);
  if (!flagged.length) return { text, flagged, blocked: false };
  return m === 'block' ? { text: FALLBACK, flagged, blocked: true } : { text, flagged, blocked: false };
}

/** Các đoạn chữ làm nguồn từ messages kiểu OpenAI: system, user, tool. Bỏ câu trả lời cũ của model, để số bịa ở lượt trước không thành nguồn hợp lệ. */
export const sourcesOf = (messages) => (Array.isArray(messages) ? messages : []).filter((m) => m && m.role !== 'assistant').map((m) => (typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content ?? ''))).filter(Boolean);
