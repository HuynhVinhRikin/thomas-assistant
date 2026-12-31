import fs from 'node:fs';
import path from 'node:path';
import { config, DATA_DIR } from './config.js';

// Model local (Ollama) đang trả lời khách. Chọn từ DANH SÁCH model có trên Ollama ở /platform, lưu ở data/model.json.
// Danh sách là nguồn quyết định. MODEL trong .env chỉ là phương án dự phòng lần đầu, khi chưa ai chọn gì.
const file = path.join(DATA_DIR, 'model.json');
let current = (() => { try { const m = JSON.parse(fs.readFileSync(file, 'utf8')).model; if (typeof m === 'string' && /^[\w.\-:\/]{1,160}$/.test(m)) return m; } catch {} return null; })();
export const activeModel = () => current || config.model;
export function setActiveModel(name) {
  if (typeof name !== 'string' || !/^[\w.\-:\/]{1,160}$/.test(name)) throw Object.assign(new Error('Tên model không hợp lệ'), { status: 400, code: 'invalid_model' });
  current = name; // luôn lưu đúng cái được chọn, kể cả khi trùng MODEL trong .env (không để .env đè lên lựa chọn)
  fs.writeFileSync(file, JSON.stringify({ model: current }), { mode: 0o600 });
  return activeModel();
}
/**
 * Đảm bảo model đang dùng nằm trong danh sách model chat có trên Ollama.
 * Chưa chọn gì hoặc model đã chọn không còn: ưu tiên MODEL của .env nếu có trên máy, không thì model nhỏ nhất. Trả về model đang dùng.
 */
export function ensureActive(chatNames) {
  if (!chatNames.length || chatNames.includes(activeModel())) return activeModel();
  return setActiveModel(chatNames.includes(config.model) ? config.model : chatNames[0]);
}
