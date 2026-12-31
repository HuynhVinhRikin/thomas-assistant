import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Config } from './config.js';
import { rowToBooking, sendWebhook, type Booking, type BookingCtx, type BookingStatus } from './bookings.js';
import { HomestaySchema, getHomestay, saveHomestay, type Homestay } from './knowledge.js';
import { nowISO } from './util.js';

export interface ServiceAccount { client_email: string; private_key: string; token_uri?: string }

export function loadServiceAccount(cfg: Config): ServiceAccount {
  const raw = cfg.googleServiceAccountJson || readFileSync(cfg.googleServiceAccountFile, 'utf8');
  const j = JSON.parse(raw);
  if (!j.client_email || !j.private_key) throw new Error('File key Google không hợp lệ (thiếu client_email/private_key)');
  return j;
}

/** Client Google Sheets REST tối giản, xác thực bằng service account (JWT RS256), không cần thư viện ngoài. */
export class SheetsClient {
  private token: { value: string; exp: number } | null = null;
  constructor(private sheetId: string, private sa: ServiceAccount, private fetchImpl: typeof fetch = fetch, private apiBase = 'https://sheets.googleapis.com') {}

  private async accessToken(): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    if (this.token && this.token.exp - 60 > now) return this.token.value;
    const aud = this.sa.token_uri || 'https://oauth2.googleapis.com/token';
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: this.sa.client_email, scope: 'https://www.googleapis.com/auth/spreadsheets', aud, iat: now, exp: now + 3600 })}`;
    const sig = createSign('RSA-SHA256').update(unsigned).sign(this.sa.private_key, 'base64url');
    const res = await this.fetchImpl(aud, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${sig}` }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Google token HTTP ${res.status}`);
    const j: any = await res.json();
    this.token = { value: j.access_token, exp: now + (j.expires_in ?? 3600) };
    return this.token.value;
  }

  private async req(method: string, path: string, body?: unknown): Promise<any> {
    const res = await this.fetchImpl(`${this.apiBase}/v4/spreadsheets/${this.sheetId}${path}`, {
      method,
      headers: { authorization: `Bearer ${await this.accessToken()}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Google Sheets HTTP ${res.status} (${method} ${path.split('?')[0].slice(0, 40)})`);
    return res.json();
  }

  async getValues(range: string): Promise<string[][]> {
    const j = await this.req('GET', `/values/${encodeURIComponent(range)}`);
    return (j.values ?? []).map((r: unknown[]) => r.map((c) => String(c ?? '')));
  }
  // RAW: giữ nguyên chuỗi (vd SĐT 0912... không bị đổi thành số mất số 0)
  updateValues(range: string, values: (string | number)[][]) {
    return this.req('PUT', `/values/${encodeURIComponent(range)}?valueInputOption=RAW`, { values });
  }
  appendValues(range: string, values: (string | number)[][]) {
    return this.req('POST', `/values/${encodeURIComponent(range)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { values });
  }
  clear(range: string) { return this.req('POST', `/values/${encodeURIComponent(range)}:clear`, {}); }
}

// ---------- chuyển đổi giữa các tab và Homestay ----------
const NOTES: Record<string, string> = {
  name: 'Tên homestay', address: 'Địa chỉ', description: 'Giới thiệu ngắn', greeting: 'Lời chào đầu chat', brandColor: 'Màu chủ đạo, dạng #RRGGBB',
  phone: 'Hotline', zaloUrl: 'Link Zalo (https://zalo.me/...)', checkInTime: 'Giờ nhận phòng, vd 14:00', checkOutTime: 'Giờ trả phòng, vd 12:00',
  'widget.position': 'Vị trí nút chat: right hoặc left', 'widget.buttonLabel': 'Chữ trên nút chat (để trống = nút tròn)', 'widget.agentName': 'Tên hiển thị của trợ lý (để trống = tên homestay)',
  'widget.agentRole': 'Dòng mô tả dưới tên trợ lý', 'widget.placeholder': 'Chữ gợi ý trong ô nhập', 'widget.quickReplies': 'Các nút gợi ý, cách nhau dấu phẩy (tối đa 6)', 'widget.teaser': 'Bong bóng chào cạnh nút chat: TRUE hoặc FALSE',
  'policy.cancellation': 'Chính sách hủy/đổi', 'policy.extraGuests': 'Phụ thu thêm người', 'policy.children': 'Trẻ em', 'policy.pets': 'Thú cưng', 'policy.deposit': 'Đặt cọc',
};
const toInt = (v: string | undefined) => { const d = (v ?? '').replace(/[^\d]/g, ''); return d ? Number(d) : null; };
const list = (v: string | undefined) => (v ?? '').split(',').map((x) => x.trim()).filter(Boolean);
/** Google hay biến "0326088399" thành số 326088399: khôi phục số 0 đầu. */
const fixPhone = (v: string) => (/^[1-9]\d{8}$/.test(v) ? '0' + v : v);

export function homestayFromRows(home: string[][], rooms: string[][], faq: string[][]): Homestay {
  const kv: Record<string, string> = {};
  for (const r of home.slice(1)) if (r[0]?.trim()) kv[r[0].trim()] = (r[1] ?? '').trim();
  const v = (k: string) => kv[k] ?? '';
  const phone = fixPhone(v('phone'));
  const has = (k: string) => Object.prototype.hasOwnProperty.call(kv, k);
  const opt = (k: string) => (has(k) ? v(k) : undefined); // thiếu dòng = dùng mặc định, dòng để trống = cố ý trống
  const qr = list(v('widget.quickReplies'));
  const data = {
    name: v('name'),
    address: v('address') || null,
    description: v('description'),
    greeting: v('greeting') || undefined,
    brandColor: v('brandColor') || undefined,
    contact: { phone: phone || null, zaloUrl: v('zaloUrl') || null },
    checkInTime: v('checkInTime') || null,
    checkOutTime: v('checkOutTime') || null,
    widget: {
      position: v('widget.position') || undefined,
      buttonLabel: opt('widget.buttonLabel'),
      agentName: opt('widget.agentName'),
      agentRole: v('widget.agentRole') || undefined,
      placeholder: v('widget.placeholder') || undefined,
      quickReplies: qr.length ? qr : undefined,
      teaser: has('widget.teaser') ? !/^(false|0|no|off|không|khong|tắt|tat)$/i.test(v('widget.teaser')) : undefined,
    },
    rooms: rooms.slice(1).filter((r) => r[0]?.trim() && r[1]?.trim()).map((r) => ({
      id: r[0].trim(), name: r[1].trim(), maxGuests: toInt(r[2]), priceFromVnd: toInt(r[3]),
      amenities: list(r[4]), description: (r[5] ?? '').trim(), photos: list(r[6]),
    })),
    policies: { cancellation: v('policy.cancellation'), extraGuests: v('policy.extraGuests'), children: v('policy.children'), pets: v('policy.pets'), deposit: v('policy.deposit') },
    faq: faq.slice(1).filter((r) => r[0]?.trim() && r[1]?.trim()).map((r) => ({ question: r[0].trim(), answer: r[1].trim() })),
  };
  const p = HomestaySchema.safeParse(data);
  if (!p.success) throw new Error('Dữ liệu trong Google Sheet chưa hợp lệ: ' + p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  return p.data;
}

export function homestayToRows(h: Homestay) {
  const kv: [string, string][] = [
    ['name', h.name], ['address', h.address ?? ''], ['description', h.description], ['greeting', h.greeting], ['brandColor', h.brandColor],
    ['phone', h.contact.phone ?? ''], ['zaloUrl', h.contact.zaloUrl ?? ''], ['checkInTime', h.checkInTime ?? ''], ['checkOutTime', h.checkOutTime ?? ''],
    ['widget.position', h.widget.position], ['widget.buttonLabel', h.widget.buttonLabel], ['widget.agentName', h.widget.agentName], ['widget.agentRole', h.widget.agentRole],
    ['widget.placeholder', h.widget.placeholder], ['widget.quickReplies', h.widget.quickReplies.join(', ')], ['widget.teaser', h.widget.teaser ? 'TRUE' : 'FALSE'],
    ['policy.cancellation', h.policies.cancellation], ['policy.extraGuests', h.policies.extraGuests], ['policy.children', h.policies.children],
    ['policy.pets', h.policies.pets], ['policy.deposit', h.policies.deposit],
  ];
  return {
    home: kv.map(([k, val]) => [k, val, NOTES[k] ?? '']),
    rooms: h.rooms.map((r) => [r.id, r.name, r.maxGuests ?? '', r.priceFromVnd ?? '', r.amenities.join(', '), r.description, r.photos.join(', ')]),
    faq: h.faq.map((f) => [f.question, f.answer]),
  };
}

export const BOOKING_COLS = ['id', 'createdAt', 'status', 'checkIn', 'checkOut', 'guestCount', 'roomId', 'customerName', 'contact', 'contactConsentAt', 'conversationId'];
const bookingToRow = (b: Booking) => [b.id, b.createdAt, b.status, b.checkIn, b.checkOut, b.guestCount, b.roomId ?? '', b.customerName, b.contact, b.contactConsentAt, b.conversationId ?? ''];
const STATUSES = ['pending', 'contacted', 'closed'];

/**
 * Google Sheet là nơi chủ nhà xem và sửa dữ liệu; SQLite giữ bản sao để chat luôn nhanh và còn chạy khi Google chậm.
 * - Cấu hình (tab Homestay/Rooms/FAQ): sheet là gốc, kéo về mỗi N giây; sửa ở trang admin thì ghi lên sheet trước.
 * - Booking (tab Bookings): app ghi dòng mới và trạng thái lên sheet; chủ đổi cột status trên sheet thì app nhận lại.
 */
export class SheetSync {
  lastError: string | null = null;
  lastSyncAt: string | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private timer: NodeJS.Timeout | null = null;
  private kickTimer: NodeJS.Timeout | null = null;

  constructor(private ctx: BookingCtx, private client: SheetsClient) {}

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  async pullConfig(): Promise<void> {
    const [home, rooms, faq] = await Promise.all([this.client.getValues('Homestay!A1:C80'), this.client.getValues('Rooms!A1:G20'), this.client.getValues('FAQ!A1:B100')]);
    const h = homestayFromRows(home, rooms, faq);
    saveHomestay(this.ctx.db, h);
  }

  /** Admin sửa: ghi lên sheet trước, thành công mới lưu bản local (không để hai nơi lệch nhau). */
  saveConfig(h: Homestay): Promise<void> {
    return this.serial(async () => {
      const rows = homestayToRows(h);
      await this.client.updateValues(`Homestay!A2:C${rows.home.length + 1}`, rows.home);
      await this.client.clear('Rooms!A2:G20');
      if (rows.rooms.length) await this.client.updateValues(`Rooms!A2:G${rows.rooms.length + 1}`, rows.rooms);
      await this.client.clear('FAQ!A2:B100');
      if (rows.faq.length) await this.client.updateValues(`FAQ!A2:B${rows.faq.length + 1}`, rows.faq);
      saveHomestay(this.ctx.db, h);
    });
  }

  async syncBookings(): Promise<void> {
    const sheetRows = await this.client.getValues('Bookings!A2:K');
    const rowOf = new Map<string, number>();
    sheetRows.forEach((r, i) => { if (r[0]) rowOf.set(r[0], i + 2); });
    const db = this.ctx.db;

    // 1) đẩy booking mới/đã đổi lên sheet
    const dirty = db.prepare('SELECT * FROM bookings WHERE sheet_synced = 0 ORDER BY created_at').all();
    for (const raw of dirty) {
      const b = rowToBooking(raw);
      const row = rowOf.get(b.id);
      if (row) await this.client.updateValues(`Bookings!A${row}:K${row}`, [bookingToRow(b)]);
      else { await this.client.appendValues('Bookings!A:K', [bookingToRow(b)]); }
      db.prepare('UPDATE bookings SET sheet_synced = 1 WHERE id = ? AND updated_at = ?').run(b.id, b.updatedAt);
    }

    // 2) nhận lại trạng thái chủ đổi trên sheet (chỉ với booking đã đồng bộ)
    const dirtyIds = new Set(dirty.map((d: any) => d.id));
    for (const r of sheetRows) {
      const [id, , status] = r;
      if (!id || dirtyIds.has(id) || !STATUSES.includes(status)) continue;
      const cur = db.prepare('SELECT * FROM bookings WHERE id = ? AND sheet_synced = 1').get(id) as any;
      if (cur && cur.status !== status) {
        db.prepare('UPDATE bookings SET status = ?, updated_at = ? WHERE id = ?').run(status, nowISO(this.ctx.clock), id);
        void sendWebhook(this.ctx, 'booking.updated', rowToBooking(db.prepare('SELECT * FROM bookings WHERE id = ?').get(id)));
      }
    }
  }

  /** Đồng bộ đầy đủ. Lỗi được ghi lại (lastError) chứ không làm sập server. */
  syncAll(): Promise<{ ok: boolean; error: string | null }> {
    return this.serial(async () => {
      const errors: string[] = [];
      try { await this.pullConfig(); } catch (e) { errors.push((e as Error).message); }
      try { await this.syncBookings(); } catch (e) { errors.push((e as Error).message); }
      this.lastError = errors.length ? errors.join(' | ') : null;
      if (!errors.length) this.lastSyncAt = nowISO(this.ctx.clock);
      if (errors.length) console.warn('[sheets]', this.lastError);
      return { ok: !errors.length, error: this.lastError };
    });
  }

  /** Gọi sau khi có booking mới/đổi trạng thái: đẩy lên sheet sau ~1,5 giây (gộp nhiều thay đổi). */
  kick(): void {
    if (this.kickTimer) return;
    this.kickTimer = setTimeout(() => {
      this.kickTimer = null;
      void this.serial(() => this.syncBookings()).then(() => { this.lastError = null; }).catch((e) => { this.lastError = (e as Error).message; console.warn('[sheets]', this.lastError); });
    }, 1500);
    this.kickTimer.unref();
  }

  start(seconds: number): void {
    this.timer = setInterval(() => void this.syncAll(), seconds * 1000);
    this.timer.unref();
  }
  stop(): void { if (this.timer) clearInterval(this.timer); if (this.kickTimer) clearTimeout(this.kickTimer); }
}
