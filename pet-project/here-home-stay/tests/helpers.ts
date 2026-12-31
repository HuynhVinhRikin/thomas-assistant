import type { AddressInfo } from 'node:net';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { seedIfEmpty } from '../src/knowledge.js';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/auth.js';
import type { LlmClient } from '../src/llm.js';
import type { ChatCtx } from '../src/chat.js';

export const PASSWORD = 'mat-khau-test-123';

export function makeCtx(env: Record<string, string> = {}, llm: LlmClient | null = null, fetchImpl?: typeof fetch): ChatCtx {
  const cfg = loadConfig({
    DATABASE_PATH: ':memory:', APP_ORIGIN: 'http://localhost:3000', WIDGET_ALLOWED_ORIGINS: 'https://site.example',
    ADMIN_PASSWORD_HASH: hashPassword(PASSWORD), SESSION_SECRET: 'x'.repeat(40), IP_RATE_LIMIT_PER_MIN: '1000', ...env,
  });
  const db = openDb(':memory:');
  seedIfEmpty(db, 'data/homestay.demo.json');
  const clock = { now: () => new Date('2026-06-01T05:00:00Z') };
  return { cfg, db, clock, llm, fetchImpl };
}

export async function startServer(ctx: ChatCtx) {
  const server = createApp(ctx).listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, close: () => server.close() };
}

export async function say(ctx: ChatCtx, conversationId: string | null, message: string) {
  const { handleChat } = await import('../src/chat.js');
  return handleChat(ctx, { conversationId, message });
}
