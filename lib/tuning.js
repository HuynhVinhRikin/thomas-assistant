import fs from 'node:fs';
import path from 'node:path';
import { config, DATA_DIR } from './config.js';

// Thông số tốc độ chỉnh trực tiếp từ /platform (tab Monitor), có hiệu lực ngay ở request kế tiếp, không cần khởi động lại.
// Ưu tiên: giá trị đã lưu ở data/tuning.json > .env > mặc định. Muốn quay về .env thì bấm "Về mặc định" (xóa file).
export const SPEC = {
  numCtx: { env: 'NUM_CTX', label: 'num_ctx (độ dài ngữ cảnh)', min: 512, max: 32768, step: 512, unit: 'token', def: config.numCtx, hint: 'Ngữ cảnh model nhìn thấy = system prompt + lịch sử chat + câu trả lời, cũng là RAM KV cache. Chat homestay chỉ cần khoảng 2.000–3.000 token nên 4096 là đủ, bớt RAM và thường nhanh hơn. Hạ quá thấp thì model quên dữ liệu. Đổi giá trị này thì Ollama nạp lại model một lần (lượt kế tiếp chậm hơn).' },
  numThread: { env: 'NUM_THREAD', label: 'Luồng CPU', min: 0, max: 64, step: 1, unit: '0 = tự động', def: config.numThread, hint: 'Bằng số nhân hiệu năng vật lý (không phải tổng số nhân). Máy 10 nhân có 4 nhân hiệu năng: thử 4. Đặt bằng tổng nhân thường chậm hơn. Trên máy chạy GPU/Metal ít ảnh hưởng. 0 = để Ollama tự chọn.' },
  numBatch: { env: 'NUM_BATCH', label: 'num_batch (đọc prompt song song)', min: 0, max: 4096, step: 128, unit: '0 = mặc định 512', def: config.numBatch, hint: 'Số token đọc prompt mỗi bước. Tăng lên 1024 có thể giảm thời gian đọc prompt dài, tốn thêm RAM. Prompt Here Stay chỉ khoảng 700 token nên thường để 0.' },
  keepAlive: { env: 'KEEP_ALIVE', label: 'Giữ model trong RAM', type: 'text', def: config.keepAlive, hint: 'Sau lượt cuối, giữ model trong RAM bao lâu: 30m, 2h, hoặc -1 (mãi). Ollama mặc định 5 phút nên khách nhắn thưa gặp lượt chậm vì phải nạp lại.' },
  llmConcurrency: { env: 'LLM_CONCURRENCY', label: 'Số request model chạy cùng lúc', min: 1, max: 16, step: 1, unit: 'request', def: config.llmConcurrency, hint: 'Chạy CPU: để 1–2. Song song nhiều request trên CPU làm mỗi request chậm đi, tổng không nhanh hơn. Request vượt số này xếp hàng chờ.' },
  thinkBudget: { env: 'THINK_BUDGET_TOKENS', label: 'Token thêm cho chế độ suy nghĩ', min: 100, max: 8000, step: 100, unit: 'token', def: config.thinkBudget, hint: 'Chỉ dùng khi khách bật chế độ suy nghĩ; chế độ nhanh không tốn. 1500 là đủ cho model 0.6B.' },
};
const file = path.join(DATA_DIR, 'tuning.json');
let saved = {};
try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}

function clean(k, v) {
  const s = SPEC[k];
  if (s.type === 'text') { const t = String(v ?? '').trim(); if (!/^(-1|\d+(\.\d+)?(ms|s|m|h)?)$/.test(t)) throw Object.assign(new Error(`${s.label}: dùng dạng 30m, 2h, 300s hoặc -1`), { status: 400, code: 'invalid_tuning' }); return t; }
  const n = Math.round(+v);
  if (!Number.isFinite(n) || n < s.min || n > s.max) throw Object.assign(new Error(`${s.label}: phải từ ${s.min} đến ${s.max}`), { status: 400, code: 'invalid_tuning' });
  return n;
}
for (const k of Object.keys(saved)) { if (!SPEC[k]) delete saved[k]; else try { saved[k] = clean(k, saved[k]); } catch { delete saved[k]; } }

/** Giá trị đang áp dụng. Đọc mỗi lần gọi model nên đổi là có hiệu lực ngay. */
export const tune = new Proxy({}, { get: (_, k) => (k in saved ? saved[k] : SPEC[k]?.def) });

export function snapshot() {
  return { values: Object.fromEntries(Object.keys(SPEC).map((k) => [k, tune[k]])), custom: Object.keys(saved),
    spec: Object.fromEntries(Object.entries(SPEC).map(([k, s]) => [k, { env: s.env, label: s.label, type: s.type || 'number', min: s.min, max: s.max, step: s.step, unit: s.unit || '', def: s.def, hint: s.hint }])) };
}
export function update(patch) {
  const next = { ...saved };
  for (const [k, v] of Object.entries(patch || {})) { if (!SPEC[k]) continue; next[k] = clean(k, v); }
  saved = next;
  fs.writeFileSync(file, JSON.stringify(saved, null, 1), { mode: 0o600 });
  wake?.();
  return snapshot();
}
export function reset() { saved = {}; try { fs.unlinkSync(file); } catch {} wake?.(); return snapshot(); }
let wake = null;
export const onChange = (fn) => { wake = fn; };
