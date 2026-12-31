import { z } from 'zod';
import type { Db } from './db.js';
import type { Config } from './config.js';
import type { Homestay } from './knowledge.js';
import { vnd } from './knowledge.js';

const text = (max: number) => z.string().max(max).default('');

/** Hồ sơ doanh nghiệp để ra giải pháp và điền trang chính sách bảo mật. Lưu riêng (không nằm trong Google Sheet). */
export const BusinessSchema = z.object({
  ownerName: text(100),
  legalName: text(150),     // tên pháp nhân / hộ kinh doanh
  taxId: text(30),
  legalAddress: text(300),
  privacyEmail: text(120),  // nơi khách gửi yêu cầu xem/sửa/xóa dữ liệu
  aiHosting: z.enum(['', 'local', 'cloud']).default(''),
  dossierStatus: z.enum(['', 'not_needed', 'in_progress', 'filed']).default(''), // hồ sơ chuyển dữ liệu ra nước ngoài
  goals: text(600),         // chủ nhà muốn trợ lý giúp gì
});
export type Business = z.infer<typeof BusinessSchema>;

const KEY = 'business';
export function getBusiness(db: Db): Business {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(KEY) as { value: string } | undefined;
  return BusinessSchema.parse(row ? JSON.parse(row.value) : {});
}
export function saveBusiness(db: Db, b: Business): void {
  db.prepare('INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(KEY, JSON.stringify(b));
}

/** Phần khách được thấy ở trang chính sách bảo mật */
export const publicLegal = (b: Business) => ({ legalName: b.legalName, legalAddress: b.legalAddress, privacyEmail: b.privacyEmail });

export interface Check { ok: boolean; label: string; hint: string; group: 'Nội dung' | 'Pháp lý' }
export interface Section { h: string; p?: string; items?: string[]; table?: { head: string[]; rows: string[][] } }

const PLACEHOLDER = /số mẫu|dữ liệu mẫu|demo|đang chờ .* xác nhận|\[.*mẫu.*\]/i;

export function readiness(h: Homestay, b: Business): Check[] {
  const C = (group: Check['group'], ok: boolean, label: string, hint: string): Check => ({ ok, label, hint, group });
  const roomsBad = h.rooms.filter((r) => r.maxGuests == null || r.priceFromVnd == null || !r.description.trim() || !r.amenities.length);
  const policyEmpty = Object.entries(h.policies).filter(([, v]) => !String(v).trim()).length;
  const placeholders = [h.name, h.description, h.greeting, ...h.rooms.map((r) => r.description), ...h.faq.map((f) => f.answer)].filter((t) => PLACEHOLDER.test(t)).length;
  return [
    C('Nội dung', h.rooms.length > 0 && roomsBad.length === 0, 'Phòng có đủ sức chứa, giá, tiện nghi, mô tả', roomsBad.length ? `Còn thiếu ở: ${roomsBad.map((r) => r.name).join(', ')}` : 'Thêm ít nhất 1 phòng'),
    C('Nội dung', !!(h.contact.phone || h.contact.zaloUrl), 'Có hotline hoặc Zalo nhận khách', 'Điền ở tab Thông tin'),
    C('Nội dung', !!(h.checkInTime && h.checkOutTime), 'Có giờ nhận và trả phòng', 'Điền ở tab Thông tin'),
    C('Nội dung', policyEmpty === 0, 'Đủ 5 chính sách (hủy, phụ thu, trẻ em, thú cưng, đặt cọc)', `Còn ${policyEmpty} mục trống, tab Chính sách`),
    C('Nội dung', h.faq.length >= 3, 'Có ít nhất 3 câu hỏi thường gặp', 'Tab Câu hỏi thường gặp'),
    C('Nội dung', placeholders === 0, 'Không còn chữ dữ liệu mẫu/demo hiện ra cho khách', `${placeholders} chỗ còn câu kiểu "số mẫu", "bản DEMO", "đang chờ xác nhận"`),
    C('Pháp lý', !!(b.legalName.trim() && b.legalAddress.trim()), 'Có tên pháp nhân và địa chỉ (hiện trên trang chính sách bảo mật)', 'Điền ở khung Hồ sơ pháp lý bên dưới'),
    C('Pháp lý', !!b.privacyEmail.trim(), 'Có email nhận yêu cầu xem/sửa/xóa dữ liệu của khách', 'Điền ở khung Hồ sơ pháp lý bên dưới'),
    C('Pháp lý', b.aiHosting !== '', 'Đã chọn nơi chạy AI (local hay dịch vụ nước ngoài)', 'Chọn ở khung Hồ sơ pháp lý bên dưới'),
    C('Pháp lý', b.aiHosting !== 'cloud' || b.dossierStatus === 'filed' || b.dossierStatus === 'in_progress',
      'Nếu dùng AI nước ngoài: đã làm hồ sơ chuyển dữ liệu ra nước ngoài', 'Nhờ pháp chế lập và nộp trong 60 ngày kể từ lần chuyển đầu tiên'),
  ];
}

export function buildSolution(h: Homestay, b: Business, cfg: Config): { sections: Section[]; checks: Check[]; markdown: string } {
  const checks = readiness(h, b);
  const missing = checks.filter((c) => !c.ok);
  const owner = b.ownerName.trim() || 'chủ nhà';
  const S: Section[] = [];
  S.push({ h: `Giải pháp trợ lý AI cho ${h.name}`, p: `Trợ lý AI trả lời khách trên website 24/7, tư vấn phòng và giá, nhận yêu cầu đặt phòng rồi chuyển cho ${owner} xác nhận. Trợ lý không tự xác nhận phòng, không tự chốt giá cuối và không bịa thông tin.${b.goals.trim() ? ' Mục tiêu của chủ nhà: ' + b.goals.trim() : ''}` });
  S.push({ h: 'Trợ lý làm được gì', table: { head: ['Việc', 'Cách làm ở ' + h.name], rows: [
    ['Tư vấn chọn phòng', h.rooms.length ? `So sánh ${h.rooms.length} phòng (${h.rooms.map((r) => r.name).join(', ')}) theo số khách, giá, tiện nghi` : 'Chưa có phòng để tư vấn'],
    ['Hiểu tin nhắn viết tắt, sai chính tả, tiếng Anh', 'Hỏi lại đúng chỗ còn thiếu (ngày, số khách, phòng) trước khi báo giá'],
    ['Nhận yêu cầu đặt phòng', 'Lưu ngày nhận/trả, số khách, phòng, tên, SĐT; chủ nhà gọi xác nhận. Khách phải đồng ý trước khi để lại thông tin'],
    ['Báo giá', 'Giá tham khảo, nói rõ phần chủ nhà sẽ chốt khi đặt'],
    ['Chuyển cho người thật', `Đưa ${[h.contact.phone && 'hotline ' + h.contact.phone, h.contact.zaloUrl && 'Zalo'].filter(Boolean).join(' và ') || 'kênh liên hệ (chưa điền)'} và ghi nhận yêu cầu`],
  ] } });
  if (h.rooms.length) S.push({ h: 'Phòng trợ lý đang biết', table: { head: ['Phòng', 'Tối đa', 'Giá từ'], rows: h.rooms.map((r) => [r.name, r.maxGuests != null ? `${r.maxGuests} khách` : 'chưa có', r.priceFromVnd != null ? vnd(r.priceFromVnd) + '/đêm' : 'chưa có']) } });
  S.push({ h: 'Tuân thủ quy định 2026', items: [
    'Luôn báo khách đang chat với trợ lý AI (Luật Trí tuệ nhân tạo, Nghị định 142/2026/NĐ-CP). Dòng này cố định, không tắt được.',
    'Xin khách đồng ý trước khi nhập tên và SĐT, có trang Chính sách bảo mật (Luật Bảo vệ dữ liệu cá nhân, Nghị định 356/2025/NĐ-CP).',
    `Hội thoại tự xóa sau ${cfg.retentionDays} ngày, khách tự xóa được cuộc trò chuyện của mình.`,
    b.aiHosting === 'cloud'
      ? 'AI chạy qua dịch vụ nước ngoài nên dữ liệu khách ra nước ngoài: cần hồ sơ đánh giá tác động chuyển dữ liệu (nộp trong 60 ngày kể từ lần chuyển đầu, cập nhật định kỳ) và thỏa thuận bằng văn bản. ' + ({ filed: 'Trạng thái: đã nộp.', in_progress: 'Trạng thái: đang làm.', not_needed: 'Trạng thái: cho rằng không cần, nên nhờ pháp chế xác nhận.', '': 'Trạng thái: chưa làm.' } as const)[b.dossierStatus]
      : b.aiHosting === 'local' ? 'AI chạy trên máy chủ riêng nên dữ liệu khách không ra nước ngoài, gần như không phát sinh thủ tục chuyển dữ liệu.'
      : 'Chưa chọn nơi chạy AI. Chạy local thì gọn thủ tục hơn, dịch vụ nước ngoài thì trả lời tốt hơn nhưng phải làm hồ sơ chuyển dữ liệu.',
    'Đây là tóm tắt kỹ thuật, không thay thế ý kiến pháp chế hoặc luật sư.',
  ] });
  S.push(missing.length
    ? { h: `Việc còn thiếu trước khi chạy cho khách (${missing.length})`, items: missing.map((c) => `${c.label}. ${c.hint}`) }
    : { h: 'Sẵn sàng chạy cho khách', p: 'Nội dung và hồ sơ pháp lý đã đủ. Bước tiếp theo là chạy thử nội bộ vài ngày rồi gắn widget lên website.' });
  S.push({ h: 'Các bước triển khai', items: [
    `${owner} điền đủ các mục ở tab này và các tab Thông tin, Phòng, Chính sách, Câu hỏi thường gặp.`,
    'Chạy thử nội bộ 3 đến 5 ngày: đặt đủ bước, từ chối để lại thông tin, đổi ngày, quá sức chứa, hỏi ngoài chủ đề, đòi gặp người thật.',
    'Pháp chế rà phần tuân thủ, chốt cách chạy AI.',
    'Gắn widget lên website thật, theo dõi hội thoại tuần đầu ở tab Hội thoại rồi chỉnh kịch bản.',
  ] });
  const md = S.map((s) => [`## ${s.h}`, s.p ?? '', ...(s.items ?? []).map((i) => '- ' + i),
    ...(s.table ? ['| ' + s.table.head.join(' | ') + ' |', '| ' + s.table.head.map(() => '---').join(' | ') + ' |', ...s.table.rows.map((r) => '| ' + r.join(' | ') + ' |')] : [])].filter(Boolean).join('\n')).join('\n\n');
  return { sections: S, checks, markdown: md };
}
