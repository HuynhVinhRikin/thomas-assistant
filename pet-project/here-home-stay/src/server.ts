import './env.js';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { seedIfEmpty } from './knowledge.js';
import { CircuitBreaker, createLlmClient } from './llm.js';
import { getLlmSettings, tuningOf } from './settings.js';
import { createApp } from './app.js';
import { SheetSync, SheetsClient, loadServiceAccount } from './sheets.js';
import { purgeOldConversations, type ChatCtx } from './chat.js';
import { systemClock } from './util.js';

const cfg = loadConfig();
const db = openDb(cfg.databasePath);
seedIfEmpty(db);
const ctx: ChatCtx = { cfg, db, clock: systemClock, llm: createLlmClient(cfg, fetch, new CircuitBreaker(), () => tuningOf(getLlmSettings(db))), sheets: null };

if (cfg.googleSheetId) {
  const sheets = new SheetSync(ctx, new SheetsClient(cfg.googleSheetId, loadServiceAccount(cfg)));
  ctx.sheets = sheets;
  const r = await sheets.syncAll();
  console.log(r.ok ? 'Google Sheet: đã đồng bộ' : `Google Sheet: lỗi, dùng dữ liệu đã lưu (${r.error})`);
  sheets.start(cfg.sheetSyncSeconds);
}

const purge = () => { const n = purgeOldConversations(db, cfg, systemClock); if (n) console.log(`[retention] đã xóa ${n} cuộc trò chuyện cũ`); };
purge();
setInterval(purge, 24 * 3600 * 1000).unref();

createApp(ctx).listen(cfg.port, process.env.HOST || '0.0.0.0', () => {
  console.log(`Homestay chat chạy tại ${cfg.appOrigin} (port ${cfg.port}) - chế độ ${cfg.llmMode.toUpperCase()}`);
  if (cfg.llmMode === 'mock') console.log('Đang ở MOCK mode: trả lời theo dữ liệu, KHÔNG phải AI thật.');
  if (!cfg.adminPasswordHash) console.warn('Chưa có ADMIN_PASSWORD_HASH: trang admin bị tắt. Tạo bằng: npm run hash-password -- "mat-khau"');
  if (!cfg.sessionSecret) console.warn('Chưa có SESSION_SECRET: tự sinh tạm, admin sẽ bị đăng xuất khi restart.');
});
