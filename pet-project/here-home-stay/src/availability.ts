import type { Db } from './db.js';
import { getHomestay } from './knowledge.js';
import { getCrm } from './settings.js';
import { HttpError, normalize } from './util.js';
import type { CrmEmbed } from './crm.js';
import { saveHomestay } from './knowledge.js';

export interface RoomAvail {
  roomId: string; name: string; available: boolean; fitsGuests: boolean | null; maxGuests: number | null; note?: string; total?: number | null;
}
export interface AvailResult {
  source: 'crm' | 'local'; checkIn: string; checkOut: string; nights: number; guests: number | null;
  rooms: RoomAvail[]; warning?: string;
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
export function nightsBetween(a: string, b: string) { return Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000); }

export function validateRange(checkIn: string, checkOut: string, guests: number | null) {
  if (!ISO.test(checkIn) || !ISO.test(checkOut)) throw new HttpError(400, 'invalid_dates', 'Ngày phải dạng YYYY-MM-DD');
  if (checkOut <= checkIn) throw new HttpError(400, 'invalid_dates', 'Ngày trả phòng phải sau ngày nhận phòng');
  if (nightsBetween(checkIn, checkOut) > 30) throw new HttpError(400, 'invalid_dates', 'Tối đa 30 đêm');
  if (guests != null && (!Number.isInteger(guests) || guests < 1 || guests > 30)) throw new HttpError(400, 'invalid_guests', 'Số khách không hợp lệ');
}

/** Chỉ cho gọi CRM qua http(s) công khai: chặn địa chỉ nội bộ/metadata để admin không bị lợi dụng làm SSRF. */
export function assertSafeCrmUrl(raw: string): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new HttpError(400, 'invalid_crm_url', 'Địa chỉ CRM không hợp lệ'); }
  if (!/^https?:$/.test(u.protocol)) throw new HttpError(400, 'invalid_crm_url', 'Chỉ chấp nhận http(s)');
  if (u.username || u.password) throw new HttpError(400, 'invalid_crm_url', 'Không đặt tài khoản trong địa chỉ');
  const h = u.hostname.toLowerCase();
  const allowLocal = process.env.ALLOW_LOCAL_CRM === '1';
  if (!allowLocal && (h === 'localhost' || /^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) || h === '[::1]' || h.endsWith('.internal') || h.endsWith('.local'))) {
    throw new HttpError(400, 'invalid_crm_url', 'Địa chỉ CRM phải là địa chỉ công khai (không phải mạng nội bộ)');
  }
  return u;
}

async function crmGet(db: Db, path: string, fetchImpl: typeof fetch, timeoutMs = 6000): Promise<{ status: number; body: any; ms: number }> {
  const c = getCrm(db);
  if (!c.url) throw new HttpError(409, 'crm_not_configured', 'Chưa kết nối CRM');
  const base = assertSafeCrmUrl(c.url);
  const t0 = Date.now();
  const res = await fetchImpl(new URL(path, base.origin + (base.pathname.replace(/\/$/, '') + '/')).toString(), {
    headers: { accept: 'application/json', ...(c.apiKey ? { 'x-api-key': c.apiKey } : {}) }, signal: AbortSignal.timeout(timeoutMs), redirect: 'error',
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body, ms: Date.now() - t0 };
}

export const crmConfigured = (db: Db) => !!getCrm(db).url;

/** Kiểm tra kết nối CRM: sức khoẻ + phòng trống công khai + (nếu có key) API nội bộ. */
export async function testCrm(db: Db, fetchImpl: typeof fetch = fetch, crm: CrmEmbed | null = null) {
  const steps: { name: string; ok: boolean; ms?: number; detail: string }[] = [];
  const step = async (name: string, fn: () => Promise<{ ok: boolean; ms?: number; detail: string }>) => {
    try { steps.push({ name, ...(await fn()) }); } catch (e) { steps.push({ name, ok: false, detail: (e as Error).message || 'Lỗi kết nối' }); }
  };
  if (crm) {
    await step('CRM nhúng: đọc phòng', async () => { const n = (crm.call('list_rooms', {})?.rooms ?? []).length; return { ok: n > 0, detail: `Đọc được ${n} phòng` }; });
    await step('CRM nhúng: lịch phòng trống', async () => {
      const d = new Date(Date.now() + 86_400_000 * 30), d2 = new Date(d.getTime() + 86_400_000), f = (x: Date) => x.toISOString().slice(0, 10);
      const n = (crm.call('check_room_availability', { check_in: f(d), check_out: f(d2) })?.results ?? []).length; return { ok: n > 0, detail: `Đọc được ${n} phòng` };
    });
    return { ok: steps.every((s) => s.ok), steps };
  }
  await step('Kết nối tới CRM', async () => {
    const r = await crmGet(db, 'health', fetchImpl);
    return { ok: r.status === 200, ms: r.ms, detail: r.status === 200 ? `CRM phản hồi (${r.body?.service ?? 'ok'})` : `HTTP ${r.status}` };
  });
  const d = new Date(Date.now() + 86_400_000 * 30), d2 = new Date(d.getTime() + 86_400_000);
  const f = (x: Date) => x.toISOString().slice(0, 10);
  await step('Lấy lịch phòng trống', async () => {
    const r = await crmGet(db, `public/availability?check_in=${f(d)}&check_out=${f(d2)}`, fetchImpl);
    const n = Array.isArray(r.body?.results) ? r.body.results.length : 0;
    return { ok: r.status === 200 && n > 0, ms: r.ms, detail: r.status === 200 ? `Đọc được ${n} phòng` : `HTTP ${r.status}` };
  });
  if (getCrm(db).apiKey) {
    await step('Xác thực API key', async () => {
      const r = await crmGet(db, 'api/rooms', fetchImpl);
      return { ok: r.status === 200, ms: r.ms, detail: r.status === 200 ? 'API key đúng' : r.status === 401 ? 'API key sai hoặc thiếu' : `HTTP ${r.status}` };
    });
  }
  return { ok: steps.every((s) => s.ok), steps };
}

function localAvailability(db: Db, checkIn: string, checkOut: string, guests: number | null): AvailResult {
  const h = getHomestay(db);
  const busy = db.prepare(`SELECT room_id, COUNT(*) c FROM bookings WHERE status != 'closed' AND check_in < ? AND check_out > ? GROUP BY room_id`).all(checkOut, checkIn) as { room_id: string | null; c: number }[];
  const byRoom = new Map(busy.map((b) => [b.room_id ?? '', b.c]));
  const unassigned = byRoom.get('') ?? 0;
  return {
    source: 'local', checkIn, checkOut, nights: nightsBetween(checkIn, checkOut), guests,
    warning: 'Chưa kết nối CRM: chỉ tính theo các yêu cầu đặt phòng nhận qua chat. Đơn đặt qua kênh khác (điện thoại, Booking, Airbnb...) không có trong số này.' + (unassigned ? ` Có ${unassigned} yêu cầu chưa chọn phòng cụ thể trong khoảng này, chưa tính vào phòng nào.` : ''),
    rooms: h.rooms.map((r) => {
      const n = byRoom.get(r.id) ?? 0;
      return { roomId: r.id, name: r.name, available: n === 0, maxGuests: r.maxGuests, fitsGuests: guests == null || r.maxGuests == null ? null : guests <= r.maxGuests, ...(n ? { note: `${n} yêu cầu đang giữ phòng này` } : {}) };
    }),
  };
}

export async function checkAvailability(db: Db, checkIn: string, checkOut: string, guests: number | null, fetchImpl: typeof fetch = fetch, crm: CrmEmbed | null = null): Promise<AvailResult> {
  validateRange(checkIn, checkOut, guests);
  if (!crm && !crmConfigured(db)) return localAvailability(db, checkIn, checkOut, guests);
  try {
    let body: any;
    if (crm) body = crm.call('check_room_availability', { check_in: checkIn, check_out: checkOut, ...(guests ? { guests } : {}) }); // CRM nhúng: thấy cả khoá phòng và đơn tạo tay
    else {
      const qs = new URLSearchParams({ check_in: checkIn, check_out: checkOut, ...(guests ? { guests: String(guests) } : {}) });
      const r = await crmGet(db, `public/availability?${qs}`, fetchImpl);
      if (r.status !== 200 || !Array.isArray(r.body?.results)) throw new Error(r.body?.error?.message || `HTTP ${r.status}`);
      body = r.body;
    }
    if (!Array.isArray(body?.results)) throw new Error('CRM trả dữ liệu lạ');
    return {
      source: 'crm', checkIn, checkOut, nights: body.nights ?? nightsBetween(checkIn, checkOut), guests,
      rooms: body.results.map((x: any) => ({ roomId: String(x.room_id), name: String(x.room_name), available: !!x.available, maxGuests: x.max_guests ?? null, fitsGuests: x.fits_guests ?? null, total: typeof x.total === 'number' ? x.total : null })),
    };
  } catch (e) {
    const local = localAvailability(db, checkIn, checkOut, guests);
    return { ...local, warning: `Không đọc được CRM (${(e as Error).message}). Đang hiển thị theo dữ liệu chat. ` + (local.warning ?? '') };
  }
}

export interface FoundBooking { code?: string; id: string; room: string | null; checkIn: string; checkOut: string; guests: number | null; status: string; total?: number | null }
export interface LookupResult { source: 'crm' | 'local'; phone: string; found: FoundBooking[]; note?: string; error?: 'crm_auth' | 'crm_down' }

/** Tra đơn theo số điện thoại. Có CRM + API key thì hỏi CRM (tra_cuu_don); không thì tra các yêu cầu nhận qua chat. */
export async function lookupBookings(db: Db, phone: string, fetchImpl: typeof fetch = fetch, crm: CrmEmbed | null = null): Promise<LookupResult> {
  const digits = phone.replace(/\D/g, '').replace(/^84(?=\d{9}$)/, '0');
  const mapB = (b: any): FoundBooking => ({ code: String(b.status_code ?? ''), id: String(b.booking_id), room: b.room_name ?? null, checkIn: b.check_in, checkOut: b.check_out, guests: b.guests ?? null, status: String(b.status), total: b.total ?? null });
  if (crm) {
    try {
      const d = crm.call('tra_cuu_don', { customer_phone: digits });
      const list: any[] = Array.isArray(d?.bookings) ? d.bookings : d?.booking_id ? [d] : [];
      return { source: 'crm', phone: digits, found: list.map(mapB) };
    } catch (e) {
      if ((e as any)?.status === 404) return { source: 'crm', phone: digits, found: [] };
      return { source: 'crm', phone: digits, found: [], error: 'crm_down' };
    }
  }
  if (crmConfigured(db) && getCrm(db).apiKey) {
    try {
      const r = await crmGet(db, `api/bookings/lookup?${new URLSearchParams({ customer_phone: digits })}`, fetchImpl);
      if (r.status === 404) return { source: 'crm', phone: digits, found: [] };
      if (r.status === 401) return { source: 'crm', phone: digits, found: [], error: 'crm_auth' };
      if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
      const list: any[] = Array.isArray(r.body?.bookings) ? r.body.bookings : r.body?.booking_id ? [r.body] : [];
      return { source: 'crm', phone: digits, found: list.map((b) => ({ code: String(b.status_code ?? ''), id: String(b.booking_id), room: b.room_name ?? null, checkIn: b.check_in, checkOut: b.check_out, guests: b.guests ?? null, status: String(b.status), total: b.total ?? null })) };
    } catch { return { source: 'crm', phone: digits, found: [], error: 'crm_down' }; }
  }
  const rows = db.prepare('SELECT id, room_id, check_in, check_out, guest_count, status FROM bookings WHERE contact = ? ORDER BY created_at DESC LIMIT 10').all(digits) as any[];
  const names = new Map(getHomestay(db).rooms.map((x) => [x.id, x.name]));
  const label: Record<string, string> = { pending: 'Chờ chủ homestay xác nhận', contacted: 'Chủ homestay đã liên hệ', closed: 'Đã đóng' };
  return { source: 'local', phone: digits, found: rows.map((b) => ({ code: b.status, id: b.id, room: b.room_id ? names.get(b.room_id) ?? null : null, checkIn: b.check_in, checkOut: b.check_out, guests: b.guest_count, status: label[b.status] ?? b.status })) };
}

/** Đơn còn hủy được qua chat: chờ xác nhận hoặc đã xác nhận (đơn đang ở/đã trả/đã hủy thì mời liên hệ chủ). */
export const isCancellable = (b: FoundBooking) => ['pending', 'confirmed'].includes(b.code ?? '');

export interface CancelResult { ok: boolean; source: 'crm' | 'local'; note?: string; handoff?: boolean }

/** Hủy đơn thật: CRM thì gọi cancel_booking (phải đúng SĐT chủ đơn), chưa nối CRM thì đóng yêu cầu local. */
export async function cancelBooking(db: Db, id: string, phone: string, fetchImpl: typeof fetch = fetch, crm: CrmEmbed | null = null): Promise<CancelResult> {
  if (crm) {
    try { const j = crm.call('cancel_booking', { booking_id: id, customer_phone: phone, reason: 'Khách hủy qua chat' }); return { ok: true, source: 'crm', note: j?.refund_note }; }
    catch (e) { return { ok: false, source: 'crm', handoff: true, note: (e as Error).message }; }
  }
  if (crmConfigured(db) && getCrm(db).apiKey) {
    try {
      const c = getCrm(db); const base = assertSafeCrmUrl(c.url);
      const res = await fetchImpl(new URL(`api/bookings/${encodeURIComponent(id)}/cancel`, base.origin + (base.pathname.replace(/\/$/, '') + '/')).toString(), {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(6000),
        headers: { 'content-type': 'application/json', accept: 'application/json', 'x-api-key': c.apiKey },
        body: JSON.stringify({ customer_phone: phone, reason: 'Khách hủy qua chat' }),
      });
      const j: any = await res.json().catch(() => ({}));
      if (res.ok) return { ok: true, source: 'crm', note: j.refund_note };
      return { ok: false, source: 'crm', handoff: true, note: j?.error?.message };
    } catch { return { ok: false, source: 'crm', handoff: true }; }
  }
  const r = db.prepare("UPDATE bookings SET status = 'closed', updated_at = ? WHERE id = ? AND contact = ? AND status != 'closed'").run(new Date().toISOString(), id, phone);
  return { ok: Number(r.changes) > 0, source: 'local', handoff: Number(r.changes) === 0 };
}

/** Đưa giá, sức chứa, tiện nghi từ phòng trong CRM sang dữ liệu chat để chủ sửa ở CRM là chat nói theo. Trả số phòng đã đổi. */
const field = (v: unknown, max: number): string | null => (typeof v === 'string' ? (/^chưa xác nhận$/i.test(v.trim()) ? '' : v.trim().slice(0, max)) : null);

export function syncRoomsFromCrm(db: Db, crm: CrmEmbed): number {
  const list: any[] = crm.call('list_rooms', {})?.rooms ?? [];
  const h = getHomestay(db);
  let changed = 0;
  for (const r of h.rooms) {
    const c = list.find((x) => String(x.room_id) === r.id);
    if (!c) continue;
    const next = {
      maxGuests: Number.isInteger(c.max_guests) && c.max_guests >= 1 && c.max_guests <= 30 ? c.max_guests : r.maxGuests,
      priceFromVnd: Number.isInteger(c.price_weekday) && c.price_weekday > 0 ? c.price_weekday : r.priceFromVnd,
      priceWeekendVnd: Number.isInteger(c.price_weekend) && c.price_weekend > 0 ? c.price_weekend : r.priceWeekendVnd ?? null,
      priceHolidayVnd: Number.isInteger(c.price_holiday) && c.price_holiday > 0 ? c.price_holiday : r.priceHolidayVnd ?? null,
      amenities: Array.isArray(c.features) && c.features.length ? c.features.map((f: unknown) => String(f).slice(0, 60)).slice(0, 30) : r.amenities,
      description: typeof c.summary === 'string' && c.summary ? c.summary.slice(0, 600) : r.description,
      // trường thuộc tính: CRM trả "Chưa xác nhận" khi trống → để trống bên chat
      bathroom: field(c.bathroom, 60) ?? r.bathroom ?? '',
      view: field(c.view, 60) ?? r.view ?? '',
      bed: field(c.bed, 60) ?? r.bed ?? '',
      unconfirmed: Array.isArray(c.unconfirmed) ? c.unconfirmed.map((x: unknown) => String(x).slice(0, 80)).filter(Boolean).slice(0, 20) : r.unconfirmed ?? [],
      agentNote: typeof c.agent_note === 'string' ? c.agent_note.slice(0, 400) : r.agentNote ?? '',
      // ảnh: chỉ lấy tên file trong /img/ (CRM nhúng phục vụ ngay trên domain chat), bỏ phần domain PUBLIC_URL của CRM
      crmPhoto: (typeof c.image_url === 'string' && c.image_url.match(/\/img\/[\w-]{1,80}\.(?:jpg|jpeg|png|webp|svg)$/)?.[0]) || r.crmPhoto,
      photoIllustrative: !!c.image_note,
    };
    const cur = { maxGuests: r.maxGuests, priceFromVnd: r.priceFromVnd, priceWeekendVnd: r.priceWeekendVnd ?? null, priceHolidayVnd: r.priceHolidayVnd ?? null, amenities: r.amenities, description: r.description, bathroom: r.bathroom ?? '', view: r.view ?? '', bed: r.bed ?? '', unconfirmed: r.unconfirmed ?? [], agentNote: r.agentNote ?? '', crmPhoto: r.crmPhoto, photoIllustrative: !!r.photoIllustrative };
    if (JSON.stringify(next) !== JSON.stringify(cur)) { Object.assign(r, next); changed++; }
  }
  if (changed) saveHomestay(db, h);
  return changed;
}

/** Chính sách CRM (trang "Chính sách & cài đặt") → kbase của chat, để chủ điền một chỗ là bot trả lời theo.
 *  Chỉ lấy mục CRM đã điền (confirmed); mục CRM để trống thì giữ nguyên giá trị đang có bên chat.
 *  Mục không có ô riêng bên chat (đậu xe, nguyên căn, bếp, ăn sáng, giờ nhận trả) thành câu hỏi thường gặp mang đúng nhãn CRM. */
const POLICY_MAP: Record<string, 'cancellation' | 'deposit' | 'children' | 'pets' | 'extraGuests'> = { cancel: 'cancellation', deposit: 'deposit', children: 'children', pets: 'pets', extra_fee: 'extraGuests' };
const clockOf = (m: RegExpMatchArray) => `${m[1].padStart(2, '0')}:${m[2] ?? '00'}`;

export function syncPoliciesFromCrm(db: Db, crm: CrmEmbed): number {
  const pol: Record<string, { label: string; value: string; confirmed: boolean }> = crm.call('thong_tin_homestay', {})?.policies ?? {};
  const h = getHomestay(db);
  const before = JSON.stringify(h);
  for (const [k, p] of Object.entries(pol)) {
    if (!p?.confirmed || typeof p.value !== 'string' || !p.value.trim()) continue;
    const v = p.value.trim();
    const to = POLICY_MAP[k];
    if (to) { h.policies[to] = v.slice(0, 600); continue; }
    if (k === 'check_in_out') {
      // "Nhận phòng 14h, trả phòng 12h" / "14:00 - 12:00": giờ đầu là nhận, giờ sau là trả
      const t = [...v.matchAll(/\b(\d{1,2})\s*(?:h|g|giờ|:)\s*(\d{2})?\b/gi)].filter((m) => +m[1] <= 23);
      if (t.length >= 2) { h.checkInTime = clockOf(t[0]); h.checkOutTime = clockOf(t[1]); }
    }
    const label = String(p.label || k).slice(0, 200);
    const f = h.faq.find((x) => normalize(x.question) === normalize(label));
    if (f) f.answer = v.slice(0, 800);
    else if (h.faq.length < 30) h.faq.push({ question: label, answer: v.slice(0, 800) });
  }
  const changed = JSON.stringify(h) !== before;
  if (changed) saveHomestay(db, h);
  return changed ? 1 : 0;
}
