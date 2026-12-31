import { normalize } from './util.js';

/**
 * Sửa lỗi gõ nhẹ và nhận biết câu có liên quan homestay hay không. Chỉ dùng quy tắc, không gọi AI.
 * Mục tiêu: "phonhf", "phìnhg", "phòngm" vẫn được hiểu là "phòng"; câu thời tiết/toán/thơ không đi vào AI.
 */

// Từ lõi cho phép sửa lỗi gõ (≥ 4 chữ để ít nhầm). Bỏ qua các từ thật gần giống: "phường", "phan"...
const FUZZY = ['phong', 'homestay', 'booking'];
const NOT_TYPO = new Set(['phuong', 'phan', 'phang', 'phim', 'phat', 'phong']);

function dist(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}

// Gõ telex dư phím dấu ("nyaf" = này, "fngyaf" = ngày): bỏ phím dấu thừa ở đầu/cuối rồi so với vài từ hay gặp khi hỏi ngày.
const TELEX_WORDS = ['nay', 'ngay', 'nao', 'may', 'cuoi', 'tuan', 'mai'];
function fixTelex(t: string): string {
  if (t.length < 3 || t.length > 7 || !/^[a-z]+$/.test(t) || TELEX_WORDS.includes(t)) return t;
  const cands = [t];
  if (/[sfrxjz]$/.test(t)) cands.push(t.slice(0, -1));
  if (/^f/.test(t)) cands.push(t.slice(1));
  if (/^f.*[sfrxjz]$/.test(t)) cands.push(t.slice(1, -1));
  for (const c of cands.slice(1)) for (const w of TELEX_WORDS) if (c.length === w.length && dist(c, w) <= 1) return w;
  return t;
}

/** Trả về câu đã bỏ dấu, chữ thường, các từ lõi gõ sai được thay bằng từ đúng. */
export function fixTypos(text: string): string {
  return normalize(text).split(' ').map(fixTelex).map((t) => {
    if (t.length < 4 || !/^[a-z]+$/.test(t) || NOT_TYPO.has(t)) return t;
    for (const w of FUZZY) {
      if (t === w) return t;
      if (t[0] === w[0] && Math.abs(t.length - w.length) <= 2 && dist(t, w) <= (t.length >= 6 ? 2 : 1)) return w;
    }
    return t;
  }).join(' ');
}

// Chỉ những từ ĐẶC TRƯNG cho homestay. Bỏ các từ quá chung ("thu" trong "mùa thu", "an", "ban"=bạn, "can", "gia"...).
const DOMAIN = new Set(('phong homestay dat huy doi don booking tien ich nghi wifi bep bon tam dieu hoa giat check nhan khach nguoi dem ngay thang ' +
  'chu lien chinh sach coc tre cung nuoi sang xe oto bien gan nguyen thue update sua lich trong cap nhat hotline zalo sdt dia view tang giuong toilet wc ' +
  'nong lanh phu xac ma tra cuu tuan phuong tien pet vat').split(' '));

export const hasDomainWord = (fixed: string) => fixed.split(/[^a-z0-9]+/).some((t) => DOMAIN.has(t));

/** Câu không liên quan homestay: không có từ nào thuộc lĩnh vực, và không phải câu nối tiếp ngắn của cuộc trò chuyện đang nói về homestay. */
export function isOffTopic(fixed: string, prevInDomain: boolean): boolean {
  if (hasDomainWord(fixed)) return false;
  const words = fixed.split(/\s+/).filter(Boolean).length;
  if (prevInDomain && words <= 6) return false;
  return true;
}
