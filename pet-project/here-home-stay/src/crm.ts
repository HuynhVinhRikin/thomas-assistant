import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Config } from './config.js';

/** CRM Here VT (lịch, đơn, khách, phòng & giá...) chạy chung tiến trình với chat: một domain, một lần đăng nhập. */
export interface CrmEmbed {
  /** Gửi request cho CRM. Truyền X-API-Key nội bộ nên chỉ gọi sau khi đã kiểm tra đăng nhập admin. */
  handle(req: any, res: any, withKey: boolean): void;
  /** Chạy một công cụ CRM như trợ lý chat (ghi nhật ký, đơn mang nguồn "agent"). */
  call(tool: string, args: Record<string, unknown>): any;
}

function findCrmDir(): string | null {
  let d = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 4; i++, d = dirname(d)) if (existsSync(join(d, 'here-vt-crm', 'server.js'))) return join(d, 'here-vt-crm');
  return null;
}

export function loadCrm(cfg: Config): CrmEmbed | null {
  if (cfg.databasePath === ':memory:') return null; // test: không nhúng CRM, tránh ghi file
  const dir = findCrmDir();
  if (!dir) return null;
  const apiKey = process.env.CRM_INTERNAL_KEY || randomBytes(24).toString('hex'); // chỉ dùng nội bộ, không lộ ra ngoài
  process.env.API_KEY = apiKey;
  process.env.DB_FILE = process.env.CRM_DB_FILE || join(dirname(cfg.databasePath), 'crm-db.json');
  process.env.PUBLIC_URL = cfg.appOrigin;
  const crm = createRequire(import.meta.url)(join(dir, 'server.js'));
  crm.load();
  return {
    handle(req, res, withKey) {
      if (withKey) req.headers['x-api-key'] = apiKey;
      crm.server.emit('request', req, res);
    },
    call(tool, args) {
      const t = crm.tools.find((x: any) => x.name === tool);
      if (!t) throw new Error(`CRM không có công cụ ${tool}`);
      return crm.runTool(t, args, 'Trợ lý Here (chat)');
    },
  };
}
