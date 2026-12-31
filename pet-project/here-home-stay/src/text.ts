import { normalize } from './util.js';

/**
 * Sửa lỗi gõ nhẹ và nhận biết câu có liên quan homestay hay không. Chỉ dùng quy tắc, không gọi AI.
 * Mục tiêu: "phonhf", "phìnhg", "phòngm" vẫn được hiểu là "phòng"; câu thời tiết/toán/thơ không đi vào AI.
 */

// Từ lõi cho phép sửa lỗi gõ (≥ 4 chữ để ít nhầm). Bỏ qua các từ thật gần giống: "phường", "phan"...
const FUZZY = ['phong', 'homestay', 'booking'];
const NOT_TYPO = new Set(['phuong', 'phan', 'phang', 'phim', 'phat', 'phong', 'phone', 'phones', 'photo', 'photos']);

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

/**
 * Chuẩn hoá cách nói: đưa từ đồng nghĩa, tiếng Anh, tiếng lóng về MỘT dạng chuẩn để các luật phía sau chỉ cần nhận dạng chuẩn.
 * Ví dụ "how much", "mấy tiền", "bao nhiu" → "gia phong bao nhieu"; "kitchen", "nấu ăn" → "bep"; "parking", "gửi xe" → "dau xe".
 * Thêm cách nói mới thì thêm vào bảng này, KHÔNG rải regex khắp nơi. Chạy trên chữ đã bỏ dấu.
 */
const CANON: [RegExp, string][] = [
  // tiếng Anh
  [/\b(how much|prices?|pricing|cost|rates?)\b/g, 'gia phong bao nhieu'],
  [/\b(per night|a night|one night)\b/g, '1 dem'],
  [/\brooms?\b/g, 'phong'],
  [/\b(kitchen|cook|cooking)\b/g, 'bep'],
  [/\bprojector\b/g, 'may chieu'],
  [/\b(work desk|desk|workspace)\b/g, 'ban lam viec'],
  [/\bprivate (bathroom|toilet|wc)\b/g, 've sinh rieng'],
  [/\b(shared|common) (bathroom|toilet|wc)\b/g, 've sinh chung'],
  [/\b(bathroom|toilet|restroom|wc)\b/g, 've sinh'],
  [/\b(washing machine|laundry|dryer)\b/g, 'may giat'],
  [/\b(car park|parking|park)\b/g, 'dau xe'],
  [/\bcars?\b/g, 'oto'],
  [/\b(pet friendly|pets?|dogs?|cats?)\b/g, 'thu cung'],
  [/\bdeposit\b/g, 'dat coc'],
  [/\b(whole house|entire house|whole place|entire place)\b/g, 'nguyen can'],
  [/\b(reserve|reservation)\b/g, 'dat phong'],
  [/\bbook\b/g, 'dat phong'],
  [/\b(real person|human|staff|owner|admin|manager|host)\b/g, 'gap chu nha'],
  [/\b(phone number|contact number)\b/g, 'so dien thoai cua chu'],
  [/\b(never ?mind|cancel)\b/g, 'huy'],
  [/\bno thanks?( you)?\b/g, 'khong'],
  [/\b(complain|complaint)\b/g, 'khieu nai'],
  [/\bdirty\b/g, 'khong sach'],
  [/\bbroken\b/g, 'bi hu'],
  // tiếng Việt: từ đồng nghĩa, viết tắt, lóng
  [/\b(bang gia|gia ca)\b/g, 'gia phong bao nhieu'],
  [/^gia\b(?! (phong|dinh|vang|ve|xang|dau|do|bitcoin|usd|coin|chung khoan|vang|thit|rau))/g, 'gia phong'],
  [/\b(giu|dat) (\d+ |mot )?phong\b/g, 'dat phong'],
  [/\bso (cua )?chu( nha| homestay)?\b/g, 'so dien thoai cua chu'],
  [/\b(bao nhiu|bnhieu|may tien|bao nhieu tien|nhieu tien)\b/g, 'bao nhieu'],
  [/\b(nau an|tu nau|nau nuong|cho nau)\b/g, 'bep'],
  [/\b(giat say|may say|giat do|giat ui)\b/g, 'may giat'],
  [/\b(nha ve sinh|toilet|wc)\b/g, 've sinh'],
  [/\b(do xe|gui xe|de xe|cho dau)\b/g, 'dau xe'],
  [/\b(xe hoi|xe \d{1,2} cho|o to)\b/g, 'oto'],
  [/\b(bao ca nha|bao nha|ca nha|ca can)\b/g, 'nguyen can'],
  [/\b(mang (cho|meo)|cho meo|thu nuoi)\b/g, 'thu cung'],
  [/\b(sdt|so dt) (chu|cua chu|admin|homestay)/g, 'so dien thoai cua chu'],
  [/\bgap (admin|quan ly|nhan vien|ai do)\b/g, 'gap chu nha'],
  [/\b(de sau|luc khac|bua khac|hom khac|ban (lai )?voi (chong|vo|ban|nha|gia dinh)|hoi y (chong|vo))\b/g, 'de minh suy nghi'],
  [/\b(khong|ko|k) can nua\b/g, 'khong dat nua'],
  [/\b(ban qua|do qua|bui qua|hoi qua|mui hoi|hoi thoi)\b/g, 'khong sach'],
  [/\b(hong roi|bi hong|hu roi)\b/g, 'bi hu'],
];
export const canon = (n: string) => CANON.reduce((s, [re, to]) => s.replace(re, to), n).replace(/\s+/g, ' ').trim();

/** Trả về câu đã bỏ dấu, chữ thường, các từ lõi gõ sai được thay bằng từ đúng, cách nói đồng nghĩa đưa về dạng chuẩn. */
export function fixTypos(text: string): string {
  return canon(fixWords(text));
}
function fixWords(text: string): string {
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
