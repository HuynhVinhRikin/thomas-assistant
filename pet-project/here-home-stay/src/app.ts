import express, { type NextFunction, type Request, type Response } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { RateLimiter, SESSION_COOKIE, parseCookies, safeEqual, signSession, verifyPassword, verifySession } from './auth.js';
import { createBooking, deleteClosedBooking, listBookings, updateBookingStatus } from './bookings.js';
import { customerInfo, customerLine, getHistory, handleChat, usageToday, type ChatCtx } from './chat.js';
import { BusinessSchema, buildSolution, getBusiness, publicLegal, saveBusiness } from './business.js';
import { HomestaySchema, getHomestay, publicConfig, saveHomestay } from './knowledge.js';
import { describeLlm } from './llm.js';
import { HttpError } from './util.js';
import { VERSION } from './version.js';
import { OUTCOME_LABEL, analyzeAll } from './analysis.js';
import { CrmSchema, LimitsSchema, LlmSettingsSchema, PRESETS, getLlmSettings, saveLlmSettings, parseExtraBody, ScriptsSchema, effectiveDailyLimit, getCrm, getLimits, getScripts, saveCrm, saveLimits, saveScripts } from './settings.js';
import { assertSafeCrmUrl, checkAvailability, syncPoliciesFromCrm, syncRoomsFromCrm, testCrm } from './availability.js';
import { loadCrm } from './crm.js';
import { rulesReport, ruleSamples } from './rules.js';
import { gapsReport } from './gaps.js';
import { effectiveReplyModel, thomasInfo } from './thomas.js';
import { dumpKnowledge, homestayDocs, kbChunks, kbQuota, kbStale, kbStatus, platformBase } from './kb.js';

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
    // /chat-admin.html chỉ được nhúng trong chính trang quản trị (/admin.html) cùng domain, không cho domain khác
    const ancestors = embeddable ? ["'self'", ...allowed].join(' ') : req.path === '/chat-admin.html' ? "'self'" : "'none'";
    res.setHeader('Content-Security-Policy',
      `default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self'; connect-src 'self'; frame-ancestors ${ancestors}`);
    next();
  });

  // ---- CORS + kiểm tra Origin cho /api ----
  // ---- CRM Here VT nhúng cùng tiến trình: /crm/api/* cần đăng nhập admin; /img và /mcp/<token> tự kiểm tra bên trong CRM ----
  const crm = loadCrm(cfg);
  ctx.crm = crm;
  if (crm) {
    try { syncRoomsFromCrm(db, crm); } catch (e) { console.warn(`[crm] chưa đồng bộ được phòng: ${(e as Error).message}`); }
    try { syncPoliciesFromCrm(db, crm); } catch (e) { console.warn(`[crm] chưa đồng bộ được chính sách: ${(e as Error).message}`); }
    app.use('/crm', (req, res, next) => {
      if (!adminSession(req)) return next(new HttpError(401, 'unauthorized', 'Cần đăng nhập'));
      // Chủ sửa phòng (giá, sức chứa, tiện nghi) ở CRM thì chat nói theo ngay
      // Chủ sửa chính sách (giờ nhận trả, cọc, trẻ em, thú cưng…) ở CRM thì chat cũng nói theo
      if (req.method === 'POST' && req.path === '/api/admin/settings') res.on('finish', () => { if (res.statusCode < 300) try { syncPoliciesFromCrm(db, crm); } catch (e) { console.warn(`[crm] đồng bộ chính sách lỗi: ${(e as Error).message}`); } });
      if (req.method === 'POST' && /^\/api\/admin\/rooms\//.test(req.path)) res.on('finish', () => { if (res.statusCode < 300) try { syncRoomsFromCrm(db, crm); } catch (e) { console.warn(`[crm] đồng bộ phòng lỗi: ${(e as Error).message}`); } });
      crm.handle(req, res, true);
    });
    app.get('/img/*splat', (req, res) => crm.handle(req, res, false));
    app.all(['/mcp', '/mcp/*splat'], (req, res) => crm.handle(req, res, false));
  }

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
  app.get('/api/health', (_req, res) => res.json({ ok: true, version: VERSION, mode: cfg.llmMode, llm: describeLlm(cfg), sheets: { enabled: !!ctx.sheets, ok: ctx.sheets ? !ctx.sheets.lastError : null } }));
  app.get('/api/public/config', wrap((_req, res) => res.json({ ...publicConfig(getHomestay(db)), mode: cfg.llmMode, legal: publicLegal(getBusiness(db)), privacy: { retentionDays: cfg.retentionDays, aiProvider: cfg.llmMode === 'live' ? cfg.aiUpstream || cfg.llmProvider : null, crossBorder: cfg.llmMode === 'live' && (!!cfg.aiUpstream || !cfg.llmBaseUrl) } })));

  app.post('/api/chat', wrap(async (req, res) => {
    const body = z.object({ conversationId: z.string().max(100).nullish(), message: z.string(), fillerAfterMs: z.number().int().min(0).max(30_000).nullish() }).safeParse(req.body);
    if (!body.success) throw new HttpError(400, 'invalid_body', 'Dữ liệu không hợp lệ');
    // Stream: khách thấy chữ hiện dần. Các tầng code trả một lần; tầng AI phát từng đoạn rồi gửi kết quả cuối (có thể khác nếu bộ lọc chặn)
    if (req.query.stream === '1' || /text\/event-stream/.test(String(req.headers.accept ?? ''))) {
      let started = false;
      const send = (o: unknown) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      const start = () => { if (!started) { started = true; res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' }); res.flushHeaders?.(); } };
      try {
        let over = false;
        const r = await handleChat(ctx, body.data, (d) => { start(); send({ delta: d }); }, (t) => { if (!over) { start(); send({ filler: t }); } }).finally(() => { over = true; });
        start(); send({ done: true, ...r }); res.end();
      } catch (e) {
        if (!started) throw e; // chưa gửi gì: để bộ xử lý lỗi chung trả JSON như cũ
        send({ error: { code: (e as any).code ?? 'internal', message: (e as Error).message } }); res.end();
      }
      return;
    }
    res.json(await handleChat(ctx, body.data));
  }));
  app.get('/api/chat/:id', wrap((req, res) => res.json(getHistory(db, String(req.params.id)))));
  // Khách tự xóa hội thoại của mình (quyền xóa dữ liệu cá nhân). Yêu cầu đặt phòng đã gửi chủ nhà vẫn giữ để chủ nhà xử lý.
  app.delete('/api/chat/:id', wrap((req, res) => {
    const n = Number(db.prepare('DELETE FROM conversations WHERE id = ?').run(String(req.params.id)).changes);
    res.json({ ok: true, deleted: n > 0 });
  }));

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

  app.get('/api/admin/me', requireAdmin, (_req, res) => res.json({ ok: true, mode: cfg.llmMode, sheets: sheetStatus(), usage: { ...usageToday(db, cfg, clock), limit: effectiveDailyLimit(db, cfg.dailyChatLimit), limitDefault: cfg.dailyChatLimit, limitCustom: getLimits(db).dailyChatLimit }, integration: { apiKey: !!cfg.integrationApiKey, webhook: !!cfg.webhookUrl, origins: cfg.allowedOrigins, appOrigin: cfg.appOrigin } }));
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
  app.put('/api/admin/limits', requireAdmin, wrap((req, res) => {
    const p = LimitsSchema.safeParse(req.body);
    if (!p.success) throw new HttpError(400, 'invalid_limits', 'Giới hạn phải là số nguyên từ 1 đến 100000, hoặc để trống để dùng mặc định');
    saveLimits(db, p.data);
    res.json({ limit: effectiveDailyLimit(db, cfg.dailyChatLimit), limitDefault: cfg.dailyChatLimit, limitCustom: p.data.dailyChatLimit });
  }));
  // ---- Chế độ AI: nhanh / cân bằng / suy nghĩ kỹ, đổi model, thử tốc độ ngay trên admin ----
  const llmInfo = () => ({ ...getLlmSettings(db), live: cfg.llmMode === 'live', envModel: cfg.llmModel, provider: cfg.llmProvider, apiKeySet: !!cfg.llmApiKey, presets: PRESETS });
  // Đồng bộ Thomas Platform: model trả lời khách (pipeline) do Platform quản lý; admin thấy model đang chạy, người quản lý, các bước
  const thomasBlock = async (fresh = false) => {
    const t = await thomasInfo(cfg, ctx.fetchImpl ?? fetch, fresh);
    const chosen = getLlmSettings(db).model;
    return { thomas: t, effective: effectiveReplyModel(t, chosen, cfg.llmProvider === 'openai' && cfg.llmBaseUrl ? cfg.thomasModel : cfg.llmModel) };
  };
  app.get('/api/admin/llm', requireAdmin, wrap(async (_req, res) => res.json({ ...llmInfo(), ...(await thomasBlock(true)) })));
  app.put('/api/admin/llm', requireAdmin, wrap(async (req, res) => {
    const p = LlmSettingsSchema.safeParse(req.body);
    if (!p.success) throw new HttpError(400, 'invalid_llm', 'Chế độ AI không hợp lệ');
    for (const [raw, ex] of [[p.data.extraBody, '{"enable_thinking": false}'], [p.data.extraQuery, '{"think": "false"}']])
      if (raw.trim() && !parseExtraBody(raw)) throw new HttpError(400, 'invalid_llm', `Tham số thêm phải là một đối tượng JSON, ví dụ ${ex}`);
    saveLlmSettings(db, p.data);
    res.json({ ...llmInfo(), ...(await thomasBlock()) });
  }));
  app.post('/api/admin/llm/test', requireAdmin, wrap(async (_req, res) => {
    if (!ctx.llm) throw new HttpError(409, 'llm_off', 'Đang ở chế độ DEMO (không có AI thật) nên không thử được');
    const t0 = Date.now();
    try {
      const r = await ctx.llm.generate('Bạn là trợ lý homestay. Trả lời ngắn gọn bằng tiếng Việt.', [{ role: 'user', content: 'Homestay có chỗ đậu xe không và nhận phòng lúc mấy giờ?' }]);
      res.json({ ok: true, ms: Date.now() - t0, reply: r.text, outputTokens: r.outputTokens });
    } catch (e) { res.json({ ok: false, ms: Date.now() - t0, error: (e as Error).message }); }
  }));
  // ---- Knowledge base qua platform: cập nhật = một lần dump (tốn 1 lượt hạn mức năm của API key) ----
  app.get('/api/admin/kb', requireAdmin, wrap(async (_req, res) => {
    const all = homestayDocs(getHomestay(db));
    const docs = all.map((d) => ({ id: d.id, title: d.title, chars: d.text.length, text: d.text }));
    res.json({ ...kbStatus(db), platform: !!(platformBase(cfg) && cfg.llmApiKey), quota: await kbQuota(cfg, ctx.fetchImpl ?? fetch), docs, items: kbChunks(db), stale: kbStale(db, all) });
  }));
  app.post('/api/admin/kb/dump', requireAdmin, wrap(async (_req, res) => {
    res.json(await dumpKnowledge(cfg, db, homestayDocs(getHomestay(db)), ctx.fetchImpl ?? fetch));
  }));
  // ---- Kịch bản trả lời & định tuyến (chủ nhà chỉnh để bớt gọi AI và sửa câu chữ) ----
  app.get('/api/admin/scripts', requireAdmin, wrap((_req, res) => res.json(getScripts(db))));
  app.put('/api/admin/scripts', requireAdmin, wrap((req, res) => {
    const p = ScriptsSchema.safeParse(req.body);
    if (!p.success) throw new HttpError(400, 'invalid_scripts', p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    saveScripts(db, p.data);
    res.json(p.data);
  }));

  // ---- Hồ sơ doanh nghiệp & giải pháp gửi chủ nhà ----
  app.get('/api/admin/business', requireAdmin, wrap((_req, res) => res.json(getBusiness(db))));
  app.put('/api/admin/business', requireAdmin, wrap((req, res) => {
    const p = BusinessSchema.safeParse(req.body);
    if (!p.success) throw new HttpError(400, 'invalid_business', p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    saveBusiness(db, p.data);
    res.json(p.data);
  }));
  app.get('/api/admin/solution', requireAdmin, wrap((_req, res) => res.json(buildSolution(getHomestay(db), getBusiness(db), cfg))));

  // ---- Hội thoại: xem khách hỏi gì, tầng nào trả lời, mất bao lâu ----
  app.get('/api/admin/conversations', requireAdmin, wrap((req, res) => {
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    analyzeAll(db, clock, false); // chỉ làm các cuộc mới / có tin mới (rẻ, không gọi AI)
    const rows = db.prepare(`
      SELECT c.id, c.created_at createdAt, c.updated_at updatedAt, c.state, c.msg_count msgCount, c.outcome, c.outcome_note outcomeNote, c.issues, c.analyzed_at analyzedAt, c.human_requested_at humanRequestedAt,
        (SELECT content FROM messages m WHERE m.conversation_id = c.id AND m.role = 'user' ORDER BY m.id LIMIT 1) firstUser,
        (SELECT content FROM messages m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) lastMsg,
        (SELECT role FROM messages m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) lastRole,
        (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id AND m.source IN ('llm','llm_error','llm_guard')) llmCount, c.draft
      FROM conversations c ORDER BY c.updated_at DESC LIMIT ?`).all(limit) as any[];
    const hs = getHomestay(db);
    const conversations = rows.map(({ draft, ...r }) => ({ ...r, issues: JSON.parse(r.issues || '[]'), info: customerLine(customerInfo(JSON.parse(draft || '{}'), hs), true) }));
    const summary: Record<string, number> = {};
    for (const r of db.prepare('SELECT outcome, COUNT(*) n FROM conversations WHERE outcome IS NOT NULL GROUP BY outcome').all() as any[]) summary[r.outcome] = r.n;
    res.json({ conversations, summary, labels: OUTCOME_LABEL });
  }));
  // Nút "Phân tích lại": đọc lại toàn bộ chat, đánh dấu kết cục và lỗi
  app.post('/api/admin/conversations/analyze', requireAdmin, wrap((_req, res) => res.json(analyzeAll(db, clock, true))));
  app.get('/api/admin/conversations/:id', requireAdmin, wrap((req, res) => {
    const id = String(req.params.id);
    const c = db.prepare('SELECT id, created_at createdAt, state, outcome, outcome_note outcomeNote, issues, draft FROM conversations WHERE id = ?').get(id) as any;
    if (!c) throw new HttpError(404, 'conversation_not_found', 'Không có cuộc trò chuyện này');
    const messages = db.prepare('SELECT role, content, created_at createdAt, source, ms, timings, intent FROM messages WHERE conversation_id = ? ORDER BY id').all(id).map((m: any) => ({ ...m, timings: m.timings ? JSON.parse(m.timings) : null, intent: m.intent ? JSON.parse(m.intent) : null }));
    c.issues = JSON.parse(c.issues || '[]');
    c.customer = customerInfo(JSON.parse(c.draft || '{}'), getHomestay(db)); delete c.draft; // thông tin khách bot đang nhớ
    res.json({ conversation: c, messages, labels: OUTCOME_LABEL });
  }));
  app.get('/api/admin/chat-stats', requireAdmin, wrap((req, res) => {
    const days = Math.min(Math.max(Number(req.query.days) || 7, 1), 90);
    const since = new Date(clock.now().getTime() - days * 86_400_000).toISOString();
    const bySource = db.prepare(`SELECT COALESCE(source, 'cũ') source, COUNT(*) n, CAST(AVG(ms) AS INTEGER) avgMs, MAX(ms) maxMs FROM messages WHERE role = 'assistant' AND created_at >= ? GROUP BY 1 ORDER BY n DESC`).all(since) as any[];
    const total = bySource.reduce((a, r) => a + r.n, 0);
    const llm = bySource.filter((r) => ['llm', 'llm_error', 'llm_guard'].includes(r.source)).reduce((a, r) => a + r.n, 0);
    // câu hỏi hay phải qua AI nhất: gợi ý nên thêm vào FAQ/kịch bản
    const topLlm = db.prepare(`
      SELECT u.content question, COUNT(*) n FROM messages a
      JOIN messages u ON u.conversation_id = a.conversation_id AND u.id = (SELECT MAX(id) FROM messages WHERE conversation_id = a.conversation_id AND role = 'user' AND id < a.id)
      WHERE a.role = 'assistant' AND a.source IN ('llm','llm_error','llm_guard') AND a.created_at >= ? GROUP BY lower(u.content) ORDER BY n DESC LIMIT 15`).all(since);
    // Thời gian trung bình mỗi chặng: toàn bộ câu trả lời, và riêng các câu phải gọi AI
    const stageAvg = (rows: { timings: string; ms: number }[]) => {
      const sum: Record<string, number> = {}; let ms = 0;
      for (const r of rows) { ms += r.ms ?? 0; for (const [k, v] of Object.entries(JSON.parse(r.timings) as Record<string, number>)) sum[k] = (sum[k] ?? 0) + v; }
      const n = rows.length;
      return { n, avgMs: n ? Math.round(ms / n) : null, stages: Object.fromEntries(Object.entries(sum).map(([k, v]) => [k, Math.round(v / n)])) };
    };
    const tRows = db.prepare(`SELECT timings, ms, source FROM messages WHERE role = 'assistant' AND timings IS NOT NULL AND created_at >= ? ORDER BY id DESC LIMIT 3000`).all(since) as any[];
    const stages = { all: stageAvg(tRows), llm: stageAvg(tRows.filter((r) => ['llm', 'llm_error', 'llm_guard'].includes(r.source))), code: stageAvg(tRows.filter((r) => !['llm', 'llm_error', 'llm_guard'].includes(r.source))) };
    // Ý định từ Platform (chạy song song) so với tầng đã trả lời thật: xem router và ý định khớp nhau tới đâu
    const iRows = db.prepare(`SELECT intent, source FROM messages WHERE role = 'assistant' AND intent IS NOT NULL AND created_at >= ? ORDER BY id DESC LIMIT 3000`).all(since) as { intent: string; source: string | null }[];
    const ig = new Map<string, { intent: string | null; level: string; source: string; n: number }>();
    for (const r of iRows) { const it = JSON.parse(r.intent); const k = `${it.intent}|${it.level}|${r.source}`; const g = ig.get(k) ?? { intent: it.intent, level: it.level, source: r.source ?? 'cũ', n: 0 }; g.n++; ig.set(k, g); }
    const intents = { n: iRows.length, groups: [...ig.values()].sort((a, b) => b.n - a.n).slice(0, 30) };
    res.json({ days, total, llm, stages, intents, savedPercent: total ? Math.round(((total - llm) / total) * 100) : null, bySource, topLlm });
  }));

  // ---- Luồng xử lý: các luật trả lời theo thứ tự, số liệu thật, thử một câu ----
  const sinceDays = (q: unknown) => new Date(clock.now().getTime() - Math.min(Math.max(Number(q) || 7, 1), 90) * 86_400_000).toISOString();
  // Câu khách hỏi mà trợ lý chưa có dữ liệu: gom theo chủ đề, chỉ chỗ điền để chủ bổ sung kbase dần
  app.get('/api/admin/gaps', requireAdmin, wrap((req, res) => res.json({ ...gapsReport(db, getHomestay(db), sinceDays(req.query.days ?? 30)), crm: !!ctx.crm })));
  app.get('/api/admin/rules', requireAdmin, wrap(async (req, res) => res.json({ ...rulesReport(db, sinceDays(req.query.days)), routing: getScripts(db).routing, ...(await thomasBlock()) })));
  app.get('/api/admin/rules/:id/samples', requireAdmin, wrap((req, res) => res.json({ samples: ruleSamples(db, String(req.params.id).slice(0, 40), sinceDays(req.query.days)) })));
  app.post('/api/admin/rules/test', requireAdmin, wrap(async (req, res) => {
    const b = z.object({ message: z.string().min(1).max(cfg.maxMessageChars) }).safeParse(req.body);
    if (!b.success) throw new HttpError(400, 'invalid_body', 'Nhập một câu để thử');
    // Chạy đúng luồng thật trên một cuộc chat tạm (không tính lượt dùng, không báo Platform, không tạo đơn), đọc kết quả rồi xóa cuộc chat đó
    const r = await handleChat(ctx, { message: b.data.message, dryRun: true });
    const m = db.prepare("SELECT source, ms, timings FROM messages WHERE conversation_id = ? AND role = 'assistant' ORDER BY id DESC LIMIT 1").get(r.conversationId) as { source: string; ms: number; timings: string | null } | undefined;
    db.prepare('DELETE FROM messages WHERE conversation_id = ?').run(r.conversationId);
    db.prepare('DELETE FROM conversations WHERE id = ?').run(r.conversationId);
    res.json({ reply: r.reply, source: m?.source ?? r.source, ms: m?.ms ?? null, timings: m?.timings ? JSON.parse(m.timings) : null, handoff: !!r.handoff, cards: r.cards?.items.length ?? 0 });
  }));

  // ---- Kết nối CRM + kiểm tra phòng trống ----
  app.get('/api/admin/crm', requireAdmin, wrap((_req, res) => { const c = getCrm(db); res.json({ url: c.url, apiKeySet: !!c.apiKey }); }));
  app.put('/api/admin/crm', requireAdmin, wrap((req, res) => {
    const b = z.object({ url: z.string().trim().max(300), apiKey: z.string().max(200).optional(), clearApiKey: z.boolean().optional() }).safeParse(req.body);
    if (!b.success) throw new HttpError(400, 'invalid_crm', 'Dữ liệu CRM không hợp lệ');
    const url = b.data.url.replace(/\/+$/, '');
    if (url) assertSafeCrmUrl(url);
    const old = getCrm(db);
    saveCrm(db, CrmSchema.parse({ url, apiKey: b.data.clearApiKey ? '' : b.data.apiKey ? b.data.apiKey.trim() : old.apiKey }));
    res.json({ url, apiKeySet: !!getCrm(db).apiKey });
  }));
  app.post('/api/admin/crm/test', requireAdmin, wrap(async (_req, res) => res.json(await testCrm(db, ctx.fetchImpl ?? fetch, ctx.crm))));
  app.get('/api/admin/availability', requireAdmin, wrap(async (req, res) => {
    const g = req.query.guests ? Number(req.query.guests) : null;
    res.json(await checkAvailability(db, String(req.query.checkIn ?? ''), String(req.query.checkOut ?? ''), g, ctx.fetchImpl ?? fetch, ctx.crm));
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
  // Cloudflare giữ .js/.css ở trình duyệt khách tới 4 giờ dù origin trả maxAge 0, nên sau deploy khách vẫn chạy mã cũ.
  // Trang HTML luôn mới (no-cache) và gắn ?v=<băm nội dung> vào mọi .js/.css nội bộ: mã đổi thì địa chỉ đổi, không phải chờ hết hạn cache.
  const fileOf = (name: string) => [PUBLIC_DIR, PUBLIC_DIR_DEV].map((d) => join(d, name)).find((f) => existsSync(f));
  const hashes = new Map<string, string>();
  const vOf = (asset: string) => { const f = fileOf(asset); if (!f) return null; const h = createHash('sha1').update(readFileSync(f)).digest('hex').slice(0, 10); hashes.set(asset, h); return h; };
  app.get(['/chat.html', '/admin.html', '/chat-admin.html', '/privacy.html'], (req, res, next) => {
    const f = fileOf(req.path.slice(1)); if (!f) return next();
    const html = readFileSync(f, 'utf8').replace(/((?:src|href)=")(\/[\w.\-]+\.(?:js|css))(")/g, (m, a1, path, a3) => { const v = vOf(path.slice(1)); return v ? `${a1}${path}?v=${v}${a3}` : m; });
    res.setHeader('Cache-Control', 'no-cache'); res.type('html').send(html);
  });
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
