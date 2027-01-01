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
  [/\b(xem phim|chieu phim|coi phim|movie|movies)\b/g, 'may chieu'],
  [/\b(work desk|desk|workspace)\b/g, 'ban lam viec'],
  [/\b(cho (ngoi )?lam viec|ngoi lam viec|cho lam viec|lam viec (duoc|dc)|choi laptop)\b/g, 'ban lam viec'],
  [/\bcon cho\b/g, 'con phong'],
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
  [/\b(talk|speak|chat) (to|with) (someone|somebody|a person|anyone|a human|a real person|you guys)\b/g, 'gap chu nha'],
  [/\b(is there|are there|do you have|have you got|any) (any )?(phong)( available| free| left| vacant)?\b|\bphong (available|free|vacant|left)\b|\bvacanc(y|ies)\b/g, 'con phong trong'],
  [/\b(stop|forget it|forget about it|not anymore|no need)\b/g, 'huy'],
  [/\b(not working|doesn'?t work|isn'?t working|no hot water|no wifi)\b/g, 'bi hu'],
  [/\b(annoyed|angry|frustrated|disappointed)\b/g, 'khieu nai'],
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
  [/\b(giat say|may say(?! toc| ton)|giat do|giat ui)\b/g, 'may giat'],
  [/\b(nha ve sinh|toilet|wc)\b/g, 've sinh'],
  [/\b(do xe|gui xe|de xe|cho dau)\b/g, 'dau xe'],
  [/\b(xe hoi|xe \d{1,2} cho|o to)\b/g, 'oto'],
  [/\b(bao|thue|muon|o|dat|lay) (nguyen|ca|tron|het) (cai |ca |)(nha|can|homestay|cho)\b/g, '$1 nguyen can'],
  [/\b(bao ca nha|bao nha|ca nha|ca can)\b/g, 'nguyen can'],
  [/\b(ben (kia|khac)|noi khac|cho kia|homestay khac|khach san khac|tren mang|agoda|booking com|traveloka)\b/g, 'cho khac'],
  [/\b(mang (cho|meo)|cho meo|thu nuoi)\b/g, 'thu cung'],
  [/\b(sdt|so dt) (chu|cua chu|admin|homestay)/g, 'so dien thoai cua chu'],
  [/\bgap (admin|quan ly|nhan vien|ai do)\b/g, 'gap chu nha'],
  [/\b(noi chuyen|trao doi|lam viec|ket noi|noi may|chuyen may|gap) (truc tiep )?(voi |cho |toi )?(quan ly|ban quan ly|nguoi phu trach|le tan|chu nha|chu homestay|chu)\b/g, 'gap chu nha'],
  [/\b(lien lac|goi|goi dien) (voi |cho |toi )?chu( nha| homestay)?\b/g, 'lien he chu'],
  [/\b(buc (qua|lam|that|minh|thiet)|tuc (qua|lam|that)|ghe qua|chan (qua|lam) roi|qua te|te that)\b/g, 'khieu nai'],
  [/\b(khong|ko|k) (vao|chay|hoat dong|len|mo|bat|xai|su dung|ket noi) (duoc|dc)\b|\b(khong|ko) (chay|len|hoat dong|nong|lanh|mat)( gi| nua| luon)?$|\b(mat|cup) (dien|nuoc|mang)\b|\bnhieu (muoi|kien|gian|chuot)\b|\bco (gian|chuot|ran rep)\b|\bbi (ro|tac|nghet|chap)\b/g, 'bi hu'],
  [/\b(de sau|luc khac|bua khac|hom khac|(de )?(mai|bua sau|tuan sau) (tinh|tinh tiep|bao|noi)|(de )?tinh sau|ban (lai )?voi (chong|vo|ban|nha|gia dinh|bo me)|hoi (y |lai )?(chong|vo|ban|nha|gia dinh|bo me|ba xa|ong xa|nguoi yeu|nguoi nha|ca nha|may dua|tui no|team|nhom)( (a|anh|em|minh|toi|tui|chi|c|be))?( da| truoc| cai)?|bao (lai )?(e |em |cho em )?sau|roi bao (lai )?(e|em)|(de|cho) (a|anh|minh|toi|tui|chi|c|em) (tinh|tinh toan|tinh lai|can nhac|coi lai|xem lai)( lai)?( da| truoc)?|nhan (lai )?(e |em |cho em )?sau|nhan lai (e|em) sau)\b/g, 'de minh suy nghi'],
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
// Chủ đề chắc chắn lạc đề. Câu KHÔNG khớp danh sách này thì không bị chặn: để AI trả lời (có persona homestay) thay vì từ chối nhầm
// những câu đúng chủ đề mà luật chưa biết từ ("nấu mì được không", "dẫn mèo theo", "cho tôi nói chuyện với quản lý").
const OFF = /(thoi tiet|weather|nhiet do|du bao|phuong trinh|giai (giup|ho|bai|toan)|bang may\b|bang bao nhieu|\d\s*[+*^=]\s*\d|dao ham|tich phan|\bcode\b|lap trinh|python|javascript|\bhtml\b|\bsql\b|thuat toan|bai tho|lam tho|viet tho|\btho ve\b|poem|bai hat|loi bai|ke chuyen|truyen cuoi|chuyen cuoi|\bjoke\b|tong thong|chu tich nuoc|thu tuong|bau cu|chinh tri|chien tranh|bitcoin|crypto|\bcoin\b|chung khoan|co phieu|gia vang|ty gia|xo so|lo de|bong da|world cup|ty so|ca si|dien vien|\bphim\b|\bgame\b|bai tap|homework|luan van|tieu luan|dich (sang|giup|cau|doan)|translate|cong thuc (nau|lam)|recipe|ve may bay|chuyen bay|tau hoa|xe khach|quan an|nha hang|an gi ngon|mon ngon|dac san|quan nhau|bar nao)/;

/** Câu lạc đề: khớp một chủ đề chắc chắn ngoài homestay, và không có từ nào thuộc lĩnh vực homestay. */
// Từ chắc chắn nói về chỗ ở: có thì câu không lạc đề dù dính chủ đề trên ("gần homestay có quán ăn nào", "thời tiết có ảnh hưởng đặt phòng")
const STAY = /\b(phong|homestay|here|dat phong|check ?in|check ?out|nhan phong|tra phong|coc|huy|bep|wifi|gan (day|do|homestay|nha|cho)|o day|o do|ben em|chu nha)\b/;

/** Câu lạc đề: khớp một chủ đề chắc chắn ngoài homestay và không nhắc gì tới chỗ ở. */
export function isOffTopic(fixed: string, _prevInDomain = false): boolean {
  return OFF.test(fixed) && !STAY.test(fixed);
}
