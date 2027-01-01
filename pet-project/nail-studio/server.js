import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createStore } from './lib/store.js';
import { createChat } from './lib/chat.js';
import { createLlm } from './lib/llm.js';
import { createSheet, serviceEmail } from './lib/sheet.js';
import { createTurnReporter } from './lib/turns.js';
import { createSettings } from './lib/settings.js';

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const TYPES = { '/': ['index.html', 'text/html'], '/admin': ['admin.html', 'text/html'], '/widget.js': ['widget.js', 'text/javascript'] };

export function createApp({ env = process.env, shop = JSON.parse(readFileSync(at('data/shop.json'), 'utf8')), store, llm, settings, fetchImpl = fetch } = {}) {
  settings ??= createSettings({ file: env.SETTINGS_FILE || at('data/settings.json'), env });
  const sheetConf = () => ({ url: settings.get('SHEET_URL'), secret: settings.get('SHEET_SECRET') });
  const llmConf = () => ({ baseUrl: settings.get('LLM_BASE_URL'), apiKey: settings.get('LLM_API_KEY'), model: settings.get('LLM_MODEL') || 'qwen3:0.6b', fetchImpl });
  const keyFile = env.GOOGLE_KEY_FILE || at('data/google-key.json');
  const sheetCall = createSheet({ keyFile, fetchImpl });
  store ??= createStore({ file: env.BOOKINGS_FILE || at('data/bookings.json'), sheet: sheetConf, sheetCall });
  llm ??= async (...args) => createLlm(llmConf())?.(...args) ?? null;
  const chat = createChat({ shop, store, llm, report: createTurnReporter(llmConf, fetchImpl) });
  const hits = new Map();
  const limited = (ip) => {
    const now = Date.now();
    if (hits.size > 5000) hits.clear();
    const a = (hits.get(ip) || []).filter((t) => now - t < 60_000);
    a.push(now); hits.set(ip, a);
    return a.length > 30;
  };
  const fails = [];

  async function readJson(req, max) {
    let raw = '';
    for await (const c of req) { raw += c; if (raw.length > max) return null; }
    try { return JSON.parse(raw) ?? null; } catch { return null; }
  }

  async function admin(req, path, send) {
    const now = Date.now();
    while (fails.length && now - fails[0] > 60_000) fails.shift();
    if (fails.length >= 10) return send(429, { error: 'Sai mật khẩu nhiều lần, đợi một phút nha.' });
    if (!settings.check(req.headers['x-admin-password'] || '')) { fails.push(now); return send(401, { error: 'Sai mật khẩu.' }); }
    if (req.method === 'GET' && path === '/api/admin/settings') return send(200, { ...settings.view(), serviceEmail: serviceEmail(keyFile), script: readFileSync(at('sheet/Code.gs'), 'utf8') });
    if (req.method !== 'POST') return send(404, { error: 'Không tìm thấy' });
    const body = await readJson(req, 5000);
    if (!body) return send(400, { error: 'Dữ liệu không hợp lệ.' });
    if (path === '/api/admin/settings') { const error = settings.save(body); if (error) return send(400, { error }); await store.refresh(); return send(200, settings.view()); }
    try {
      if (path === '/api/admin/test-sheet') {
        if (!sheetConf().url) return send(200, { ok: false, message: 'Chưa có link Google Sheet.' });
        try { const { rows } = await sheetCall(sheetConf(), 'list'); await store.refresh(); return send(200, { ok: true, message: `Đã nối Sheet, đang có ${rows.length} lịch.` }); }
        catch (e) { return send(200, { ok: false, message: e.message }); }
      }
      if (path === '/api/admin/test-ai') {
        const c = llmConf();
        if (!c.baseUrl || !c.apiKey) return send(200, { ok: false, message: 'Chưa đủ địa chỉ API và API key.' });
        const r = await fetchImpl(`${c.baseUrl.replace(/\/$/, '')}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${c.apiKey}`, 'x-thomas-purpose': 'test' }, body: JSON.stringify({ model: c.model, max_tokens: 20, think: false, messages: [{ role: 'user', content: 'Chào em' }] }), signal: AbortSignal.timeout(30000) });
        return send(200, r.ok ? { ok: true, message: 'Model trả lời được.' } : { ok: false, message: r.status === 401 ? 'API key không đúng.' : `Máy chủ AI báo lỗi ${r.status}.` });
      }
    } catch { return send(200, { ok: false, message: 'Không gọi được. Kiểm tra lại địa chỉ.' }); }
    return send(404, { error: 'Không tìm thấy' });
  }

  return createServer(async (req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    const origin = req.headers.origin;
    if (origin && settings.origins().includes(origin)) { res.setHeader('access-control-allow-origin', origin); res.setHeader('vary', 'origin'); res.setHeader('access-control-allow-headers', 'content-type'); }
    const send = (status, body, type = 'application/json') => { res.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'x-content-type-options': 'nosniff' }); res.end(type === 'application/json' ? JSON.stringify(body) : body); };
    try {
      if (req.method === 'OPTIONS') return send(204, null);
      if (req.method === 'GET' && TYPES[path]) { const [f, type] = TYPES[path]; return send(200, readFileSync(at('public/' + f)), type); }
      if (req.method === 'GET' && path === '/api/public/config') { return send(200, { ...shop, menu: shop.menu.map(({ keywords, ...m }) => m) }); }
      if (req.method === 'GET' && path === '/api/health') return send(200, { ok: true, sheet: Boolean(sheetConf().url), ai: Boolean(llmConf().baseUrl && llmConf().apiKey) });
      if (path.startsWith('/api/admin/')) return await admin(req, path, send);
      if (req.method === 'POST' && path === '/api/chat') {
        // sau Cloudflare/Nginx trên cùng máy thì lấy IP thật từ header
        const local = /127\.0\.0\.1|::1$/.test(req.socket.remoteAddress || '');
        if (limited((local && (req.headers['cf-connecting-ip'] || req.headers['x-real-ip'])) || req.socket.remoteAddress)) return send(429, { error: 'Chị/anh nhắn chậm lại một chút nha.' });
        let raw = '';
        for await (const c of req) { raw += c; if (raw.length > 5000) return send(413, { error: 'Tin nhắn quá dài.' }); }
        let body; try { body = JSON.parse(raw); } catch { return send(400, { error: 'Dữ liệu không hợp lệ.' }); }
        const message = String(body?.message ?? '').trim().slice(0, 600);
        if (!message) return send(400, { error: 'Thiếu nội dung.' });
        // chỉ nhận mã do server cấp (UUID), không cho giả mã kênh khác
        const conversationId = /^[0-9a-f-]{36}$/.test(body.conversationId) ? body.conversationId : randomUUID();
        return send(200, { conversationId, ...(await chat.reply(conversationId, message)) });
      }
      return send(404, { error: 'Không tìm thấy' });
    } catch (e) {
      console.error(e);
      return send(500, { error: 'Có lỗi, chị/anh thử lại giúp em.' });
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 3320;
  createApp().listen(port, process.env.HOST || undefined, () => console.log(`Tiệm Móng Mây: http://localhost:${port}  · Cấu hình: /admin (mật khẩu ở data/settings.json hoặc ADMIN_PASSWORD)`));
}
