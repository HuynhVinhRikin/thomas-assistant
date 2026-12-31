import express, { type NextFunction, type Request, type Response } from 'express';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { RateLimiter, SESSION_COOKIE, parseCookies, safeEqual, signSession, verifyPassword, verifySession } from './auth.js';
import { createBooking, deleteClosedBooking, listBookings, updateBookingStatus } from './bookings.js';
import { getHistory, handleChat, usageToday, type ChatCtx } from './chat.js';
import { HomestaySchema, getHomestay, publicConfig, saveHomestay } from './knowledge.js';
import { describeLlm } from './llm.js';
import { HttpError } from './util.js';

const PUBLIC_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public');
const PUBLIC_DIR_DEV = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');

export function createApp(ctx: ChatCtx) {
  const { cfg, db, clock } = ctx;
  const app = express();
  app.disable('x-powered-by');
  if (cfg.trustProxy) app.set('trust proxy', 1);
  const sessionSecret = cfg.sessionSecret || randomBytes(32).toString('hex');
  const ipLimiter = new RateLimiter(cfg.ipRatePerMin, 60_000);
  const loginLimiter = new RateLimiter(5, 15 * 60_000);

  const allowed = new Set([cfg.appOrigin, ...cfg.allowedOrigins]);
  const hasApiKey = (req: Request) => {
    if (!cfg.integrationApiKey) return false;
    const bearer = req.headers.authorization?.replace(/^Bearer\s+/i, '');
    const key = bearer || (req.headers['x-api-key'] as string | undefined);
    return !!key && safeEqual(key, cfg.integrationApiKey);
  };

  // ---- Header bảo mật + CSP (iframe chỉ cho trang chat, chỉ từ domain trong allowlist) ----
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const embeddable = req.path === '/chat.html' || req.path === '/chat';
    const ancestors = embeddable ? ["'self'", ...allowed].join(' ') : "'none'";
    res.setHeader('Content-Security-Policy',
      `default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self'; connect-src 'self'; frame-ancestors ${ancestors}`);
    next();
  });

  // ---- CORS + kiểm tra Origin cho /api ----
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    const keyOk = hasApiKey(req);
    if (origin) {
      if (allowed.has(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization, x-api-key, idempotency-key');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      } else if (!keyOk && req.method !== 'OPTIONS') {
        return next(new HttpError(403, 'origin_not_allowed', 'Domain này chưa được phép'));
      }
    }
    if (req.method === 'OPTIONS') return void res.sendStatus(204);
    next();
  });
  app.use('/api', express.json({ limit: '64kb' }));

  app.use('/api', (req, _res, next) => {
    if (req.path === '/health') return next();
    // Giới hạn này để chặn khách; chủ nhà đã đăng nhập và hệ thống có API key thì không bị
    if (adminSession(req) || hasApiKey(req)) return next();
    if (!ipLimiter.take(req.ip ?? 'unknown')) return next(new HttpError(429, 'rate_limited', 'Bạn thao tác quá nhanh, vui lòng thử lại sau ít giây'));
    next();
  });

  const wrap = (fn: (req: Request, res: Response) => unknown | Promise<unknown>) =>
    (req: Request, res: Response, next: NextFunction) => Promise.resolve(fn(req, res)).catch(next);

  // ---- Public ----
  app.get('/api/health', (_req, res) => res.json({ ok: true, mode: cfg.llmMode, llm: describeLlm(cfg), sheets: { enabled: !!ctx.sheets, ok: ctx.sheets ? !ctx.sheets.lastError : null } }));
  app.get('/api/public/config', wrap((_req, res) => res.json({ ...publicConfig(getHomestay(db)), mode: cfg.llmMode })));

  app.post('/api/chat', wrap(async (req, res) => {
    const body = z.object({ conversationId: z.string().max(100).nullish(), message: z.string() }).safeParse(req.body);
    if (!body.success) throw new HttpError(400, 'invalid_body', 'Dữ liệu không hợp lệ');
    res.json(await handleChat(ctx, body.data));
  }));
  app.get('/api/chat/:id', wrap((req, res) => res.json(getHistory(db, String(req.params.id)))));

  app.post('/api/bookings', wrap((req, res) => {
    const key = (req.headers['idempotency-key'] as string | undefined) ?? undefined;
    const { booking, created } = createBooking(ctx, { ...req.body, idempotencyKey: req.body?.idempotencyKey ?? key });
    res.status(created ? 201 : 200).json({ booking: { id: booking.id, status: booking.status }, duplicate: !created });
  }));

  // ---- Admin ----
  app.post('/api/admin/login', wrap((req, res) => {
    if (!cfg.adminPasswordHash) throw new HttpError(503, 'admin_disabled', 'Chưa cấu hình ADMIN_PASSWORD_HASH');
    const ip = req.ip ?? 'unknown';
    if (!loginLimiter.take(ip)) throw new HttpError(429, 'rate_limited', 'Sai quá nhiều lần, thử lại sau 15 phút');
    const pw = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!pw || !verifyPassword(pw, cfg.adminPasswordHash)) throw new HttpError(401, 'bad_credentials', 'Sai mật khẩu');
    loginLimiter.reset(ip);
    const secure = cfg.secureCookies ? '; Secure' : '';
    res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${signSession(sessionSecret)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${secure}`);
    res.json({ ok: true });
  }));
  app.post('/api/admin/logout', (_req, res) => {
    res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
    res.json({ ok: true });
  });

  const sheetStatus = () => ({ enabled: !!ctx.sheets, lastSyncAt: ctx.sheets?.lastSyncAt ?? null, lastError: ctx.sheets?.lastError ?? null });
  const adminSession = (req: Request) => verifySession(sessionSecret, parseCookies(req.headers.cookie)[SESSION_COOKIE]);
  const requireAdmin = (req: Request, _res: Response, next: NextFunction) =>
    adminSession(req) ? next() : next(new HttpError(401, 'unauthorized', 'Cần đăng nhập'));
  // Booking API cũng cho phép API key (hệ thống khác đọc/cập nhật)
  const requireAdminOrKey = (req: Request, _res: Response, next: NextFunction) =>
    adminSession(req) || hasApiKey(req) ? next() : next(new HttpError(401, 'unauthorized', 'Cần đăng nhập hoặc API key'));

  app.get('/api/admin/me', requireAdmin, (_req, res) => res.json({ ok: true, mode: cfg.llmMode, sheets: sheetStatus(), usage: usageToday(db, cfg, clock), integration: { apiKey: !!cfg.integrationApiKey, webhook: !!cfg.webhookUrl, origins: cfg.allowedOrigins, appOrigin: cfg.appOrigin } }));
  app.post('/api/admin/sync', requireAdmin, wrap(async (_req, res) => {
    if (!ctx.sheets) throw new HttpError(409, 'sheets_disabled', 'Chưa cấu hình Google Sheet');
    const r = await ctx.sheets.syncAll();
    res.status(r.ok ? 200 : 502).json({ ...r, ...sheetStatus() });
  }));
  app.get('/api/admin/config', requireAdmin, wrap((_req, res) => res.json(getHomestay(db))));
  app.put('/api/admin/config', requireAdmin, wrap(async (req, res) => {
    const p = HomestaySchema.safeParse(req.body);
    if (!p.success) throw new HttpError(400, 'invalid_config', p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const ids = p.data.rooms.map((r) => r.id);
    if (new Set(ids).size !== ids.length) throw new HttpError(400, 'invalid_config', 'ID phòng bị trùng');
    if (ctx.sheets) {
      try { await ctx.sheets.saveConfig(p.data); }
      catch (e) { throw new HttpError(502, 'sheets_error', 'Không ghi được lên Google Sheet, chưa lưu thay đổi: ' + (e as Error).message); }
    }
    else saveHomestay(db, p.data);
    res.json(p.data);
  }));
  app.get('/api/admin/bookings', requireAdminOrKey, (req, res) => {
    const s = typeof req.query.status === 'string' ? req.query.status : undefined;
    if (s && !['pending', 'contacted', 'closed'].includes(s)) throw new HttpError(400, 'invalid_status', 'Trạng thái không hợp lệ');
    res.json({ bookings: listBookings(db, s) });
  });
  app.patch('/api/admin/bookings/:id', requireAdminOrKey, wrap((req, res) => {
    const st = z.enum(['pending', 'contacted', 'closed']).safeParse(req.body?.status);
    if (!st.success) throw new HttpError(400, 'invalid_status', 'Trạng thái chỉ gồm pending, contacted, closed');
    res.json({ booking: updateBookingStatus(ctx, String(req.params.id), st.data) });
  }));
  app.delete('/api/admin/bookings/:id', requireAdmin, wrap((req, res) => {
    deleteClosedBooking(db, String(req.params.id));
    res.json({ ok: true });
  }));

  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'not_found', 'Không tìm thấy')));

  // ---- Static ----
  app.get('/chat', (_req, res) => res.redirect('/chat.html'));
  app.get('/admin', (_req, res) => res.redirect('/admin.html'));
  const staticOpts = { extensions: ['html'], maxAge: 0 };
  app.use(express.static(PUBLIC_DIR, staticOpts));
  app.use(express.static(PUBLIC_DIR_DEV, staticOpts));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return void res.status(err.status).json({ error: err.code, message: err.message });
    if ((err as any)?.type === 'entity.parse.failed' || (err as any)?.type === 'entity.too.large') {
      return void res.status(400).json({ error: 'invalid_body', message: 'Dữ liệu không hợp lệ' });
    }
    console.error('[error]', (err as Error)?.message);
    res.status(500).json({ error: 'internal', message: 'Lỗi hệ thống' });
  });
  return app;
}
