import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8')).version; } catch { return 'unknown'; } })();
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data'); // DATA_DIR chỉ để test/triển khai riêng
fs.mkdirSync(DATA_DIR, { recursive: true });

// nạp .env đơn giản (không cần dotenv)
const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

const num = (v, d) => (Number.isFinite(+v) && +v > 0 ? +v : d);

function adminToken() {
  if (process.env.ADMIN_TOKEN) return process.env.ADMIN_TOKEN;
  const f = path.join(DATA_DIR, 'admin-token');
  if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8').trim();
  const t = 'adm_' + crypto.randomBytes(24).toString('hex');
  fs.writeFileSync(f, t, { mode: 0o600 });
  return t;
}

export const config = {
  port: num(process.env.PORT, 3000),
  ollamaUrl: (process.env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/$/, ''),
  classifierUrl: (process.env.CLASSIFIER_URL || 'http://127.0.0.1:3100').replace(/\/$/, ''), // service PhoBERT (classifier/server.py)
  llmBackend: (process.env.LLM_BACKEND || 'ollama').toLowerCase(),
  anthropicApiKey: process.env.ANTHROPIC_API_KEY || '',
  anthropicModel: process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5',
  model: process.env.MODEL || 'qwen3:0.6b',
  adminToken: adminToken(),
  rateLimitPerMin: num(process.env.RATE_LIMIT_PER_MIN, 30),
  llmConcurrency: num(process.env.LLM_CONCURRENCY, 2),
  cacheTtlMs: num(process.env.CACHE_TTL_SEC, 3600) * 1000,
  maxInputChars: num(process.env.MAX_INPUT_CHARS, 24000), // system prompt + context của khách thường dài
  thinkBudget: num(process.env.THINK_BUDGET_TOKENS, 1500), // token thêm cho phần suy nghĩ khi client bật think
  numCtx: num(process.env.NUM_CTX, 8192),
  numThread: num(process.env.NUM_THREAD, 0), // 0 = để Ollama tự chọn
  numBatch: num(process.env.NUM_BATCH, 0), // 0 = mặc định của Ollama (512)
  keepAlive: process.env.KEEP_ALIVE || '24h', // giữ model trong RAM bao lâu sau lượt cuối
};
