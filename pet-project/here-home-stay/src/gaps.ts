// Câu khách hỏi mà trợ lý chưa có dữ liệu để trả lời: gom từ câu trả lời thật có chữ "chưa có thông tin…",
// chia theo chủ đề và chỉ chỗ điền (chính sách CRM, phòng CRM hay câu hỏi thường gặp), để chủ bổ sung kbase dần.
import type { Db } from './db.js';
import type { Homestay } from './knowledge.js';
import { normalize } from './util.js';

const MARK = /chưa có thông tin|chưa xác nhận|chủ homestay chưa xác nhận/i;

export interface GapTopic {
  id: string;
  label: string;
  /** Chỗ điền: policy = CRM → Chính sách & cài đặt, rooms = CRM → Phòng & giá, faq = Câu hỏi thường gặp */
  where: 'policy' | 'rooms' | 'faq';
  field?: string; // nhãn ô bên CRM
  re: RegExp;     // so trên câu khách + câu trả lời (đã bỏ dấu)
  filled?: (h: Homestay) => boolean;
}

const faqHas = (h: Homestay, re: RegExp) => h.faq.some((f) => re.test(normalize(f.question)));

// Thứ tự = thứ tự ưu tiên khi một câu khớp nhiều chủ đề
export const TOPICS: GapTopic[] = [
  { id: 'hours', label: 'Giờ nhận và trả phòng', where: 'policy', field: 'Giờ nhận và trả phòng', re: /gio nhan|nhan va tra phong|check ?-?in|check ?-?out|may gio/, filled: (h) => !!(h.checkInTime || h.checkOutTime) || faqHas(h, /gio nhan|nhan (va )?tra phong/) },
  { id: 'pets', label: 'Thú cưng', where: 'policy', field: 'Thú cưng', re: /thu cung|\bcun\b|con cho|con meo|\bmeo\b|mang (theo )?(1 |mot )?(con )?(cho|meo)( (duoc|nho|con|theo|vao|khong|ko|k|di)\b|$)/, filled: (h) => !!h.policies.pets },
  { id: 'deposit', label: 'Đặt cọc', where: 'policy', field: 'Đặt cọc', re: /dat coc|tien coc|\bcoc\b/, filled: (h) => !!h.policies.deposit },
  { id: 'cancel', label: 'Đổi và hủy phòng', where: 'policy', field: 'Đổi và hủy', re: /huy phong|hoan coc|hoan tien|chinh sach huy|doi ngay/, filled: (h) => !!h.policies.cancellation },
  { id: 'extra', label: 'Phụ thu thêm người', where: 'policy', field: 'Phụ thu thêm người', re: /phu thu|them nguoi|them khach/, filled: (h) => !!h.policies.extraGuests },
  { id: 'children', label: 'Trẻ em', where: 'policy', field: 'Trẻ em', re: /tre em|\bbe\b|em be|con nho|\d+ tuoi/, filled: (h) => !!h.policies.children },
  { id: 'capacity', label: 'Sức chứa, diện tích phòng', where: 'rooms', field: 'Sức chứa / mô tả từng phòng', re: /suc chua|toi da|dien tich|rong/, filled: (h) => h.rooms.every((r) => !(r.unconfirmed ?? []).some((u) => /suc chua/.test(normalize(u)))) },
  { id: 'distance', label: 'Khoảng cách ra biển, đi bộ', where: 'faq', re: /bao xa|ra bien|cach bien|gan bien|di bo|khoang cach/, filled: (h) => faqHas(h, /bien|bao xa|di bo|khoang cach/) },
  { id: 'discount', label: 'Giảm giá, ưu đãi', where: 'faq', re: /giam gia|uu dai|khuyen mai|bot gia|discount/, filled: (h) => faqHas(h, /giam|uu dai|khuyen mai/) },
  { id: 'other', label: 'Câu hỏi khác', where: 'faq', re: /./ },
];

export interface GapItem {
  id: string; label: string; where: GapTopic['where']; field: string | null;
  n: number; lastAt: string; filled: boolean; examples: string[];
}

/** rows: câu trả lời (assistant) có dấu hiệu thiếu dữ liệu, kèm câu khách ngay trước đó */
export function groupGaps(rows: { q: string; a: string; at: string }[], h: Homestay): GapItem[] {
  const by = new Map<string, GapItem>();
  for (const r of rows) {
    if (!MARK.test(r.a)) continue;
    // Chủ đề theo câu khách trước (khách hỏi gì), câu trả lời chỉ dùng khi câu khách không rõ
    const q = normalize(r.q), a = normalize(r.a);
    const t = TOPICS.find((x) => x.id !== 'other' && x.re.test(q)) ?? TOPICS.find((x) => x.id !== 'other' && x.re.test(a)) ?? TOPICS.at(-1)!;
    const g = by.get(t.id) ?? { id: t.id, label: t.label, where: t.where, field: t.field ?? null, n: 0, lastAt: r.at, filled: !!t.filled?.(h), examples: [] };
    g.n++;
    if (r.at > g.lastAt) g.lastAt = r.at;
    const ex = r.q.trim().slice(0, 160);
    if (ex && g.examples.length < 5 && !g.examples.some((e) => normalize(e) === normalize(ex))) g.examples.push(ex);
    by.set(t.id, g);
  }
  // Mục chưa điền lên trước, nhiều lượt hỏi lên trước
  return [...by.values()].sort((x, y) => Number(x.filled) - Number(y.filled) || y.n - x.n);
}

export function gapsReport(db: Db, h: Homestay, since: string): { since: string; total: number; open: number; items: GapItem[] } {
  const rows = db.prepare(`
    SELECT m.content a, m.created_at at,
      COALESCE((SELECT u.content FROM messages u WHERE u.conversation_id = m.conversation_id AND u.id < m.id AND u.role = 'user' ORDER BY u.id DESC LIMIT 1), '') q
    FROM messages m
    WHERE m.role = 'assistant' AND m.created_at >= ? AND (m.content LIKE '%chưa có thông tin%' OR m.content LIKE '%chưa xác nhận%')
    ORDER BY m.id DESC LIMIT 3000`).all(since) as { q: string; a: string; at: string }[];
  const items = groupGaps(rows, h);
  return { since, total: items.reduce((s, x) => s + x.n, 0), open: items.filter((x) => !x.filled).length, items };
}
