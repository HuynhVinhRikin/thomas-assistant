import fs from 'node:fs';
import path from 'node:path';
import { config, DATA_DIR } from './config.js';
import * as local from './ollama.js';
import { activeModel } from './model.js';
import * as anthropic from './anthropic.js';

// Chọn model chạy dưới platform. Khách chỉ gọi API của platform nên không biết bên dưới là local hay Anthropic.
// Ưu tiên: lựa chọn đã lưu từ trang /platform (data/backend.json) > LLM_BACKEND trong .env > ollama.
export const BACKENDS = ['ollama', 'anthropic'];
const file = path.join(DATA_DIR, 'backend.json');
let current = (() => {
  try { const b = JSON.parse(fs.readFileSync(file, 'utf8')).backend; if (BACKENDS.includes(b)) return b; } catch {}
  return BACKENDS.includes(config.llmBackend) ? config.llmBackend : 'ollama';
})();

export const backend = () => current;
export function setBackend(b) {
  if (!BACKENDS.includes(b)) throw Object.assign(new Error('backend phải là ollama hoặc anthropic'), { status: 400, code: 'invalid_backend' });
  current = b;
  fs.writeFileSync(file, JSON.stringify({ backend: b }), { mode: 0o600 });
}
/** Tên model đang chạy (dùng cho cache key: đổi backend thì không được trả nhầm câu của model kia). */
export const modelName = () => (current === 'anthropic' ? 'anthropic:' + config.anthropicModel : 'ollama:' + activeModel());
/** Tên model của một backend cụ thể (không đổi backend đang chạy). */
export const modelFor = (b) => (b === 'anthropic' ? 'anthropic:' + config.anthropicModel : 'ollama:' + activeModel());
export const chat = (messages, opts) => (current === 'anthropic' ? anthropic.chat(messages, opts) : local.chat(messages, opts));
export const anthropicInfo = anthropic.info;

/** Gọi đích danh một backend (dùng cho công cụ đo tốc độ, không đổi backend đang chạy). */
export const chatWith = (b, messages, opts) => (b === 'anthropic' ? anthropic.chat(messages, opts) : local.chat(messages, opts));
export const localPs = local.ps;
