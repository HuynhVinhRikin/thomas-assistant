import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Số phiên bản đọc từ package.json (chạy từ src/ hay dist/src/ đều tìm được). */
function read(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 4; i++, dir = path.dirname(dir)) {
    try { const v = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version; if (v) return String(v); } catch { /* lên thư mục cha */ }
  }
  return 'unknown';
}
export const VERSION = read();
