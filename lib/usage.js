import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';

// Đếm sử dụng theo key theo tháng (để tính tiền khi bán API). { "2026-12": { "<keyId>": {requests, llm, tokens} } }
const file = path.join(DATA_DIR, 'usage.json');
let db = {};
try { db = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
let dirty = false;

export const month = () => new Date().toISOString().slice(0, 7);
const empty = () => ({ requests: 0, llm: 0, tokens: 0 });

/** requests = mọi câu hỏi; llm = số câu thật sự chạy model; tokens = prompt + completion của các câu đó. */
export function record(keyId, r) {
  if (keyId === 'admin') return;
  const m = (db[month()] ||= {});
  const u = (m[keyId] ||= empty());
  u.requests++;
  if (r.stage === 'llm') { u.llm++; u.tokens += (r.usage?.prompt_tokens || 0) + (r.usage?.completion_tokens || 0); }
  dirty = true;
}
export const get = (keyId) => ({ ...empty(), ...(db[month()]?.[keyId] || {}) });

setInterval(flush, 5000).unref();
process.on('exit', flush);
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { flush(); process.exit(0); });
function flush() {
  if (!dirty) return;
  dirty = false;
  fs.writeFileSync(file + '.tmp', JSON.stringify(db), { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
}
