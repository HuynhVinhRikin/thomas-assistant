import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { Db } from './db.js';
import { normalize } from './util.js';

const httpUrl = z.string().url().max(500).refine((u) => /^https?:\/\//i.test(u), 'Chỉ chấp nhận http(s)');
const text = (max: number) => z.string().max(max);

export const RoomSchema = z.object({
  id: z.string().min(1).max(40),
  name: z.string().min(1).max(80),
  maxGuests: z.number().int().min(1).max(30).nullable(),
  priceFromVnd: z.number().int().min(0).max(1_000_000_000).nullable(),
  // Giá cuối tuần / lễ (tuỳ chọn): lấy từ CRM nhúng khi có, để chat báo đúng mà không phụ thuộc chữ trong mô tả
  priceWeekendVnd: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
  priceHolidayVnd: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
  amenities: z.array(z.string().min(1).max(60)).max(30),
  // Thuộc tính dạng trường (lấy từ CRM): bot trả lời/lọc trên các trường này, không dò trong đoạn mô tả. Trống = chưa xác nhận.
  bathroom: text(60).optional(),
  view: text(60).optional(),
  bed: text(60).optional(),
  /** Mục chủ nhà chưa xác nhận ("Nhà vệ sinh", "Tiện nghi"...): khách hỏi thì nói chưa xác nhận, không đoán */
  unconfirmed: z.array(z.string().min(1).max(80)).max(20).optional(),
  /** Ghi chú cho bot (không đọc nguyên văn cho khách) */
  agentNote: text(400).optional(),
  description: text(600),
  photos: z.array(httpUrl).max(10),
  /** Ảnh phòng lấy từ CRM nhúng, phục vụ ngay trên domain chat (/img/...). Dùng cho thẻ phòng khi chưa có ảnh riêng ở photos. */
  crmPhoto: z.string().regex(/^\/img\/[\w-]{1,80}\.(?:jpg|jpeg|png|webp|svg)$/).optional(),
  /** CRM ghi ảnh chỉ là minh họa: thẻ phòng hiện nhãn "Ảnh minh họa" như landing */
  photoIllustrative: z.boolean().optional(),
});

export const DEFAULT_QUICK_REPLIES = ['Xem các phòng', 'Giá phòng bao nhiêu?', 'Hỏi phòng trống', 'Liên hệ chủ homestay'];

/** Giao diện widget chat: chủ nhà chỉnh ở admin (tab "Giao diện chat") hoặc trên Google Sheet (các dòng widget.*). */
export const WidgetSchema = z.object({
  position: z.enum(['right', 'left']).default('right'),
  buttonLabel: text(30).default('Chat với chúng tôi'), // để trống = nút tròn chỉ có biểu tượng
  agentName: text(40).default(''), // để trống = dùng tên homestay
  agentRole: text(60).default('Trợ lý ảo của homestay'),
  placeholder: text(60).default('Nhập tin nhắn...'),
  quickReplies: z.array(z.string().trim().min(1).max(40)).max(6).default(DEFAULT_QUICK_REPLIES),
  teaser: z.boolean().default(true), // bong bóng chào nhỏ cạnh nút chat trên website
});
export type WidgetCfg = z.infer<typeof WidgetSchema>;

export const HomestaySchema = z.object({
  name: z.string().min(1).max(100),
  address: text(300).nullable(),
  description: text(1000),
  greeting: text(300).default('Xin chào! Em có thể giúp gì cho anh/chị ạ?'),
  brandColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#0f766e'),
  contact: z.object({ phone: text(30).nullable(), zaloUrl: httpUrl.nullable() }),
  checkInTime: text(20).nullable(),
  checkOutTime: text(20).nullable(),
  widget: WidgetSchema.prefault({}),
  rooms: z.array(RoomSchema).max(4),
  policies: z.object({
    cancellation: text(600), extraGuests: text(600), children: text(600), pets: text(600), deposit: text(600),
  }),
  faq: z.array(z.object({ question: z.string().min(1).max(200), answer: z.string().min(1).max(800) })).max(30),
});
export type Homestay = z.infer<typeof HomestaySchema>;
export type Room = z.infer<typeof RoomSchema>;

const KEY = 'homestay';

export function seedIfEmpty(db: Db, seedFile = 'data/homestay.example.json', force = false): void {
  const has = db.prepare('SELECT 1 FROM kv WHERE key = ?').get(KEY);
  if (has && !force) return;
  const data = HomestaySchema.parse(JSON.parse(readFileSync(seedFile, 'utf8')));
  saveHomestay(db, data);
}

/** Bỏ các ghi chú nội bộ lỡ nằm trong dữ liệu ("(bản DEMO)", "[SỐ MẪU, chưa xác nhận]", "Sức chứa là số mẫu.") để khách không bao giờ thấy. */
export function stripInternalNotes(t: string): string {
  return t
    .replace(/\s*\((bản )?demo\)/gi, '')
    .replace(/\s*\[[^\]]*(số mẫu|chưa xác nhận)[^\]]*\]/gi, '')
    .replace(/\s*Bản DEMO:[^.]*\./gi, '')
    .replace(/\s*Sức chứa là số mẫu\./gi, '')
    .replace(/\s+([.,])/g, '$1')
    .trim();
}
const deepClean = (x: unknown): unknown => (typeof x === 'string' ? stripInternalNotes(x) : Array.isArray(x) ? x.map(deepClean) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, deepClean(v)])) : x);

export function getHomestay(db: Db): Homestay {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(KEY) as { value: string } | undefined;
  if (!row) throw new Error('Chưa có dữ liệu homestay. Chạy: npm run db:init');
  return HomestaySchema.parse(deepClean(JSON.parse(row.value)));
}

export function saveHomestay(db: Db, data: Homestay): void {
  db.prepare('INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(KEY, JSON.stringify(data));
}

/** Chỉ những gì khách được phép thấy; không có gì bí mật nhưng giữ whitelist cho chắc */
export function publicConfig(h: Homestay) {
  return {
    name: h.name,
    greeting: h.greeting,
    brandColor: h.brandColor,
    widget: { ...h.widget, agentName: h.widget.agentName || h.name },
    contact: h.contact,
    address: h.address,
    rooms: h.rooms.map((r) => ({ id: r.id, name: r.name, maxGuests: r.maxGuests, priceFromVnd: r.priceFromVnd, photos: r.photos })),
  };
}

export const vnd = (n: number) => n.toLocaleString('vi-VN') + 'đ';

/** Ngữ cảnh đưa cho LLM. Giá trị thiếu ghi rõ "chưa có thông tin" để model không bịa. */
export function buildContext(h: Homestay): string {
  const v = (x: string | null | undefined) => (x && x.trim() ? x : '(trống)');
  const lines = [
    `Tên: ${h.name}`,
    `Địa chỉ: ${v(h.address)}`,
    `Mô tả: ${v(h.description)}`,
    `Giờ nhận phòng: ${v(h.checkInTime)}; giờ trả phòng: ${v(h.checkOutTime)}`,
    `Hotline: ${v(h.contact.phone)}; Zalo: ${v(h.contact.zaloUrl)}`,
    'Phòng:',
    ...h.rooms.map((r) =>
      `- ${r.name} (id ${r.id}): tối đa ${r.maxGuests ?? '(trống)'} khách; giá tham khảo từ ${r.priceFromVnd != null ? vnd(r.priceFromVnd) + '/đêm' : '(trống)'}${r.priceWeekendVnd ? `, cuối tuần ${vnd(r.priceWeekendVnd)}` : ''}${r.priceHolidayVnd ? `, lễ ${vnd(r.priceHolidayVnd)}` : ''}; tiện nghi: ${r.amenities.join(', ') || '(chưa xác nhận)'}; nhà vệ sinh: ${r.bathroom || '(chưa xác nhận)'}; hướng nhìn: ${r.view || '(chưa xác nhận)'}${r.unconfirmed?.length ? `; CHƯA XÁC NHẬN: ${r.unconfirmed.join(', ')}` : ''}; ${r.description || ''}`),
    'Chính sách:',
    `- Hủy phòng: ${v(h.policies.cancellation)}`,
    `- Khách phụ thu: ${v(h.policies.extraGuests)}`,
    `- Trẻ em: ${v(h.policies.children)}`,
    `- Thú cưng: ${v(h.policies.pets)}`,
    `- Đặt cọc: ${v(h.policies.deposit)}`,
  ];
  if (h.faq.length) lines.push('FAQ:', ...h.faq.map((f) => `- H: ${f.question} | Đ: ${f.answer}`));
  return lines.join('\n');
}

/** Phần luôn đưa cho AI khi dùng knowledge base: tên, địa chỉ, giờ, liên hệ. Phần còn lại lấy theo câu hỏi. */
export function coreContext(h: Homestay): string {
  const v = (x: string | null | undefined) => (x && x.trim() ? x : '(trống)');
  return [`Tên: ${h.name}`, `Địa chỉ: ${v(h.address)}`, `Giờ nhận phòng: ${v(h.checkInTime)}; giờ trả phòng: ${v(h.checkOutTime)}`,
    `Hotline: ${v(h.contact.phone)}; Zalo: ${v(h.contact.zaloUrl)}`].join('\n');
}

/** Mọi phòng được nhắc trong câu, theo thứ tự xuất hiện ("giữa Bãi Dứa với Bãi Sau"). */
export function findRooms(h: Homestay, text: string): Room[] {
  const n = normalize(text);
  return h.rooms.map((r) => ({ r, i: n.indexOf(normalize(r.name).replace(/[\[\]]/g, '')) })).filter((x) => x.i >= 0 && x.r.name).sort((a, b) => a.i - b.i).map((x) => x.r);
}

export function findRoom(h: Homestay, text: string): Room | null {
  const n = normalize(text);
  for (const r of h.rooms) {
    const rn = normalize(r.name).replace(/[\[\]]/g, '');
    if (rn && n.includes(rn)) return r;
  }
  const m = n.match(/phong\s*(?:so\s*)?(\d)\b/);
  if (m) {
    const byIndex = h.rooms[Number(m[1]) - 1];
    if (byIndex) return byIndex;
  }
  return null;
}
