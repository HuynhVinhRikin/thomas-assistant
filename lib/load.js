import fs from 'node:fs';
import os from 'node:os';
// Đếm việc đang chạy trên Ollama (model trả lời + model vector) để biết CPU có bị chia không.
// Mỗi việc ghi lại: lúc bắt đầu có bao nhiêu việc khác đang chạy, và trong suốt thời gian chạy có lúc nào đông nhất bao nhiêu việc khác.
const running = new Set();

/** @param {'llm'|'embed'} kind */
export function begin(kind) {
  const op = { kind, atStart: running.size, peak: running.size };
  running.add(op);
  for (const o of running) o.peak = Math.max(o.peak, running.size - 1); // số việc KHÁC chạy cùng lúc
  return op;
}
export function end(op) { running.delete(op); }
export const inflight = () => ({ total: running.size, llm: [...running].filter((o) => o.kind === 'llm').length, embed: [...running].filter((o) => o.kind === 'embed').length });

/** RAM còn dùng được (GB). Linux: MemAvailable (tính cả cache giải phóng được); os.freemem() báo thấp hơn thật nhiều. */
export function memGb(readFile = () => fs.readFileSync('/proc/meminfo', 'utf8')) {
  let free = os.freemem();
  try { const m = readFile().match(/^MemAvailable:\s+(\d+)\s*kB/m); if (m) free = +m[1] * 1024; } catch {}
  return { totalGb: +(os.totalmem() / 2 ** 30).toFixed(2), freeGb: +(free / 2 ** 30).toFixed(2) };
}
