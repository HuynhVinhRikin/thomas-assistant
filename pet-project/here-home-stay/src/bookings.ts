import { createHash, createHmac, randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { Config } from './config.js';
import type { Db } from './db.js';
import type { CrmEmbed } from './crm.js';
import { getHomestay } from './knowledge.js';
import { HttpError, nowISO, todayISO, type Clock } from './util.js';

export type BookingStatus = 'pending' | 'contacted' | 'closed';

export interface Booking {
  id: string;
  conversationId: string | null;
  checkIn: string;
  checkOut: string;
  guestCount: number;
  roomId: string | null;
  customerName: string;
  contact: string;
  contactConsentAt: string;
  status: BookingStatus;
  createdAt: string;
  updatedAt: string;
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => {
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}, 'Ngày không hợp lệ');

const PHONE_RE = /^(?:\+?84|0)\d{9,10}$/;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

/** Trả về liên hệ đã chuẩn hóa hoặc null nếu không hợp lệ */
/** Loại số rõ ràng là giả: 0000000000, 0123456789, toàn một chữ số, đầu số không có ở VN (sau số 0 phải là 2,3,5,7,8,9). */
export function plausiblePhone(d: string): boolean {
  const local = d.replace(/^\+?84/, '0');
  if (!/^0[235789]/.test(local)) return false;
  const body = local.slice(1);
  if (/^(\d)\1+$/.test(body)) return false;
  return true;
}

export function normalizeContact(raw: string): string | null {
  const s = raw.trim();
  const digits = s.replace(/[\s.\-()]/g, '');
  if (PHONE_RE.test(digits) && plausiblePhone(digits)) return digits;
  if (EMAIL_RE.test(s)) return s.toLowerCase();
  return null;
}

export const BookingInput = z.object({
  conversationId: z.string().max(100).nullish(),
  checkIn: isoDate,
  checkOut: isoDate,
  guestCount: z.number().int().min(1).max(20),
  roomId: z.string().max(40).nullish(),
  customerName: z.string().trim().min(1).max(80),
  contact: z.string().trim().min(1).max(200),
  consent: z.literal(true, { message: 'Cần sự đồng ý của khách để lưu thông tin liên hệ' }),
  idempotencyKey: z.string().min(8).max(120).nullish(),
  note: z.string().max(200).nullish(), // vd "Thuê nguyên căn": chuyển cho chủ nhà cùng yêu cầu
});
export type BookingInputT = z.infer<typeof BookingInput>;

export const rowToBooking = (r: any): Booking => ({
  id: r.id,
  conversationId: r.conversation_id,
  checkIn: r.check_in,
  checkOut: r.check_out,
  guestCount: r.guest_count,
  roomId: r.room_id,
  customerName: r.customer_name,
  contact: r.contact,
  contactConsentAt: r.contact_consent_at,
  status: r.status,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export interface BookingCtx { cfg: Config; db: Db; clock: Clock; fetchImpl?: typeof fetch; sheets?: { kick(): void } | null; crm?: CrmEmbed | null }

/** Kiểm tra nghiệp vụ dùng chung cho chat và API. Ném HttpError 400 nếu sai. */
export function validateBookingFields(ctx: BookingCtx, v: { checkIn: string; checkOut: string; guestCount: number; roomId?: string | null }): void {
  const today = todayISO(ctx.cfg, ctx.clock);
  if (v.checkIn < today) throw new HttpError(400, 'invalid_dates', 'Ngày nhận phòng đã qua');
  if (v.checkOut <= v.checkIn) throw new HttpError(400, 'invalid_dates', 'Ngày trả phòng phải sau ngày nhận phòng');
  const nights = (Date.parse(v.checkOut) - Date.parse(v.checkIn)) / 86_400_000;
  if (nights > 30) throw new HttpError(400, 'invalid_dates', 'Thời gian lưu trú tối đa 30 đêm cho mỗi yêu cầu');
  const room = v.roomId ? getHomestay(ctx.db).rooms.find((r) => r.id === v.roomId) : null;
  if (v.roomId && !room) throw new HttpError(400, 'invalid_room', 'Phòng không tồn tại');
  if (room?.maxGuests != null && v.guestCount > room.maxGuests) {
    throw new HttpError(400, 'over_capacity', `${room.name} nhận tối đa ${room.maxGuests} khách`);
  }
}

/** Đơn đã nằm trên lịch CRM và được xác nhận ngay. */
export interface CrmBooking { roomName: string; total: number; priceConfirmed: boolean; reminder?: string; parkingNote?: string }

export function createBooking(ctx: BookingCtx, raw: unknown): { booking: Booking; created: boolean; confirmed?: CrmBooking } {
  const parsed = BookingInput.safeParse(raw);
  if (!parsed.success) {
    throw new HttpError(400, 'invalid_booking', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
  }
  const input = parsed.data;
  const contact = normalizeContact(input.contact);
  if (!contact) throw new HttpError(400, 'invalid_contact', 'Số điện thoại hoặc email không hợp lệ');
  validateBookingFields(ctx, input);
  if (input.conversationId) {
    const c = ctx.db.prepare('SELECT 1 FROM conversations WHERE id = ?').get(input.conversationId);
    if (!c) throw new HttpError(404, 'conversation_not_found', 'Phiên chat không tồn tại');
  }

  const key = input.idempotencyKey ||
    createHash('sha256')
      .update([input.conversationId ?? '', input.checkIn, input.checkOut, input.guestCount, input.roomId ?? '', contact].join('|'))
      .digest('hex');

  const existing = ctx.db.prepare('SELECT * FROM bookings WHERE idempotency_key = ?').get(key);
  if (existing) return { booking: rowToBooking(existing), created: false };

  // Có CRM nhúng: phải giữ được phòng trên lịch rồi mới ghi nhận. Lịch từ chối thì báo khách ngay, không để đơn treo.
  const d = ctx.crm ? bookInCrm(ctx.crm, input, contact) : null;
  const ts = nowISO(ctx.clock);
  const id: string = d ? d.booking_id : 'BK-' + randomBytes(4).toString('hex').toUpperCase();
  if (d) ctx.db.prepare('DELETE FROM bookings WHERE id = ?').run(id); // CRM đưa về dữ liệu mẫu thì mã được cấp lại
  ctx.db.prepare(
    `INSERT INTO bookings(id, conversation_id, check_in, check_out, guest_count, room_id, customer_name, contact, contact_consent_at, status, idempotency_key, created_at, updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(id, input.conversationId ?? null, input.checkIn, input.checkOut, input.guestCount, input.roomId ?? null,
    input.customerName, contact, ts, d ? 'closed' : 'pending', key, ts, ts);
  const booking = rowToBooking(ctx.db.prepare('SELECT * FROM bookings WHERE id = ?').get(id));
  void sendWebhook(ctx, 'booking.created', booking);
  ctx.sheets?.kick();
  const confirmed = d ? { roomName: d.room_name, total: d.total, priceConfirmed: d.price_confirmed, reminder: d.reminder, parkingNote: d.parking_note } : undefined;
  return { booking, created: true, confirmed };
}

/** Tạo đơn trên lịch CRM (xác nhận ngay). CRM định danh khách bằng số điện thoại và đặt theo từng phòng. */
function bookInCrm(crm: CrmEmbed, b: BookingInputT, contact: string): any {
  if (!b.roomId) throw new HttpError(400, 'missing_room', 'Anh/chị chọn giúp em một phòng để đặt');
  if (!/^\+?\d+$/.test(contact)) throw new HttpError(400, 'invalid_contact', 'Đặt phòng cần số điện thoại');
  try {
    return crm.call('create_booking', { customer_name: b.customerName, customer_phone: contact, room: b.roomId, check_in: b.checkIn, check_out: b.checkOut, guests: b.guestCount, note: b.note ?? '' });
  } catch (e) {
    const err = e as { status?: number; code?: string; message: string };
    if (!err.status) throw e;
    // Lời lỗi của CRM viết cho trợ lý: phần sau dấu chấm đầu là dặn dò, không đọc cho khách
    throw new HttpError(err.status, err.code ?? 'crm_error', err.message.split('. ')[0].replace(/\.$/, ''));
  }
}

export function listBookings(db: Db, status?: string): Booking[] {
  const rows = status
    ? db.prepare('SELECT * FROM bookings WHERE status = ? ORDER BY created_at DESC LIMIT 500').all(status)
    : db.prepare('SELECT * FROM bookings ORDER BY created_at DESC LIMIT 500').all();
  return rows.map(rowToBooking);
}

export function updateBookingStatus(ctx: BookingCtx, id: string, status: BookingStatus): Booking {
  const r = ctx.db.prepare('UPDATE bookings SET status = ?, updated_at = ?, sheet_synced = 0 WHERE id = ?').run(status, nowISO(ctx.clock), id);
  if (!r.changes) throw new HttpError(404, 'not_found', 'Không tìm thấy yêu cầu');
  const b = rowToBooking(ctx.db.prepare('SELECT * FROM bookings WHERE id = ?').get(id));
  void sendWebhook(ctx, 'booking.updated', b);
  ctx.sheets?.kick();
  return b;
}

export function deleteClosedBooking(db: Db, id: string): void {
  const row = db.prepare('SELECT status FROM bookings WHERE id = ?').get(id) as { status: string } | undefined;
  if (!row) throw new HttpError(404, 'not_found', 'Không tìm thấy yêu cầu');
  if (row.status !== 'closed') throw new HttpError(409, 'not_closed', 'Chỉ xóa được yêu cầu đã đóng');
  db.prepare('DELETE FROM bookings WHERE id = ?').run(id);
}

/** Gửi webhook, không bao giờ làm hỏng luồng chính. Lỗi chỉ được log (không log PII). */
export async function sendWebhook(ctx: BookingCtx, event: string, booking: Booking): Promise<void> {
  if (!ctx.cfg.webhookUrl) return;
  const body = JSON.stringify({ event, sentAt: nowISO(ctx.clock), booking });
  const headers: Record<string, string> = { 'content-type': 'application/json', 'user-agent': 'homestay-chat-agent' };
  if (ctx.cfg.webhookSecret) {
    headers['x-signature'] = 'sha256=' + createHmac('sha256', ctx.cfg.webhookSecret).update(body).digest('hex');
  }
  try {
    const res = await (ctx.fetchImpl ?? fetch)(ctx.cfg.webhookUrl, { method: 'POST', headers, body, signal: AbortSignal.timeout(8000) });
    if (!res.ok) console.warn(`[webhook] ${event} ${booking.id} -> HTTP ${res.status}`);
  } catch (e) {
    console.warn(`[webhook] ${event} ${booking.id} failed: ${(e as Error).name}`);
  }
}
