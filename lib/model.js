import fs from 'node:fs';
import path from 'node:path';
import { config, DATA_DIR } from './config.js';

// Model local (Ollama) đang trả lời khách. Chọn được lúc đang chạy từ /platform, lưu ở data/model.json.
// Ưu tiên: lựa chọn đã lưu > MODEL trong .env.
const file = path.join(DATA_DIR, 'model.json');
let current = (() => { try { const m = JSON.parse(fs.readFileSync(file, 'utf8')).model; if (typeof m === 'string' && /^[\w.\-:\/]{1,160}$/.test(m)) return m; } catch {} return null; })();
export const activeModel = () => current || config.model;
export function setActiveModel(name) {
  if (typeof name !== 'string' || !/^[\w.\-:\/]{1,160}$/.test(name)) throw Object.assign(new Error('Tên model không hợp lệ'), { status: 400, code: 'invalid_model' });
  current = name === config.model ? null : name; // chọn lại model của .env thì xóa lựa chọn đã lưu
  if (current) fs.writeFileSync(file, JSON.stringify({ model: current }), { mode: 0o600 }); else try { fs.unlinkSync(file); } catch {}
  return activeModel();
}
