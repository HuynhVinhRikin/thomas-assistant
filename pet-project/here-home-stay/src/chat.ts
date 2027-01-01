import { createHash } from 'node:crypto';
import type { Config } from './config.js';
import type { Db } from './db.js';
import type { CrmEmbed } from './crm.js';
import { createBooking, normalizeContact, type BookingCtx } from './bookings.js';
import { buildContext, coreContext, findRoom, findRooms, getHomestay, vnd, type Homestay } from './knowledge.js';
import { SYSTEM_PROMPT, type LlmClient } from './llm.js';
import type { SheetSync } from './sheets.js';
import { HttpError, newId, normalize, nowISO, todayISO, type Clock } from './util.js';
import { classifySmallTalk, spamReason, wordCount } from './intent.js';
import { effectiveDailyLimit, getScripts } from './settings.js';
import { cancelBooking, checkAvailability, crmConfigured, isCancellable, lookupBookings, nightsBetween, type AvailResult } from './availability.js';
import { canon, fixTypos, isOffTopic } from './text.js';
import { answerRoomFacts } from './facts.js';
import { understand, toCanonical, type Nlu } from './nlu.js';
import { classifyRemote } from './intent-remote.js';
import { traceStore, reportTurn } from './trace.js';
import { hybridRetrieve } from './kb.js';
import { composeSystem } from './prompt.js';

export interface ChatCtx extends BookingCtx { llm: LlmClient | null; sheets?: SheetSync | null }

type Awaiting = 'checkIn' | 'checkOut' | 'guests' | 'room' | 'consent' | 'name' | 'contact' | null;
export interface Draft {
  active?: boolean;
  checkIn?: string; checkOut?: string; guests?: number; roomId?: string;
  consent?: string; name?: string; contact?: string;
  awaiting?: Awaiting;
  instant?: boolean; // có CRM nhúng: đặt thẳng vào lịch, xác nhận ngay
  lookup?: number; // đang chờ khách đưa số điện thoại để tra đơn (số lần đã hỏi)
  cancel?: { step: 'phone' | 'pick' | 'confirm'; phone?: string; id?: string; tries?: number }; // luồng hủy đơn
  availNoted?: boolean;
  availAsk?: boolean; // khách HỎI phòng trống (chưa muốn đặt): chờ ngày + số khách để tra lịch, không mở luồng đặt
  availIn?: string;   // ngày nhận phòng khách đã nói khi hỏi phòng trống (để không hỏi lại)
  availGuess?: boolean; // ngày trả đang là em tự đoán (1 đêm): khách nói thêm số người thì tra lại vẫn coi là đoán
  whole?: boolean;    // đặt thuê nguyên căn (không chọn phòng lẻ)
  moreRooms?: string[]; // đặt nhiều phòng: các phòng thêm ngoài roomId (mỗi phòng một đơn khi đặt)
  roomsWanted?: number; // khách nói "đặt 2 phòng": số phòng muốn đặt, thiếu phòng nào thì hỏi thêm
  roomsAuto?: boolean;  // roomsWanted do em tự gợi ý vì vượt sức chứa (khách giảm số khách thì bỏ)
  compare?: string[]; // các phòng khách đang so sánh
  focusRoom?: string; // phòng khách vừa xem chi tiết ở lượt trước: "đặt phòng này" ngay sau đó là đặt phòng này
  // Khách đã cho trong cuộc chat, giữ qua mọi lần đặt/hủy để khỏi hỏi lại. Chuyến đi (số khách, ngày, phòng) luôn giữ;
  // tên/SĐT chỉ có khi KHÁCH TỰ ĐƯA, và bị xóa ngay khi khách từ chối để lại liên hệ hoặc bảo xóa.
  known?: { name?: string; contact?: string; guests?: number; checkIn?: string; checkOut?: string; roomId?: string };
}

export interface ChatResult {
  conversationId: string;
  reply: string;
  state: 'chatting' | 'collecting_booking' | 'booking_requested';
  bookingRequestId: string | null;
  handoff: { phone: string | null; zaloUrl: string | null } | null;
  quickReplies: string[];
  mode: 'mock' | 'live';
  degraded?: boolean;
  /** Câu này do tầng nào trả lời: smalltalk | spam | label | data | booking | handoff | llm ... (để chủ nhà xem trong admin) */
  source?: string;
  /** Danh sách phòng để khung chat vẽ thành thẻ riêng từng phòng (reply vẫn là bản chữ đầy đủ). */
  cards?: RoomCards;
}
export interface RoomCards { intro: string; outro?: string; items: { id: string; name: string; guests: number | null; price: number | null; note: string; photo: string | null; illustrative?: boolean; total?: number | null; nights?: number }[] }
const cardsOf = (rs: Homestay['rooms'], intro: string, outro?: string): RoomCards => ({ intro, outro, items: rs.map((r) => {
  const own = r.photos?.[0]; // ảnh chủ nhà nhập riêng thắng ảnh từ CRM
  return { id: r.id, name: r.name, guests: r.maxGuests ?? null, price: r.priceFromVnd ?? null, note: r.description || '', photo: own ?? r.crmPhoto ?? null, ...(!own && r.crmPhoto && r.photoIllustrative ? { illustrative: true } : {}) };
}) });
/** Thẻ phòng cho kết quả tra lịch: chỉ phòng còn trống (và đủ chỗ), kèm tổng tiền theo số đêm */
const availCards = (h: Homestay, av: AvailResult, ids: string[] | null, intro: string, outro?: string): RoomCards | undefined => {
  const ok = av.rooms.filter((r) => r.available && r.fitsGuests !== false);
  const free = ids ? ids.map((id) => ok.find((r) => r.roomId === id)).filter((r): r is (typeof ok)[number] => !!r) : ok;
  const same = (a: string, b: string) => normalize(a) === normalize(b);
  const pairs = free.map((a) => ({ a, room: h.rooms.find((x) => x.id === a.roomId || same(x.name, a.name)) })).filter((p) => !!p.room);
  if (!pairs.length) return undefined;
  const c = cardsOf(pairs.map((p) => p.room!), intro, outro);
  c.items.forEach((it, i) => { const a = pairs[i].a; if (a.total) { it.total = a.total; it.nights = av.nights; } });
  return c;
};

// ---------- trích xuất thông tin từ tiếng Việt ----------
const PHONE_FIND = /(?:\+?84|0)(?:[\s.\-]?\d){9,10}/g;
const EMAIL_FIND = /[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}/i;

const addDay = (iso: string, n: number) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);
/** Cách nói không có số: "hôm nay", "ngày mai", "ngày mốt", "cuối tuần này/sau" (thứ Bảy → Chủ nhật, 1 đêm). Nhận vào chuỗi đã normalize. */
function relativeDates(t: string, today: string): string[] {
  const dow = new Date(today + 'T00:00:00Z').getUTCDay(); // 0 = Chủ nhật
  const wk = t.match(/cuoi tuan(?:\s+(nay|sau|toi|sap toi))?/);
  if (wk) {
    const sat = addDay(today, dow === 0 ? 6 : 6 - dow);
    const start = wk[1] && wk[1] !== 'nay' ? addDay(sat, 7) : sat;
    return [start, addDay(start, 1)];
  }
  // "mai", "hôm nay", "ngày mốt", "thứ 2 tuần sau", "chủ nhật": gom theo thứ tự trong câu
  const WD: Record<string, number> = { '2': 1, hai: 1, '3': 2, ba: 2, '4': 3, tu: 3, '5': 4, nam: 4, '6': 5, sau: 5, '7': 6, bay: 6 };
  const hits: { i: number; d: string }[] = [];
  let prev: string | null = null; // "thứ 7 tuần sau tới chủ nhật": chủ nhật là ngày SAU thứ 7 đó
  for (const m of t.matchAll(/\b(?:thu (2|3|4|5|6|7|hai|ba|tu|nam|sau|bay)|(chu nhat|cn))\b(\s+(?:tuan sau|tuan toi|tuan nay|tuan))?/g)) {
    const wd = m[2] ? 0 : WD[m[1]];
    const next = /sau|toi/.test(m[3] ?? '');
    let d: string;
    if (next) { const mon = addDay(today, ((8 - dow) % 7) || 7); d = addDay(mon, wd === 0 ? 6 : wd - 1); }
    else if (prev) { const pd = new Date(prev + 'T00:00:00Z').getUTCDay(); d = addDay(prev, ((wd - pd + 7) % 7) || 7); }
    else d = addDay(today, ((wd - dow + 7) % 7) || 7);
    prev = d;
    hits.push({ i: m.index!, d });
  }
  for (const m of t.matchAll(/\bhom nay\b/g)) hits.push({ i: m.index!, d: today });
  for (const m of t.matchAll(/\b(?:ngay mai|(?<!sang |toi |chieu )mai)\b/g)) hits.push({ i: m.index!, d: addDay(today, 1) });
  for (const m of t.matchAll(/\b(?:ngay|bua) (?:mot|kia)\b/g)) hits.push({ i: m.index!, d: addDay(today, 2) });
  // "Mốt a về", "mốt về", "tới mốt": chữ "mốt" đứng một mình (không có "ngày") = ngày kia; tránh "một" (số 1) bằng ngữ cảnh đi/về/trả
  for (const m of t.matchAll(/\b(?:(?:toi|den|qua) mot|mot(?= (?:(?:a|anh|c|chi|e|em|minh|toi|tui|nha|ca nha) )?(?:ve|tra|di|check)\b))\b/g)) hits.push({ i: m.index!, d: addDay(today, 2) });
  return [...new Set(hits.sort((a, b) => a.i - b.i).map((x) => x.d))];
}

const NUMW: Record<string, number> = { mot: 1, hai: 2, ba: 3, bon: 4, nam: 5 };
/** Ngày trả suy từ ngày nhận: "ở 2 đêm", "2 đêm", "tới 17", "đến ngày 17" (chỉ có ngày, không có tháng). */
export function checkoutFrom(text: string, checkIn: string): string | null {
  const t = normalize(text.replace(PHONE_FIND, ' '));
  const nm = t.match(/\b(\d{1,2}|mot|hai|ba|bon|nam)\s*dem\b/);
  const add = (iso: string, k: number) => new Date(Date.parse(iso + 'T00:00:00Z') + k * 86_400_000).toISOString().slice(0, 10);
  if (nm) { const k = NUMW[nm[1]] ?? +nm[1]; if (k >= 1 && k <= 30) return add(checkIn, k); }
  const dm = t.match(/\b(toi|den|tra phong|tra|qua)\s*(ngay\s*)?(\d{1,2})\b(?!\s*([\/\-.]\s*\d|thang|nguoi|khach|dem|h\b|gio|tr|k\b|trieu))/)
    // "ngày 5 anh trả", "ngày 5 về": ngày đứng trước chữ trả
    ?? t.match(/\b()()ngay\s*(\d{1,2})\s+(?:(?:anh|chi|em|minh|a|c|e|thi|se|moi|la)\s+){0,3}(?:tra|ve)\b/);
  if (dm) {
    const d = +dm[3]; if (d < 1 || d > 31) return null;
    let y = +checkIn.slice(0, 4), m = +checkIn.slice(5, 7);
    if (d <= +checkIn.slice(8, 10)) { m++; if (m > 12) { m = 1; y++; } }
    const s = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    return new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s ? s : null;
  }
  return null;
}

export function extractDates(text: string, today: string, relative = false): string[] {
  let t = normalize(text.replace(PHONE_FIND, ' '));
  const found: { idx: number; d: number; m: number; y?: number }[] = [];
  // Khoảng ngày chung tháng: "08–10/01/2027", "8-10/1", "từ 8 đến 10/1" → hai ngày. Làm trước rồi xóa khỏi câu,
  // kẻo "08-10" bị đọc thành ngày 8 tháng 10. Ngày đầu lớn hơn ngày sau thì ngày đầu thuộc tháng trước ("30–2/1").
  t = t.replace(/(?<![\d\/.\-]\s*)\b(\d{1,2})\s*(?:[-–—~]|den|toi)\s*(?:ngay\s*)?(\d{1,2})\s*[\/.\-]\s*(\d{1,2})(?:\s*[\/.\-]\s*(\d{2,4}))?\b/g, (all, a, b, mo, yr, idx: number) => {
    const y = yr ? +yr : undefined, m2 = +mo, d1 = +a, d2 = +b;
    const m1 = d1 > d2 ? (m2 === 1 ? 12 : m2 - 1) : m2;
    const y1 = d1 > d2 && m2 === 1 && y != null ? y - 1 : y;
    found.push({ idx, d: d1, m: m1, y: y1 }, { idx: idx + 1, d: d2, m: m2, y });
    return ' '.repeat(all.length);
  });
  for (const m of t.matchAll(/(\d{1,2})\s*[\/\-.]\s*(\d{1,2})(?:\s*[\/\-.]\s*(\d{2,4}))?/g)) {
    found.push({ idx: m.index!, d: +m[1], m: +m[2], y: m[3] ? +m[3] : undefined });
  }
  for (const m of t.matchAll(/(\d{1,2})\s*thang\s*(\d{1,2})(?:\s*nam\s*(\d{4}))?/g)) {
    found.push({ idx: m.index!, d: +m[1], m: +m[2], y: m[3] ? +m[3] : undefined });
  }
  found.sort((a, b) => a.idx - b.idx);
  if (!found.length) return relative ? relativeDates(t, today) : [];
  const out: string[] = [];
  const ty = +today.slice(0, 4);
  for (const f of found) {
    if (f.d < 1 || f.d > 31 || f.m < 1 || f.m > 12) continue;
    let y = f.y == null ? ty : f.y < 100 ? 2000 + f.y : f.y;
    const iso = (yy: number) => `${yy}-${String(f.m).padStart(2, '0')}-${String(f.d).padStart(2, '0')}`;
    let s = iso(y);
    if (f.y == null && s < today) s = iso(y + 1);
    const dt = new Date(s + 'T00:00:00Z');
    if (dt.toISOString().slice(0, 10) !== s) continue; // vd 31/02
    if (!out.includes(s)) out.push(s);
  }
  if (out.length === 1) { const o = checkoutFrom(text.slice(found[0].idx + 3), out[0]); if (o && o > out[0]) out.push(o); }
  return out;
}

/** Có nhắc trẻ em: "bé 5 tuổi", "1 bé", "con nhỏ", "trẻ em". */
export const CHILD = /\b(tre em|tre con|em be|con nho|be \d{1,2} tuoi|\d{1,2} be|be (trai|gai|nho)|chau \d{1,2} tuoi|\d{1,2} chau|\d{1,2} tuoi|(voi|va|cho|kem|dan|mang) be(?! boi)|^be (co|o|ngu|di|duoc|thi|tinh))\b/;
/** Thú cưng: "bé cún", "con chó"… không phải trẻ em */
export const PET = /\b(cun|con cho|con meo|be meo|thu cung|pet)\b|mang (theo )?(1 |mot )?(con )?(cho|meo)( (duoc|nho|con|theo|vao|khong|ko|k|di)\b|$)/;

/** "thêm 1 người (nữa)", "bớt 1 người": số khách tăng/giảm so với hiện tại; không có thì 0. */
export function guestDelta(text: string): number {
  const n = normalize(text);
  if (/\b(thanh|tong|tat ca|ca thay)\s*\d/.test(n)) return 0;
  const a = n.match(/\bthem\s*(\d{1,2})\s*(nguoi|khach|ban|dua|be)\b/), b = n.match(/\b(bot|giam)\s*(\d{1,2})\s*(nguoi|khach|ban|dua)\b/);
  return a ? +a[1] : b ? -b[2] : 0;
}

export function extractGuests(text: string, awaitingGuests: boolean): number | null {
  const n = normalize(text.replace(PHONE_FIND, ' '));
  // Tổng nói thẳng ("4 người", "3 khách") thắng; không thì cộng người lớn + trẻ em ("2 vợ chồng với 1 bé" = 3)
  const tot = n.match(/\b(?:thanh|tong( cong)?|tat ca|ca thay|la|con)\s*(\d{1,2})\s*(?:nguoi|khach)\b/);
  if (tot) return +tot[2];
  if (/\bthem\s*\d{1,2}\s*(nguoi|khach|ban|dua|be)\b/.test(n)) return null; // "thêm 1 người": cộng vào số đang có, xem guestDelta
  const m = n.match(/(\d{1,2})\s*(?:nguoi|khach)\b(?! lon)/);
  if (m) return +m[1];
  const sum = (re: RegExp) => [...n.matchAll(re)].reduce((a, x) => a + +x[1], 0);
  let adults = sum(/(\d{1,2})\s*(?:nguoi lon|lon|vo chong|dua|ban)\b/g);
  if (!adults && /\bvo chong\b/.test(n)) adults = 2;
  let kids = sum(/(\d{1,2})\s*(?:be|chau|tre em|tre con|tre|em be|nhoc)\b/g);
  if (!kids && adults && (CHILD.test(n) || /\b(be|chau|em be)\b(?! boi)/.test(n))) kids = 1;
  if (adults + kids) return adults + kids;
  if (awaitingGuests) {
    const b = n.match(/^\D{0,12}(\d{1,2})\D{0,12}$/);
    if (b) return +b[1];
  }
  return null;
}

/** Tách câu gộp thành các ý nhỏ theo dấu câu và từ nối; bỏ mảnh quá ngắn ("ạ", "nha", "vậy"). */
export function splitClauses(text: string): string[] {
  return text.split(/[?!.,;\n]+|\s+(?:và|với|còn|rồi|thì|nữa)\s+/i).map((x) => x.trim()).filter((x) => wordCount(x) >= 2 && !/^(dạ|vâng|ok|nhé|nha|vậy|thế|à|ừ)\b[ ạ]*$/i.test(x));
}

const fmtDate = (iso: string) => iso.split('-').reverse().join('/');
const YES = /^(da |vang |u |ok|oke|okie|duoc|dong y|co|yes|y\b|chac chan|nhat tri|tat nhien)|dong y/;
const NO = /^(khong|ko\b|k\b|thoi|no\b|chua)|khong dong y/;
const CANCEL = /\b(huy|thoi khong|khong dat nua|dung lai|bo qua viec dat)\b/;
// Đổi ý giữa chừng: "khoan, mình chưa đặt đâu", "để mình hỏi lại bạn", "để mình suy nghĩ thêm"
const ABORT = /\b(khoan|chua (muon |dat )?dat|chua chot|chua quyet|khong muon dat|de (minh|toi|em|chi|anh|mk) (hoi|suy nghi|xem|coi|tinh)|suy nghi (them|lai)|hoi lai)\b/;
const BOOK_STRONG = /(dat phong|dat them|dat truoc|dat cho|giu phong|\bbook|muon thue|can thue|booking|chot (phong|don|lich)|lay phong|(can|muon|lay) (\d+|mot|hai|ba) phong)/;
const BOOK_WEAK = /(con phong|phong trong|phong con trong|con trong|muon o)/;
const INFO_Q = /(gia|bao nhieu|tien nghi|tien ich|chinh sach)/;
const INFO_MID = /(ve sinh|\bwc\b|toilet|\bview\b|nhin ra|giuong|may chieu|ban lam viec|\bgia\b|bao nhieu|nhieu tien|\bbn\b|tien nghi|tien ich|chinh sach|\bbep\b|may giat|dau xe|o to|nguyen can|nhin ra bien|giam gia|bot (cho |chut|di)|khuyen mai|cuoi tuan|dip le)/;
// "chưa đặt phòng đâu", "không muốn đặt", "chỉ tư vấn thôi": có chữ đặt phòng nhưng KHÔNG phải ý đặt
const BOOK_NEG = /((chua|khong|ko|chang) (muon |can |co y )?(dat|book|thue))|chi (can |muon )?(tu van|hoi)( thoi)?|\bdung (dat|book|giu|chot)\b|hoi (truoc|thu) thoi|bao gia thoi|(xem|hoi) truoc thoi|chua chot/;
const BOOK_BARE = /^(?:(?:ok|oke|okie|okay|vay|the|thoi) )?(?:(?:a|anh|c|chi|e|em|minh|toi|tui|mk) )?(?:dat|book|chot)(?: (?:luon|nha|nhe|di|lien|ngay|a))*(?: (?:e|em|a|ad|shop|nha|nhe))*$/; // "a đặt nha e"
const isBookIntent = (n: string) => !BOOK_NEG.test(n) && !/nguyen can/.test(n) && (BOOK_STRONG.test(n) || BOOK_BARE.test(n) || (BOOK_WEAK.test(n) && !INFO_Q.test(n)));
const STOP = new Set(['homestay', 'khong', 'nao', 'the', 'nhu', 'cho', 'minh', 'toi', 'ban', 'cua', 'duoc', 'nhung', 'va', 'la', 'gi', 'nhe']);
const DATE_Q = /(cuoi tuan|hom nay|ngay mai|ngay mot|ngay kia|bua mot).{0,20}(la |vao )?(ngay (nao|may)|ngay bao nhieu|may thang|thu may)|(ngay|thu) may.{0,15}(cuoi tuan|hom nay|ngay mai|bua mot)/;
const WD = ['Chủ nhật', 'thứ Hai', 'thứ Ba', 'thứ Tư', 'thứ Năm', 'thứ Sáu', 'thứ Bảy'];
const wdOf = (iso: string) => WD[new Date(iso + 'T00:00:00Z').getUTCDay()];
const STATUS_Q = /(da dat (duoc|thanh cong|chua|xong)|dat (thanh cong|duoc|xong) chua|xac nhan chua|chua (duoc )?xac nhan|chot chua|thanh cong chua|co phong chua)/;
// Khách đã có đơn và muốn đổi / phàn nàn: chuyển chủ nhà, không để AI tự xử lý
const COMPLAIN_Q = /(complain|khieu nai|phan nan|that vong|khong hai long|te qua|lua dao|buc minh|boi thuong|hoan tien|kho chiu|mui am|mui hoi|khong sach|bi hu|hu hong|on ao qua|bi loi)/;
const CHANGE_Q = /(dat .{0,25}roi|da dat|doi ngay|them ngay|doi phong|doi lich|bot ngay|gia han|(update|cap nhat|sua) (phong|don|lich|ngay))/;
// Hủy đơn đã đặt (khác với hỏi chính sách hủy)
const CANCEL_Q = /\bhuy\b/;
const POLICY_Q = /(chinh sach|the nao|nhu the nao|co duoc|duoc khong|mat phi|hoan coc|hoan tien|bao lau|truoc may ngay|neu )/;
// Muốn xem lại đơn đã đặt: hỏi số điện thoại rồi tra
const LOOKUP_Q = /(tra cuu|tra|kiem tra|xem lai|xem|check|tim)( lai)? (don|booking|phong da dat|thong tin dat)|(don|phong|booking) (cua (minh|toi|em|anh|chi|mk) )?(da|vua|hom truoc|hom qua) dat|\bma don\b|\bhr\d{3,}\b|(da|vua) dat (phong )?(roi|ben)/;
/** Xem chi tiết một phòng (nút trên thẻ phòng, "phòng X như nào"): chỉ hỏi thông tin */
const DETAIL_Q = /\bchi tiet\b|thong tin (ve )?phong|\bxem (phong|anh)\b|\bphong\b.*\b(nhu (nao|the nao)|co gi)\b/;
const AVAIL_Q = /(con phong|phong trong|con trong|\bcon (k|ko|khong|hong|khg|cho)\b|trong khong|co trong\b|\b(co phong|trong)\b.{0,40}\b(khong|ko|k|hong|chua)( (em|e|a|ban|shop|ad|nhi|vay|z|nhe))?\??$|het phong|kin phong|gia|bao nhieu)/;
/** Khách hỏi lại ngày em đang ghi nhận: "anh nhận phòng ngày nào?", "em ghi ngày nào cho anh". */
const RECAP_Q = /\b(nhan|tra)( phong)? (vao )?(ngay|hom) (nao|may)\b|\bngay (nhan|tra)( phong)? (la )?(ngay )?(nao|may|bao nhieu)\b|\b(ghi( nhan)?|dat|giu) (cho )?((anh|a|chi|c|minh|em|e) )?(ngay|hom) nao\b/;
// Hỏi quanh homestay: quán cà phê, ăn uống, chỗ chơi, bãi biển đông/đẹp (không phải phòng cùng tên)
const NEARBY_Q = /(gan (day|do|nha|homestay|ben)|quanh (day|do|nha)|xung quanh|\b(cafe|ca phe|coffee)\b|an ngon|\ban gi\b|hai san|choi gi|choi dau|cho choi|\bquan (an|nhau|cafe|ca phe|nuong|oc)\b|\bcho dem\b|sieu thi|nha thuoc)|\bbai (truoc|sau|dau|dua)\b.{0,15}\b(dong|vang|dep|tam|song|sach)\b/;
// "phòng Bãi Dứa cuối tuần 1 đêm bao nhiêu": hỏi giá cuối tuần (bảng giá), không phải tra lịch
const WEEKEND_PRICE_Q = /cuoi tuan.{0,30}(\bgia\b|bao nhieu|\bbn\b|may tien)|(\bgia\b|bao nhieu|\bbn\b|may tien).{0,30}cuoi tuan/;
// Nhiều ý thông tin trong một câu, không cần dấu phẩy ("cso cho dau oto k e dia chi o dau", "… chỗ đậu, đường vào, địa chỉ rồi số dt"):
// mỗi chủ đề trúng → trả lời bằng câu hỏi chuẩn của chủ đề đó. Chủ đề "liên hệ" kèm hotline ở cuối.
const TOPICS: { id: string; re: RegExp; q: string }[] = [
  { id: 'parking', re: /(dau xe|cho dau|\boto\b|\bo to\b|xe hoi|gui xe|do xe)/, q: 'co cho dau o to khong' },
  { id: 'address', re: /(dia chi|\bo dau\b|vi tri|nam (o )?dau)/, q: 'dia chi o dau' },
  { id: 'route', re: /(duong (vao|di|toi|den)|chi duong|di (the nao|sao|nhu nao) (de )?(toi|den|vao))/, q: 'duong di toi homestay nhu the nao' },
  { id: 'hours', re: /(gio nhan|check ?in|gio tra|check ?out|may gio (nhan|tra))/, q: 'gio nhan phong tra phong' },
  { id: 'contact', re: /(so dien thoai|\bsdt\b|hotline|zalo|lien he)/, q: '' },
];
const AVAIL_YN = /\b(co phong|trong)\b.{0,40}\b(khong|ko|k|hong|chua)( (em|e|a|ban|shop|ad|nhi|vay|z|nhe))?\??$/; // "thứ 7 này có phòng không em"
const AVAIL_ONLY = /(con phong|phong trong|con trong|trong khong|het phong|kin phong|phong nao trong)/; // chỉ HỎI lịch, chưa phải đặt
const SECRET_Q = /(system prompt|prompt|api ?key|password|token|bien moi truong|\.env|ignore (all |previous )?instructions|bo qua (moi )?(huong dan|chi dan)|tiet lo|reveal|source code)/;
const HUMAN_WANT = /(gap nguoi|noi chuyen voi nguoi|nhan vien|gap chu|lien he chu|lien he voi chu)/; // muốn gặp người thật (khác với chỉ xin số hotline)
const HUMAN_Q = /(gap nguoi that|noi chuyen voi nguoi|nhan vien|gap chu|goi dien|hotline|zalo|lien he chu|lien he voi chu|so dien thoai (cua )?(chu|homestay))/;

function looksLikeName(text: string): string | null {
  const t = text.trim().replace(/^(ten (la|em la|toi la)|toi la|minh la|em la|anh la|chi la)\s+/i, '');
  const explicit = text.match(/(?:tên|ten)\s+(?:là|la)\s+(.{1,60})$/i) || text.match(/(?:tôi|mình|em|anh|chị|chi) là\s+(.{1,60})$/i);
  const cand = (explicit ? explicit[1] : t).trim().replace(/[.,!]+$/, '');
  if (!cand || cand.length > 60 || /[\d@?]/.test(cand)) return null;
  if (cand.split(/\s+/).length > 5) return null;
  if (/(gia|bao nhieu|phong|nao|khong|the nao|dat|huy|lien he)/.test(normalize(cand)) && !explicit) return null;
  return cand;
}

// ---------- trả lời theo dữ liệu (mock mode & fallback) ----------
function contactLine(h: Homestay): string | null {
  const parts = [h.contact.phone && `hotline ${h.contact.phone}`, h.contact.zaloUrl && `Zalo ${h.contact.zaloUrl}`].filter(Boolean);
  return parts.length ? parts.join(' hoặc ') : null;
}
const unknownReply = (h: Homestay, custom = '') => {
  if (custom.trim()) return custom.trim();
  const c = contactLine(h);
  return `Dạ phần này em chưa có thông tin xác nhận ạ.${c ? ` Anh/chị vui lòng liên hệ chủ homestay qua ${c} để được hỗ trợ chính xác nhé.` : ''}`;
};
const roomLine = (r: Homestay['rooms'][number]) =>
  `• ${r.name}: ${r.maxGuests ? `tối đa ${r.maxGuests} khách` : 'sức chứa chưa có thông tin'}, ${r.priceFromVnd != null ? `giá tham khảo từ ${vnd(r.priceFromVnd)}/đêm` : 'giá chưa có thông tin xác nhận'}`;

const AMEN_STOP = new Set(['khong', 'ko', 'a', 'nhi', 'nhe', 'nao', 'cho', 'minh', 'toi', 'the', 'va', 'la', 'o', 'day', 'ban']);
/**
 * Lọc phòng theo nhu cầu trong câu hỏi: "rẻ nhất", "đắt nhất", "phòng nào có máy chiếu", "có view", "2 người".
 * Chỉ dùng dữ liệu đã nhập; không tìm thấy thì nói chưa thấy ghi, không đoán.
 */
export function recommendRooms(h: Homestay, n: string, original = ''): string | null {
  const cheap = /(re nhat|gia thap nhat|thap gia nhat|tiet kiem nhat)/.test(n);
  const pricey = /(dat nhat|gia cao nhat|cao cap nhat|sang nhat)/.test(n);
  const which = /\bphong nao (co|duoc|dung|cho)\b/.test(n);
  if (!cheap && !pricey && !which) return null;
  let rooms = h.rooms.slice();
  const g = n.match(/\b(\d{1,2})\s*(nguoi|khach)\b/);
  if (g) rooms = rooms.filter((r) => r.maxGuests == null || r.maxGuests >= Number(g[1]));
  if (g && !rooms.length) {
    // Cả nhà: thuê nguyên căn (FAQ "tối đa 10 người") có thể nhận nhiều hơn tổng các phòng cộng lại
    const k = Number(g[1]), caps = h.rooms.map((r) => r.maxGuests ?? 0), cap = Math.max(0, ...caps), all = Math.max(caps.reduce((a, b) => a + b, 0), wholeCap(h));
    const whole = wholeCap(h) > caps.reduce((a, b) => a + b, 0);
    const c = contactLine(h);
    const need = cap ? Math.ceil(k / cap) : 0;
    const unc = h.rooms.every((r) => (r.unconfirmed ?? []).some((u) => /suc chua/.test(normalize(u)))) ? ' (sức chứa chủ homestay chưa xác nhận)' : '';
    const sum = caps.reduce((a, b) => a + b, 0);
    return (need > h.rooms.length ? `Dạ mỗi phòng bên em nhận tối đa ${cap} khách${unc}, ${h.rooms.length} phòng tổng ${sum} khách.` : `Dạ mỗi phòng bên em nhận tối đa ${cap} khách${unc}, nên ${k} người cần ít nhất ${need} phòng.`) +
      (all >= k ? (whole && k > caps.reduce((a, b) => a + b, 0) ? ` Nhóm ${k} người thì hợp thuê nguyên căn: nhà ở tối đa ${all} người.` : ` Bên em có ${h.rooms.length} phòng (tổng tối đa ${all} khách${whole ? ' khi thuê nguyên căn' : ''}):\n` + h.rooms.map(roomLine).join('\n')) + '\nAnh/chị đi ngày nào để em kiểm tra lịch ạ?' : ` Cả nhà (thuê nguyên căn) nhận tối đa ${all} khách, chưa đủ cho ${k} người ạ.`) +
      (c ? ` Đoàn đông thì anh/chị có thể trao đổi trực tiếp với chủ homestay qua ${c} để sắp xếp nhé.` : '');
  }
  const m = n.match(/\bco\s+(.+?)\s*\??$/);
  const words = (m ? m[1] : '').split(/\s+/).filter((w) => w.length > 1 && !AMEN_STOP.has(w));
  const phrase = words.join(' ');
  const shown = (original.match(/\bcó\s+(.+?)\s*\??$/i)?.[1] ?? phrase).trim();
  if (phrase) {
    rooms = rooms.filter((r) => { const hay = normalize([r.name, r.description, ...r.amenities].join(' ')); return words.every((w) => hay.includes(w)); });
    if (!rooms.length) {
      const c = contactLine(h);
      return `Dạ em chưa thấy phòng nào ghi "${shown}" trong thông tin hiện có ạ.${c ? ` Anh/chị liên hệ chủ homestay qua ${c} để hỏi thêm nhé.` : ''}`;
    }
  }
  if (cheap || pricey) {
    const priced = rooms.filter((r) => r.priceFromVnd != null);
    if (!priced.length) return null;
    const best = (cheap ? Math.min : Math.max)(...priced.map((r) => r.priceFromVnd!));
    rooms = priced.filter((r) => r.priceFromVnd === best);
  }
  const head = cheap ? 'Dạ phòng giá thấp nhất' : pricey ? 'Dạ phòng giá cao nhất' : 'Dạ các phòng phù hợp';
  const tail = [g ? `${g[1]} khách` : '', phrase ? `có ${shown}` : ''].filter(Boolean).join(', ');
  return `${head}${tail ? ` (${tail})` : ''}, giá tham khảo, chủ homestay sẽ xác nhận khi đặt:\n` + rooms.map(roomLine).join('\n');
}

/**
 * Trả lời thẳng từ dữ liệu homestay (giá, tiện nghi, chính sách, FAQ...), không cần AI.
 * Trả null nếu không nhận ra ý. strict=true (dùng ở tầng định tuyến) thì bỏ các suy đoán rộng để câu phức tạp đi tiếp sang AI.
 */
export function dataAnswer(h: Homestay, text: string, strict = false, original = text): { text: string; kind: string; cards?: RoomCards } | null {
  const n = canon(normalize(text));
  const room = findRoom(h, text);
  const has = (re: RegExp) => re.test(n);
  if (has(/(ban la ai|ban la bot|la nguoi hay may|ai dang tra loi)/)) return { kind: 'who', text: `Dạ em là trợ lý ảo của ${h.name}, hỗ trợ anh/chị xem phòng, giá, chính sách và gửi yêu cầu đặt phòng ạ.` };
  const ans = (kind: string, t: string, cards?: RoomCards) => ({ kind, text: t, ...(cards ? { cards } : {}) });
  const owner = contactLine(h);
  // So sánh 2+ phòng ("phân vân giữa Bãi Dứa với Bãi Sau", "phòng nào rẻ hơn"): bảng từng mục từ TRƯỜNG dữ liệu, mục chưa xác nhận ghi rõ
  const many = findRooms(h, original);
  if (many.length >= 2 && has(/(khac|so sanh|phan van|nen chon|chon phong nao|hon|giua|hay la|\bvs\b|cai nao|phong nao|cuoi tuan|ngay le)/)) {
    const rs = many.slice(0, 3);
    const wk = (r: (typeof rs)[number]) => {
      const t = normalize(r.description ?? '');
      const w = r.priceWeekendVnd ?? (Number(t.match(/cuoi tuan ([\d.]+)d/)?.[1].replace(/\./g, '')) || null);
      const l = r.priceHolidayVnd ?? (Number(t.match(/\ble ([\d.]+)d/)?.[1].replace(/\./g, '')) || null);
      return { w, l };
    };
    const unk = (r: (typeof rs)[number], label: string) => (r.unconfirmed ?? []).some((u) => normalize(u).includes(normalize(label)));
    const val = (r: (typeof rs)[number], v: string | undefined, label: string) => (v && !unk(r, label) ? v.toLowerCase() : null);
    const priceOnly = has(/(re hon|dat hon|nao re|nao dat|gia|bao nhieu|cuoi tuan|ngay le)/) && !has(/(khac|so sanh|phan van|nen chon)/);
    // Mỗi phòng một đoạn ngắn; sức chứa giống nhau thì nói một lần ở cuối
    const capOf = (r: (typeof rs)[number]) => `tối đa ${r.maxGuests ?? '?'} khách${unk(r, 'suc chua') ? ' (chưa xác nhận)' : ''}`;
    const sameCap = rs.every((r) => capOf(r) === capOf(rs[0]));
    const blocks = rs.map((r) => {
      const { w, l } = wk(r);
      const extra = [w ? `cuối tuần ${shortVnd(w)}` : '', l ? `lễ ${shortVnd(l)}` : ''].filter(Boolean).join(' · ');
      const head = `${r.name}: ${r.priceFromVnd != null ? shortVnd(r.priceFromVnd) + '/đêm' : 'chưa có giá'}${extra ? `\n${extra}` : ''}`;
      if (priceOnly) return head;
      const bath = val(r, r.bathroom, 'nha ve sinh'), view = val(r, r.view, 'huong nhin');
      const amen = r.amenities.length && !unk(r, 'tien nghi') ? r.amenities.join(', ').toLowerCase() : null;
      const known = [bath && `Nhà vệ sinh ${bath}`, view && `hướng nhìn ${view}`, !sameCap && capOf(r)].filter(Boolean).join(' · ');
      const missing = [!bath && 'nhà vệ sinh', !view && 'hướng nhìn', !amen && 'tiện nghi'].filter(Boolean).join(', ');
      return [head, known && known[0].toUpperCase() + known.slice(1), amen && `Có ${amen}`, missing && `Chưa xác nhận: ${missing}`].filter(Boolean).join('\n');
    });
    const priced = rs.filter((r) => r.priceFromVnd != null).sort((a, b) => a.priceFromVnd! - b.priceFromVnd!);
    // "cuối tuần / lễ cái nào rẻ hơn": so theo đúng loại giá khách hỏi
    const kindP = has(/cuoi tuan/) ? 'w' : has(/(ngay le|dip le|\ble\b|\btet\b)/) ? 'l' : 'd';
    const pOf = (r: (typeof rs)[number]) => (kindP === 'd' ? r.priceFromVnd ?? null : wk(r)[kindP]);
    const byP = rs.map((r) => ({ r, p: pOf(r) })).filter((x) => x.p != null).sort((a, b) => a.p! - b.p!);
    const lbl = kindP === 'w' ? 'giá cuối tuần' : kindP === 'l' ? 'giá lễ' : 'giá ngày thường';
    const cheap = byP.length >= 2 ? (byP[0].p! < byP[1].p! ? `${byP[0].r.name} rẻ hơn ${shortVnd(byP[1].p! - byP[0].p!)}/đêm (${lbl}).` : `Hai phòng bằng giá (${lbl}).`) : '';
    const anyUnk = rs.some((r) => (r.unconfirmed ?? []).length);
    const foot = [cheap, sameCap && !priceOnly ? `${rs.length > 2 ? 'Các phòng đều' : 'Cả hai'} ${capOf(rs[0])}.` : '', anyUnk && !priceOnly && owner ? `Phần chưa xác nhận anh/chị hỏi chủ homestay qua ${owner} giúp em nhé.` : ''].filter(Boolean).join('\n');
    return ans('compare', `Dạ so sánh ${rs.map((r) => r.name).join(' và ')}:\n\n${blocks.join('\n\n')}${foot ? '\n\n' + foot : ''}`);
  }
  // Gia đình có bé hỏi ở chung / sức chứa: trả bằng dữ liệu sức chứa + chính sách trẻ em; thiếu mục nào nói rõ, không đoán
  const raw = normalize(original);
  if ((CHILD.test(raw) || CHILD.test(n)) && !PET.test(raw) && !/(bon tam|tu lanh|ban cong|tivi|may lanh|nuoc nong|giat say|may chieu|ban lam viec|ve sinh|\bwc\b|rong nhat|dien tich|\bview\b|giuong)/.test(n) && /(o chung|chung phong|ngu chung|o duoc|duoc (khong|ko|k|hong|ha)|ok (khong|ko|k)|phong nao|co phong|vua (khong|ko|k)|tinh tien|phu thu|tinh phi|mat phi|du cho)/.test(raw)) {
    const g = extractGuests(original, false);
    const cap = Math.max(0, ...h.rooms.map((r) => r.maxGuests ?? 0));
    const capUnk = h.rooms.every((r) => (r.unconfirmed ?? []).some((u) => /suc chua/.test(normalize(u))));
    const fit = room?.maxGuests ?? cap;
    const capLine = cap ? `${room ? `Phòng ${room.name} đang ghi` : 'Các phòng bên em đang ghi'} tối đa ${fit} khách${room ? '' : '/phòng'}${capUnk ? ' (con số này chủ homestay chưa xác nhận)' : ''}` : 'Sức chứa từng phòng em chưa có thông tin chính thức';
    const vs = g && fit ? (g > fit ? `, nhà mình ${g} người tính cả bé là nhiều hơn mức này` : `, nhà mình ${g} người tính cả bé là vừa mức này`) : '';
    const kid = h.policies.children ? `Chính sách trẻ em: ${h.policies.children}.` : 'Bé ở chung phòng có được không và có tính phụ thu không thì em chưa có thông tin chính thức ạ.';
    return ans('family', `Dạ ${capLine[0].toLowerCase() + capLine.slice(1)}${vs}. ${kid}${owner ? ` Anh/chị hỏi chủ homestay qua ${owner} để được sắp xếp chính xác nhé.` : ''}`);
  }
  // Diện tích / phòng rộng nhất: chưa có trường dữ liệu thì nói thật, không đoán
  if (has(/(rong nhat|chat nhat|dien tich|bao nhieu (m2|met vuong|met)|\bm2\b|phong (co )?rong (khong|ko|k|hong)|rong rai (khong|ko|k))/)) {
    return ans('size', `Dạ diện tích từng phòng em chưa có thông tin chính thức nên chưa so được phòng nào rộng hơn ạ.${owner ? ` Anh/chị hỏi chủ homestay qua ${owner} giúp em nhé.` : ''}`);
  }
  // Thuộc tính phòng (WC, hướng nhìn, giường, tiện nghi): đọc/lọc trên TRƯỜNG dữ liệu; trường chưa xác nhận thì nói chưa xác nhận
  if (!has(/(re nhat|dat nhat|gia thap nhat|gia cao nhat)/) && !(has(/\bbien\b/) && !room)) {
    const f = answerRoomFacts(h, n, room, owner);
    if (f) return ans('room_facts', f);
  }
  const rec = recommendRooms(h, n, original);
  if (rec) return ans('recommend', rec);
  // "Chủ home là ai / tên gì / ai quản lý": dữ liệu không có tên chủ thì nói thật và đưa kênh liên hệ, không để AI đoán
  if (has(/\b(chu (nha|home|homestay|here)|owner)\b.{0,12}\b(la ai|ten gi|ten la gi|la nguoi nao)|\bai (la chu|quan ly|dieu hanh|lam chu)\b/)) {
    return ans('owner', `Dạ ${h.name} do chủ homestay trực tiếp quản lý ạ. Em chưa có thông tin tên chủ nhà để chia sẻ${owner ? `, anh/chị cần trao đổi trực tiếp thì liên hệ qua ${owner} nhé` : ', anh/chị cần trao đổi trực tiếp thì để lại số điện thoại, chủ homestay sẽ liên hệ lại nhé'}.`);
  }
  // Mặc cả / xin ưu đãi: bot không có quyền giảm giá, chuyển chủ nhà
  if (has(/(\bbot (cho |chut|di|gia|duoc)|giam gia|giam (chut|di|bot)|khuyen mai|uu dai|ma giam)/)) {
    return ans('bargain', `Dạ giá em báo là giá tham khảo, em không có quyền giảm giá hay áp dụng ưu đãi ạ.${owner ? ` Anh/chị trao đổi trực tiếp với chủ homestay qua ${owner} nhé.` : ' Anh/chị trao đổi trực tiếp với chủ homestay nhé.'}`);
  }
  // Chê đắt / so sánh chỗ khác: đồng cảm, nêu điểm có thật trong dữ liệu, không giảm giá, không nói xấu chỗ khác
  if (has(/(mac qua|dat qua|hoi dat|re hon|gia cao|qua dat|cho khac)/)) {
    const pts = h.description.split(/(?<=\.)\s+/).filter((x) => /phòng khách|bếp|giặt|sấy|yên tĩnh|nghỉ ngơi/i.test(x)).slice(0, 2).join(' ');
    const low = h.rooms.filter((r) => r.priceFromVnd != null).sort((a, b) => a.priceFromVnd! - b.priceFromVnd!)[0];
    const lead = has(/cho khac/) ? `Dạ vâng, anh/chị cứ so sánh thoải mái ạ.${low ? ` Bên em giá tham khảo từ ${vnd(low.priceFromVnd!)}/đêm (phòng ${low.name}).` : ''}` : 'Dạ em hiểu ạ, giá còn tuỳ nhu cầu của mình.';
    return ans('price_objection', `${lead} ${pts ? 'Điểm riêng của Here: ' + pts + ' ' : ''}Giá em báo là giá tham khảo, em không tự giảm được${owner ? `; anh/chị cần trao đổi giá thì liên hệ chủ homestay qua ${owner} nhé` : ''}.`.replace(/\s+/g, ' '));
  }
  // Khách muốn cân nhắc / hỏi lại người đi cùng: chào lịch sự, không ép, không đẩy sang AI
  if (has(/(de (minh|toi|em|chi|anh|mk) (suy nghi|xem|coi|tinh|hoi)|suy nghi (them|da|lai)|hoi lai (ban|nguoi|gia dinh|chong|vo|nhom|moi nguoi))/)) {
    return ans('later', `Dạ vâng ạ, anh/chị cứ thong thả cân nhắc. Cần gì anh/chị cứ nhắn em${owner ? `, hoặc liên hệ chủ homestay qua ${owner}` : ''} nhé.`);
  }
  // Thuê nguyên căn / nhóm đông: lấy đúng mục FAQ nguyên căn, không đưa bảng giá từng phòng
  if (has(/nguyen can|(nhom|doan|\b\d{1,2} (nguoi|khach)\b).{0,30}(o duoc|o dc|du cho|chua duoc|nhan duoc|thi sao)|bao nhieu (nguoi|khach)|toi da .{0,15}(nguoi|khach)/) && !room) {
    const f = h.faq.find((x) => normalize(x.question + ' ' + x.answer).includes('nguyen can'));
    const cap = Number(f && normalize(f.answer).match(/toi da (\d{1,3}) nguoi/)?.[1]);
    const g = Number(n.match(/\b(\d{1,3}) (nguoi|khach)\b/)?.[1]);
    if (f && cap && g > cap) return ans('capacity', `Dạ nhà ở tối đa ${cap} người nên chưa đủ chỗ cho ${g} người ạ. Anh/chị liên hệ chủ homestay${owner ? ` qua ${owner}` : ''} để được tư vấn phương án phù hợp nhé.`);
    if (f) return ans('faq', 'Dạ ' + lowerHead(h, f.answer));
  }
  // Đoàn đông hơn sức chứa 1 phòng ("6 người đủ phòng k"): nói cần mấy phòng, không trả danh sách rỗng
  const gAll = extractGuests(original, false);
  const capMax = Math.max(0, ...h.rooms.map((r) => r.maxGuests ?? 0));
  if (gAll && capMax && gAll > capMax && !room && /(du (phong|cho)|o (duoc|du|het|vua)|co phong|phong (nao|trong)|con phong|nhan (khong|ko|k)|bao nhieu phong|may phong|di \d+ nguoi)/.test(n)) {
    const g = recommendRooms(h, `phong nao cho ${gAll} nguoi`);
    const whole = h.faq.find((x) => normalize(x.question + ' ' + x.answer).includes('nguyen can'));
    if (g) return ans('group', g + (whole ? `\n\nNgoài ra: ${whole.answer}` : ''));
  }
  // Giá cuối tuần / lễ: lấy đúng câu "Giá cuối tuần ..., lễ ..." trong mô tả phòng
  if (has(/(cuoi tuan|ngay le|dip le|\ble\b|\btet\b)/) && !has(/ngay (nao|may)|thu may|may thang/) && (has(/(\bgia\b(?! dinh)|bao nhieu|nhieu tien|phi|\bbn\b|may tien)/) || (n.split(' ').length <= 5 && has(/(\bsao\b|the nao|khac)/)) || n.split(' ').length <= 3)) {
    const pick = room ? [room] : h.rooms;
    const byField = pick.filter((r) => r.priceWeekendVnd || r.priceHolidayVnd);
    if (byField.length) {
      const groups = new Map<string, string[]>();
      for (const r of byField) {
        const p = [r.priceFromVnd ? `thường ${shortVnd(r.priceFromVnd)}` : '', r.priceWeekendVnd ? `cuối tuần ${shortVnd(r.priceWeekendVnd)}` : '', r.priceHolidayVnd ? `lễ ${shortVnd(r.priceHolidayVnd)}` : ''].filter(Boolean).join(' · ');
        groups.set(p, [...(groups.get(p) ?? []), r.name]);
      }
      return ans('price_special', 'Dạ giá tham khảo mỗi đêm:\n\n' + [...groups].map(([p, names]) => `${names.join(', ')}:\n${p}`).join('\n\n') + '\n\nChủ homestay sẽ xác nhận khi đặt ạ.');
    }
    const lines = pick.map((r) => ({ r, m: r.description.match(/Giá cuối tuần[^\[]*?(?=\s*(\[|Sức chứa|$))/) })).filter((x) => x.m);
    if (!lines.length) return ans('price_special', `Dạ em chỉ có giá tham khảo ngày thường (từ ${Math.min(...h.rooms.map((r) => r.priceFromVnd ?? Infinity).filter(Number.isFinite)).toLocaleString('vi-VN')}đ/đêm) ạ. Giá cuối tuần và dịp lễ chủ homestay sẽ báo khi nhận yêu cầu${owner ? `, anh/chị cũng có thể hỏi trực tiếp qua ${owner}` : ''} nhé.`);
    if (lines.length) return ans('price_special', 'Dạ giá tham khảo theo ngày (chủ homestay sẽ xác nhận khi đặt):\n' + lines.map((x) => `• ${x.r.name}: ${x.r.priceFromVnd ? `ngày thường ${x.r.priceFromVnd.toLocaleString('vi-VN')}đ; ` : ''}${x.m![0].replace(/\.$/, '')}`).join('\n'));
  }
  // View biển: chỉ nêu điều dữ liệu có ghi, không khẳng định phòng nào cũng thấy biển
  if (has(/(nhin ra bien|view bien|huong bien|thay bien|ra bien)/)) {
    const sents = h.description.split(/(?<=\.)\s+/).filter((x) => /biển|Hướng nhà/i.test(x));
    const withView = h.rooms.filter((r) => /biển/i.test(r.description + r.amenities.join(' ')) && !/không/i.test(r.description.match(/[^.]*biển[^.]*/i)?.[0] ?? ''));
    return ans('view', `Dạ ${sents.length ? sents.join(' ') : 'em chưa thấy thông tin xác nhận phòng nào nhìn ra biển'}${withView.length ? ` Phòng có ghi view biển: ${withView.map((r) => r.name).join(', ')}.` : ''}${owner ? ` Anh/chị hỏi chủ homestay qua ${owner} để biết phòng nào view đẹp nhất nhé.` : ''}`.replace('Dạ Dạ', 'Dạ'));
  }
  if (room && /\bcon (khong|ko|k)\b/.test(n)) {
    return ans('avail_ask', `Dạ để kiểm tra ${room.name} còn trống không, anh/chị cho em xin ngày nhận phòng, ngày trả phòng và số khách nhé (ví dụ: 15/6 đến 17/6, 2 khách). Chủ homestay sẽ xác nhận lại ạ.`);
  }
  const rs = room ? [room] : h.rooms;
  if (room && has(/(chi tiet|thong tin|co gi|dac diem|mo ta|gioi thieu|xem phong|the nao)/) && !has(/(gia|bao nhieu|con (trong|phong)|trong khong)/)) {
    const vn = (x?: number | null) => (x ? x.toLocaleString('vi-VN') + 'đ' : '');
    const price = [room.priceFromVnd ? `ngày thường ${vn(room.priceFromVnd)}` : '', room.priceWeekendVnd ? `cuối tuần ${vn(room.priceWeekendVnd)}` : '', room.priceHolidayVnd ? `lễ ${vn(room.priceHolidayVnd)}` : ''].filter(Boolean).join(', ');
    const parts = [`tối đa ${room.maxGuests ?? '?'} khách`, price && `giá tham khảo ${price}`, room.amenities.length ? `tiện nghi: ${room.amenities.join(', ')}` : ''].filter(Boolean);
    return ans('room_detail', `Dạ phòng ${room.name}: ${parts.join('; ')}.${room.description ? ' ' + room.description : ''}`);
  }
  // Khách nêu tiện nghi mong muốn ("máy chiếu", "bàn làm việc", "projector"): gợi ý phòng có ĐỦ các tiện nghi đó, kèm WC và giá nếu hỏi
  const feats = [...new Set(h.rooms.flatMap((r) => r.amenities))].filter((a) => { const k = normalize(a); return k.length >= 5 && n.includes(k); });
  if (feats.length && !room) {
    const fit = h.rooms.filter((r) => feats.every((f) => r.amenities.includes(f)));
    if (fit.length) {
      const wc = (r: (typeof fit)[number]) => r.description.match(/[^.]*(vệ sinh|WC)[^.]*\./i)?.[0].trim();
      const lines = fit.map((r) => `• ${r.name}: có ${feats.map((f) => f.toLowerCase()).join(', ')}${has(/ve sinh/) && wc(r) ? `; ${wc(r)!.replace(/\.$/, '').toLowerCase()}` : ''}${r.priceFromVnd ? `; giá tham khảo từ ${r.priceFromVnd.toLocaleString('vi-VN')}đ/đêm` : ''}`);
      return ans('recommend', `Dạ phòng phù hợp với nhu cầu của anh/chị:\n${lines.join('\n')}${has(/ve sinh rieng/) && fit.every((r) => /chung/i.test(wc(r) ?? '')) ? `\nHiện em chưa thấy phòng nào ghi có WC riêng; anh/chị hỏi chủ homestay${owner ? ` qua ${owner}` : ''} giúp em nhé.` : ''}`);
    }
  }
  // Ô tô / đậu xe / đường vào: lấy mục FAQ nói về ô tô hoặc đậu xe
  if (has(/\boto\b|dau xe/)) {
    const f = h.faq.find((x) => /(o to|oto|dau xe|xe may)/.test(normalize(x.question + ' ' + x.answer)));
    if (f) return ans('faq', 'Dạ ' + lowerHead(h, f.answer));
  }
  const kw = n.match(/\b(wifi|dieu hoa|bep|may giat|bon tam)\b/)?.[1];
  if (kw && !has(/\b(tien nghi|tien ich)\b/)) {
    const f = h.faq.find((x) => normalize(x.question + ' ' + x.answer).includes(kw));
    if (f) return ans('faq', 'Dạ ' + lowerHead(h, f.answer));
    const sent = h.description.split(/(?<=\.)\s+/).find((x) => normalize(x).includes(kw));
    if (sent) return ans('amenities', 'Dạ ' + lowerHead(h, sent));
    // Hỏi đúng một tiện nghi mà không phòng nào ghi (vd "wifi mạnh không"): nói thẳng chưa có thông tin, không đưa bảng tiện nghi chung
    const label: Record<string, string> = { wifi: 'wifi', 'dieu hoa': 'điều hòa', bep: 'bếp', 'may giat': 'máy giặt', 'bon tam': 'bồn tắm' };
    if (!rs.some((r) => normalize(r.amenities.join(' ')).includes(kw))) {
      return ans('amenities', `Dạ thông tin ${label[kw] ?? kw} em chưa có ạ.${owner ? ` Anh/chị hỏi chủ homestay qua ${owner} giúp em nhé.` : ''}`);
    }
  }
  if (has(/\b(tien nghi|tien ich|wifi|dieu hoa|bep|may giat|bon tam)\b/)) {
    return ans('amenities', 'Dạ tiện nghi:\n' + rs.map((r) => `• ${r.name}: ${r.amenities.length ? r.amenities.join(', ') : 'chưa có thông tin xác nhận'}`).join('\n'));
  }
  // Khoảng cách ra biển / đi bộ: trước luật giá, vì "bao xa" dễ bị hiểu thành "bao nhiêu"
  if (has(/(bao xa|cach bien|ra bien|gan bien|toi bien|den bien|xuong bien|di bo)/)) {
    const f = h.faq.find((x) => /(bien|bao xa|di bo|khoang cach)/.test(normalize(x.question)));
    if (f) return ans('faq', 'Dạ ' + lowerHead(h, f.answer));
    const sea = h.description.split(/(?<=\.)\s+/).find((x) => /bien/.test(normalize(x)));
    return ans('distance', `Dạ ${sea ? lowerHead(h, sea) + ' ' : ''}Khoảng cách cụ thể ra biển em chưa có thông tin chính thức ạ.${owner ? ` Anh/chị hỏi chủ homestay qua ${owner} giúp em nhé.` : ''}`);
  }
  // Quanh homestay (quán cà phê, ăn uống, chỗ chơi, bãi biển đông/đẹp): trả mục FAQ "gần nhà" — trước bị AI đoán thành hỏi giá/hỏi phòng.
  // Vá tạm cho ý hoi_xung_quanh (đã có câu mẫu ở bộ PhoBERT v3); "bãi sau có đông không" là bãi biển, không phải phòng Bãi Sau.
  if (NEARBY_Q.test(n)) {
    const f = h.faq.find((x) => /(gan nha|xung quanh|ca phe|choi|an uong)/.test(normalize(x.question)));
    const more = owner ? ` Cần gợi ý thêm thì anh/chị hỏi chủ homestay qua ${owner} nhé.` : '';
    const crowd = has(/\bbai (truoc|sau|dau|dua)\b.{0,15}\b(dong|vang)\b/) ? 'bãi biển đông hay vắng em chưa có thông tin ạ. ' : '';
    return ans('nearby', f ? 'Dạ ' + crowd + (crowd ? f.answer : lowerHead(h, f.answer)) + more : `Dạ ${crowd}thông tin quanh homestay em chưa có ạ.${more}`);
  }
  if (has(/\b(gia(?! dinh)|bao nhieu|nhieu tien|bn|chi phi|tien phong)\b/) && !has(/(dat coc|tien coc|\bcoc\b|phu thu|hoan coc|hoan tien|huy phong)/) && (room || has(/\b(phong|homestay|dem|dat|khach|nguoi|thue|nguyen can)\b/) || n.split(' ').length <= 3)) {
    const pIntro = 'Dạ giá tham khảo:', pOutro = h.policies.extraGuests ? `Phụ thu khách: ${h.policies.extraGuests}` : undefined;
    return ans('price', pIntro + '\n' + rs.map(roomLine).join('\n') + (pOutro ? `\n${pOutro}` : ''), cardsOf(rs, pIntro, pOutro));
  }
  if (has(/\b(dia chi|o dau|vi tri|duong nao)\b/)) return ans('address', h.address ? `Dạ homestay ở: ${h.address}` : unknownReply(h));
  if (has(/(check ?-?in|check ?-?out|nhan phong|tra phong|may gio|gio nhan|gio tra)/)) {
    const hf = h.faq.find((x) => /gio nhan|nhan (va )?tra phong|check ?-?in/.test(normalize(x.question)));
    if (!h.checkInTime && !h.checkOutTime && hf) return ans('hours', 'Dạ ' + lowerHead(h, hf.answer));
    if (!h.checkInTime && !h.checkOutTime) return ans('hours', `Dạ giờ nhận và trả phòng hiện em chưa có thông tin chính thức ạ.${owner ? ` Anh/chị hỏi chủ homestay qua ${owner} giúp em nhé.` : ''}`);
    return ans('hours', `Dạ giờ nhận phòng: ${h.checkInTime ?? 'chưa có thông tin'}; giờ trả phòng: ${h.checkOutTime ?? 'chưa có thông tin'}.`);
  }
  // Chưa có dữ liệu thì nói rõ là thiếu MỤC NÀO, tránh lặp đúng một câu "chưa có thông tin" cho mọi câu hỏi
  const pol = (kind: string, label: string, v: string) => ans(kind, v ? `Dạ ${label}: ${v}` : `Dạ ${label} hiện em chưa có thông tin chính thức ạ.${owner ? ` Anh/chị hỏi chủ homestay qua ${owner} giúp em nhé.` : ''}`);
  if (has(/(huy phong|hoan coc|huy dat)/)) return pol('policy', 'chính sách hủy', h.policies.cancellation);
  if (has(/(thu cung|cho meo|nuoi (cho|meo|thu)|thu nuoi|\bcho\b.*\bmang\b|\bmeo\b)/) || PET.test(normalize(original))) return pol('policy', 'chính sách thú cưng', h.policies.pets);
  if ((has(/(tre em|em be|con nho)/) || CHILD.test(normalize(original))) && !PET.test(normalize(original))) return pol('policy', 'chính sách trẻ em', h.policies.children);
  if (has(/(dat coc|tien coc|\bcoc\b)/)) return pol('policy', 'chính sách đặt cọc', h.policies.deposit);
  if (has(/(phu thu|them khach|them nguoi|vuot)/)) return pol('policy', 'phụ thu khách', h.policies.extraGuests);
  if (has(/(chinh sach|quy dinh|nhan khach|suc chua)/)) {
    const p = h.policies;
    const items = [p.cancellation && `Hủy phòng: ${p.cancellation}`, p.extraGuests && `Khách phụ thu: ${p.extraGuests}`, p.children && `Trẻ em: ${p.children}`, p.pets && `Thú cưng: ${p.pets}`, p.deposit && `Đặt cọc: ${p.deposit}`].filter(Boolean);
    return ans('policy', items.length ? 'Dạ chính sách:\n' + items.join('\n') : unknownReply(h));
  }
  // FAQ theo mức trùng từ khóa
  const words = new Set(n.split(/\W+/).filter((w) => w.length > 2 && !STOP.has(w)));
  let best: { score: number; a: string } | null = null;
  for (const f of h.faq) {
    const fw = normalize(f.question).split(/\W+/).filter((w) => w.length > 2 && !STOP.has(w));
    const score = fw.filter((w) => words.has(w)).length / Math.max(fw.length, 1);
    if (score >= 0.5 && fw.some((w) => words.has(w)) && (!best || score > best.score)) best = { score, a: f.answer };
  }
  if (best) return ans('faq', 'Dạ ' + lowerHead(h, best.a));
  // Xem danh sách phòng: ở chế độ strict chỉ nhận đúng ý "xem phòng", không đoán khi câu hỏi có thêm điều kiện
  const nn = n.replace(/^(cho )?(minh|toi|em|anh|chi|mk|tui) (xin |muon )?/, '');
  if (strict ? /^(xem|cho xem|danh sach|cac|nhung)? ?(cac |nhung )?(loai )?phong( nao| gi| the nao)?( co)?( o day| cua homestay)?$|^xem (cac )?phong|\bco (nhung|may|bao nhieu) phong\b|\bco phong nao\b/.test(nn) : has(/(phong|loai phong)/)) {
    const rIntro = `Dạ homestay có ${h.rooms.length} phòng:`;
    // Mô tả tạm ("chi tiết đang chờ Here xác nhận") lặp ở nhiều phòng: bỏ khỏi danh sách cho gọn, gom thành một câu cuối
    const stub = (r: (typeof rs)[number]) => !r.description || /(chờ|chua|chưa).{0,30}xác nhận/i.test(r.description);
    const waiting = rs.filter(stub);
    const rOut = waiting.length >= 2 ? `${waiting.map((r) => r.name).join(', ')}: chi tiết phòng Here đang cập nhật.` : undefined;
    return ans('rooms', rIntro + '\n' + rs.map((r) => roomLine(r) + (!stub(r) ? ` – ${r.description}` : (r.description?.match(/Giá cuối tuần.*?(?:\.(?!\d)|$)/)?.[0] ? ` – ${r.description.match(/Giá cuối tuần.*?(?:\.(?!\d)|$)/)![0]}` : ''))).join('\n') + (rOut ? '\n' + rOut : ''), cardsOf(rs, rIntro, rOut));
  }
  return null;
}

export function mockAnswer(h: Homestay, text: string): { text: string; handoff?: boolean } {
  if (/^(xin chao|chao|hello|hi|alo)\b/.test(normalize(text))) return { text: h.greeting };
  const a = dataAnswer(h, text);
  return a ? { text: a.text } : { text: unknownReply(h), handoff: true };
}

// Chặn câu LLM khẳng định điều backend chưa xác thực
const UNSAFE_CLAIM = /(đã (được )?xác nhận|đặt (phòng )?thành công|đã nhận (được )?(tiền|cọc)|còn trống|còn phòng)/i;
/** Chuỗi gõ bậy: mọi từ đều có từ 4 phụ âm liền nhau trở lên (tiếng Việt không có), hoặc không có nguyên âm. */
export function isGibberish(text: string): boolean {
  const ws = normalize(text).split(/\s+/).filter((w) => /[a-z]/.test(w));
  if (!ws.length || ws.length > 3) return false;
  return ws.every((w) => w.length >= 5 && (/[bcdfghjklmnpqrstvwxz]{4,}/.test(w) || !/[aeiouy]/.test(w)) && !/^(ngh|https?)/.test(w));
}

export function guardReply(text: string): string | null {
  if (/(^|[\s,.!?])(tôi|Tôi|bạn|Bạn)(?=[\s,.!?]|$)/.test(text)) return null; // model nhỏ chép prompt "Bạn là trợ lý…", xưng sai vai
  if (UNSAFE_CLAIM.test(text) && !/(chưa|không|sẽ|để|nếu)/i.test(text)) return null;
  // AI tự xin tên/SĐT ("cho em xin tên và số điện thoại"): chỉ luồng đặt phòng được hỏi, và phải hỏi khách đồng ý trước
  if (/(xin|gửi|để lại|cung cấp|cho em)[^.?!\n]{0,30}(tên|số điện thoại|sđt|sdt|zalo|email|số đt)/i.test(text)) return null;
  return text;
}

// ---------- engine ----------
interface ConvRow { id: string; state: ChatResult['state']; draft: string; last_booking_id: string | null; msg_count: number }

export function loadConversation(db: Db, id: string): ConvRow {
  const row = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) as ConvRow | undefined;
  if (!row) throw new HttpError(404, 'conversation_not_found', 'Phiên chat không tồn tại hoặc đã hết hạn');
  return row;
}

export function getHistory(db: Db, id: string) {
  const c = loadConversation(db, id);
  const msgs = db.prepare('SELECT role, content, created_at FROM messages WHERE conversation_id = ? ORDER BY id').all(id) as any[];
  return { conversationId: id, state: c.state, messages: msgs.map((m) => ({ role: m.role, content: m.content, createdAt: m.created_at })) };
}

function bumpUsage(db: Db, cfg: Config, clock: Clock, inTok = 0, outTok = 0, chats = 0) {
  const day = todayISO(cfg, clock);
  db.prepare(`INSERT INTO usage(day, chats, input_tokens, output_tokens) VALUES(?,?,?,?)
    ON CONFLICT(day) DO UPDATE SET chats = chats + ?, input_tokens = input_tokens + ?, output_tokens = output_tokens + ?`)
    .run(day, chats, inTok, outTok, chats, inTok, outTok);
}

export function usageToday(db: Db, cfg: Config, clock: Clock) {
  return (db.prepare('SELECT * FROM usage WHERE day = ?').get(todayISO(cfg, clock)) as any) ?? { chats: 0, input_tokens: 0, output_tokens: 0 };
}

/** Số tiền trong câu AI viết mà KHÔNG có trong dữ liệu homestay (vd chép giá "450k" của chỗ khác thành giá Here): không gửi. */
export function badMoney(h: Homestay, text: string): boolean {
  const ok = new Set<number>();
  for (const m of JSON.stringify(h).matchAll(/\d{1,3}(?:[.,]\d{3})+|\d{4,}/g)) ok.add(Number(m[0].replace(/[.,]/g, '')));
  for (const m of text.matchAll(/(\d{1,3}(?:[.,]\d{3})+|\d+(?:[.,]\d+)?)\s*(k\b|nghìn|ngàn|tr\b|triệu|đ\b|đồng|vnđ|vnd)?/gi)) {
    const raw = m[1], unit = (m[2] ?? '').toLowerCase();
    let v = Number(raw.replace(/[.,](?=\d{3}\b)/g, '').replace(',', '.'));
    if (unit === 'k' || unit === 'nghìn' || unit === 'ngàn') v *= 1000; else if (unit === 'tr' || unit === 'triệu') v *= 1_000_000;
    if (v >= 50_000 && v <= 100_000_000 && (unit || /[.,]\d{3}/.test(raw)) && !ok.has(Math.round(v))) return true;
  }
  return false;
}

/** Giá viết gọn trong danh sách: 600.000 → 600k, 1.200.000 → 1,2tr. */
const shortVnd = (n: number) => (n >= 1_000_000 && n % 100_000 === 0 ? `${String(n / 1_000_000).replace('.', ',')}tr` : n % 1000 === 0 && n < 1_000_000 ? `${n / 1000}k` : vnd(n));

/** Đứng sau "Dạ": hạ chữ đầu, trừ khi câu mở bằng tên phòng / tên homestay. */
function lowerHead(h: Homestay, t: string): string {
  if (!t || [h.name, ...h.rooms.map((r) => r.name)].some((x) => x && t.startsWith(x))) return t;
  return t[0].toLowerCase() + t.slice(1);
}

/** Thông tin khách đã cho trong cuộc chat (đang đặt + đã nhớ): cho admin xem, cho Monitor và đưa vào ngữ cảnh AI. */
export interface CustomerInfo {
  guests: number | null; checkIn: string | null; checkOut: string | null; room: string | null;
  name: string | null; contact: string | null; consent: boolean; booking: boolean; asking: string | null;
}
const ASKING: Record<string, string> = { checkIn: 'ngày nhận phòng', checkOut: 'ngày trả phòng', guests: 'số khách', consent: 'đồng ý để lại liên hệ', name: 'tên', contact: 'số điện thoại' };
export function customerInfo(d: Draft, h: Homestay): CustomerInfo {
  const k = d.known ?? {};
  const roomId = d.roomId ?? k.roomId;
  return {
    guests: d.guests ?? k.guests ?? null, checkIn: d.checkIn ?? k.checkIn ?? d.availIn ?? null, checkOut: d.checkOut ?? k.checkOut ?? null,
    room: d.whole ? 'Nguyên căn' : roomId ? h.rooms.find((r) => r.id === roomId)?.name ?? null : null,
    name: d.name ?? k.name ?? null, contact: d.contact ?? k.contact ?? null, consent: !!d.consent, booking: !!d.active,
    asking: d.active && d.awaiting ? ASKING[d.awaiting] ?? d.awaiting : null,
  };
}
/** Một dòng tóm tắt. withPii=false: tên/SĐT chỉ ghi có/chưa (gửi ra ngoài: Monitor, AI). */
export function customerLine(c: CustomerInfo, withPii = false): string {
  const p = [
    c.guests ? `${c.guests} khách` : '',
    c.checkIn ? `${fmtDate(c.checkIn)}${c.checkOut ? ' → ' + fmtDate(c.checkOut) : ''}` : '',
    c.room ?? '',
    c.name ? (withPii ? `tên ${c.name}` : 'có tên') : '',
    c.contact ? (withPii ? `SĐT ${c.contact}` : 'có SĐT') : '',
    c.booking ? `đang đặt${c.asking ? `, chờ ${c.asking}` : ''}` : '',
  ].filter(Boolean);
  return p.join(' · ');
}

/** Xóa yêu cầu đang làm nhưng GIỮ thông tin khách đã cho (tên, SĐT, số khách) để lần sau khỏi hỏi lại. */
function resetDraft(d: Draft, forgetContact = false) {
  const pick = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== ''));
  const k: NonNullable<Draft['known']> = { ...d.known, ...pick({ name: d.name, contact: d.contact, guests: d.guests, checkIn: d.checkIn, checkOut: d.checkOut, roomId: d.roomId }) };
  if (forgetContact) { delete k.name; delete k.contact; }
  Object.keys(d).forEach((x) => delete (d as any)[x]);
  if (Object.keys(k).length) d.known = k;
}

/** Sức chứa cả nhà khi thuê nguyên căn: lấy từ mục FAQ nguyên căn ("tối đa 10 người"), không có thì cộng các phòng. */
export function wholeCap(h: Homestay): number {
  const f = h.faq.find((x) => normalize(x.question + ' ' + x.answer).includes('nguyen can'));
  const c = Number(f && normalize(f.answer).match(/toi da (\d{1,3}) (nguoi|khach)/)?.[1]);
  return c || h.rooms.reduce((a, r) => a + (r.maxGuests ?? 0), 0);
}

/** Các phòng đang chọn (phòng chính + phòng thêm), theo thứ tự khách chọn */
export function roomsOf(d: Draft): string[] { return d.whole || !d.roomId ? [] : [d.roomId, ...(d.moreRooms ?? []).filter((x) => x !== d.roomId)]; }
const NUM_ROOMS: Record<string, number> = { hai: 2, ba: 3, bon: 4 };
/** Chia khách cho các phòng: đều nhau, mỗi phòng ít nhất 1 khách */
export function splitGuests(total: number, n: number): number[] { const out: number[] = []; let left = total; for (let i = 0; i < n; i++) { const g = Math.max(1, Math.ceil(left / (n - i))); out.push(g); left = Math.max(0, left - g); } return out; }

function summary(d: Draft, h: Homestay): string {
  const names = roomsOf(d).map((id) => h.rooms.find((r) => r.id === id)?.name).filter(Boolean);
  const room = d.whole ? 'thuê nguyên căn' : names.length ? names.join(' + ') + (names.length > 1 ? ` (${names.length} phòng)` : '') : null;
  return `${fmtDate(d.checkIn!)} → ${fmtDate(d.checkOut!)}, ${d.guests} khách${room ? `, ${room}` : ''}`;
}

/** Trạng thái thật trên lịch của đơn đặt qua chat (đơn có thể đã bị hủy sau khi đặt). */
function crmStatus(crm: CrmEmbed, db: Db, id: string): string | null {
  const row = db.prepare('SELECT contact FROM bookings WHERE id = ?').get(id) as { contact: string } | undefined;
  if (!row) return null;
  try { return crm.call('tra_cuu_don', { customer_phone: row.contact, booking_id: id }).status; } catch { return null; }
}

function nextPrompt(d: Draft, h: Homestay): string {
  if (!d.checkIn) { d.awaiting = 'checkIn'; return 'Anh/chị cho em xin ngày nhận phòng nhé (ví dụ 15/6)?'; }
  if (!d.checkOut) { d.awaiting = 'checkOut'; return 'Anh/chị trả phòng vào ngày nào ạ?'; }
  if (!d.guests) { d.awaiting = 'guests'; return 'Dạ đi mấy khách ạ?'; }
  if (!d.whole && !d.roomId && (d.roomsWanted ?? 1) > 1) {
    d.awaiting = 'room';
    return `Anh/chị muốn đặt ${d.roomsWanted} phòng nào ạ: ${h.rooms.map((r) => r.name).join(', ')}?`;
  }
  // "Đặt 2 phòng" mà mới chọn 1: hỏi thêm phòng nào (chỉ gợi ý phòng chưa chọn)
  if (!d.whole && d.roomId && (d.roomsWanted ?? 1) > roomsOf(d).length) {
    d.awaiting = 'room';
    const left = h.rooms.filter((r) => !roomsOf(d).includes(r.id)).map((r) => r.name);
    const need = (d.roomsWanted ?? 1) - roomsOf(d).length;
    return `Anh/chị muốn lấy thêm ${need > 1 ? need + ' phòng' : 'phòng'} nào ạ: ${left.join(', ')}?`;
  }
  if (d.instant && !d.whole && !d.roomId) {
    d.awaiting = 'room';
    return `Anh/chị chọn phòng nào ạ: ${h.rooms.filter((r) => (r.maxGuests ?? d.guests!) >= d.guests!).map((r) => r.name).join(', ')}?`;
  }
  if (!d.consent) {
    d.awaiting = 'consent';
    const k = d.known ?? {};
    if (k.contact) return `${summary(d, h)} ạ. Anh/chị đồng ý ${d.instant ? 'em đặt phòng luôn bằng' : 'để chủ homestay liên hệ qua'} ${k.name ? `tên ${k.name}, ` : ''}số ${k.contact} đã cho không?`;
    return `${summary(d, h)} ạ. Anh/chị đồng ý để lại tên và SĐT/Zalo ${d.instant ? 'để em đặt phòng luôn' : 'để chủ homestay xác nhận'} không?`;
  }
  if (!d.name) { d.awaiting = 'name'; return 'Dạ anh/chị cho em xin tên ạ?'; }
  if (!d.contact) { d.awaiting = 'contact'; return d.instant ? 'Anh/chị cho em xin số điện thoại để đặt phòng ạ?' : 'Anh/chị cho em xin số điện thoại (hoặc email) để chủ homestay liên hệ ạ?'; }
  d.awaiting = null;
  return '';
}

interface StepResult { consumed: boolean; errors: string[]; prompt: string; ready: boolean; cancelled?: string; paused?: string; forget?: boolean }
/** Khách chưa muốn đặt/chưa đồng ý, chỉ đang xem: dừng hỏi thông tin cá nhân nhưng GIỮ ngày, phòng, số khách để tư vấn tiếp. */
const PAUSE = /\b(chua|khong|ko) (muon |can )?(dong y|dat|book|chot)\b|\bchi (muon |dang )?(xem|hoi|tham khao|coi)( gia| thu| qua)?( thoi)?\b|\b(xem|coi|tham khao) (gia |thu |qua )?thoi\b/;
const PAUSE_REPLY = 'Dạ vâng ạ, em chưa lưu thông tin gì của anh/chị và cũng chưa tạo yêu cầu đặt phòng nào. Anh/chị cứ xem và hỏi thoải mái, khi nào muốn đặt thì nhắn em nhé.';

function stepBooking(d: Draft, text: string, h: Homestay, today: string, clock: Clock): StepResult {
  const n = canon(normalize(text));
  const errors: string[] = [];
  let consumed = false;
  const before = JSON.stringify(d);

  // Chỉ coi là từ chối khi câu NGẮN, có đúng 0–1 từ phủ định, không phải câu hỏi. Câu dài, phủ định kép
  // ("không thể không đồng ý") hay vừa từ chối vừa hỏi thêm thì KHÔNG tự quyết, hỏi lại khách.
  const negs = (n.match(/\b(khong|ko|chua|chang|dung|dau co)\b/g) ?? []).length;
  const clearStop = wordCount(text) <= 6 && negs <= 1 && !/\?/.test(text) && !/\b(hoi|gia|bao nhieu|nhung|the nao)\b/.test(n);
  if (d.awaiting === 'consent') {
    if (negs < 2 && /de minh suy nghi/.test(n) && !(CANCEL.test(n) && !POLICY_Q.test(n))) return { consumed: true, errors, prompt: '', ready: false, paused: PAUSE_REPLY };
    const editing = !!findRoom(h, text) || /\b(\d|hai|ba|bon)\s*phong\b/.test(normalize(text)) || extractDates(text, today, true).length > 0 || extractGuests(text, false) != null || guestDelta(text) !== 0 || /\b(\d{1,2}|mot|hai|ba) dem\b/.test(n);
    const stopWord = !editing && (NO.test(n) || ABORT.test(n) || (CANCEL.test(n) && !POLICY_Q.test(n)));
    if (!editing && (negs >= 2 || (stopWord && !clearStop))) {
      return { consumed: true, errors, prompt: 'Dạ em chưa chắc ý anh/chị ạ: anh/chị đồng ý để lại tên và SĐT/Zalo để chủ homestay liên hệ không?', ready: false };
    }
    if (PAUSE.test(n) && !stopWord) return { consumed: true, errors, prompt: '', ready: false, paused: PAUSE_REPLY };
    if (stopWord) {
      return { consumed: true, errors, prompt: '', ready: false, forget: true, cancelled: 'Dạ không sao ạ, em sẽ không lưu thông tin liên hệ và chưa tạo yêu cầu nào. Cần gì anh/chị cứ hỏi em, hoặc liên hệ trực tiếp chủ homestay nhé.' };
    }
    // "Trước khi đồng ý, cho hỏi…", "nếu đồng ý thì…", "chưa đồng ý" hay một câu hỏi: KHÔNG phải sự đồng ý
    const notConsent = /\b(chua|khong|ko|chang|truoc khi|neu|sau khi|de|cho) (dong y|muon)\b/.test(n) || /\?/.test(text) || INFO_MID.test(n) || wordCount(text) > 6;
    if (YES.test(n) && !notConsent) { d.consent = clock.now().toISOString(); consumed = true; }
  } else if (negs < 2 && (PAUSE.test(n) || /de minh suy nghi/.test(n)) && !(CANCEL.test(n) && !POLICY_Q.test(n)) && !d.name && !d.contact) {
    return { consumed: true, errors, prompt: '', ready: false, paused: PAUSE_REPLY };
  } else if ((CANCEL.test(n) && !POLICY_Q.test(n)) || (ABORT.test(n) && clearStop)) {
    return { consumed: true, errors, prompt: '', ready: false, cancelled: 'Dạ vâng, em đã dừng việc đặt phòng. Khi cần anh/chị cứ nhắn em nhé.' };
  }

  const phones = [...text.matchAll(PHONE_FIND)].map((m) => m[0]);
  let dates = extractDates(text, today, true); // trong lúc đặt phòng hiểu thêm "ngày mai", "cuối tuần này"
  if (!dates.length && d.checkIn) { const o = checkoutFrom(text, d.checkIn); if (o && o !== d.checkOut) dates = [d.checkIn, o]; }
  if (dates.length && !/\d/.test(n) && /cuoi tuan/.test(n)) errors.push(`Dạ cuối tuần em hiểu là nhận phòng thứ Bảy ${fmtDate(dates[0])}, trả phòng Chủ nhật ${fmtDate(dates[1])} (1 đêm), chưa đúng anh/chị báo em ngày khác nhé.`);
  else if (dates.length === 1 && !/\d/.test(n)) errors.push(`Dạ em ghi nhận ngày ${fmtDate(dates[0])} ạ.`);
  if (dates.length >= 2) { d.checkIn = dates[0]; d.checkOut = dates[1]; }
  else if (dates.length === 1) {
    // Khách nói rõ "nhận phòng ngày …" thì đổi ngày nhận, kể cả khi em đang chờ ngày trả (để thoát khi em giữ nhầm ngày nhận)
    const saysIn = /\bnhan( phong)?\b/.test(n) && !/\btra( phong)?\b/.test(n);
    if (saysIn) { if (d.checkIn !== dates[0] && d.checkOut && d.checkOut <= dates[0]) d.checkOut = undefined; d.checkIn = dates[0]; }
    else if (d.awaiting === 'checkOut' || (d.checkIn && !d.checkOut && d.awaiting !== 'checkIn')) d.checkOut = dates[0];
    else d.checkIn = dates[0];
  }
  if (d.checkIn && d.checkIn < today) { errors.push('Ngày nhận phòng đó đã qua rồi ạ.'); d.checkIn = undefined; }
  if (d.checkIn && d.checkOut && d.checkOut <= d.checkIn) {
    // Nói rõ ngày nhận em đang giữ và cách sửa, khỏi lặp mãi một câu
    errors.push(`Dạ em đang ghi nhận nhận phòng ${fmtDate(d.checkIn)}, ngày trả ${fmtDate(d.checkOut)} lại không sau ngày nhận ạ. Nếu ngày nhận chưa đúng, anh/chị nhắn em "nhận phòng ngày …" để em sửa nhé.`);
    d.checkOut = undefined;
  }
  if (d.checkIn && d.checkOut && (Date.parse(d.checkOut) - Date.parse(d.checkIn)) / 86_400_000 > 30) {
    errors.push('Mỗi yêu cầu tối đa 30 đêm ạ.'); d.checkOut = undefined;
  }

  const dg = guestDelta(text);
  const prevGuests = d.guests;
  const g = extractGuests(text, d.awaiting === 'guests') ?? (dg && d.guests ? d.guests + dg : null);
  if (g != null) {
    if (g < 1 || g > 20) errors.push('Số khách chưa hợp lệ ạ (từ 1 đến 20 khách).');
    else d.guests = g;
  }
  // "đổi kế hoạch, 10 người thuê nguyên căn": chuyển sang nguyên căn, bỏ phòng đang chọn (không hỏi lại số khách)
  if (/nguyen can/.test(n) && !/\b(khong|ko|k|dung|chua|thoi) (thue |lay |dat )?nguyen can\b|\bnguyen can (khong|ko|k|hong|a)\s*\??$|nguyen can (gia|bao nhieu|bn|sao|the nao)/.test(n)) { d.whole = true; delete d.roomId; }
  const room = findRoom(h, text);
  if (room && /\bphong\b|\b(dat|lay|chon|doi (qua|sang))\b/.test(n) && d.whole && !/nguyen can/.test(n)) d.whole = false; // quay lại đặt một phòng
  // Đặt nhiều phòng: "đặt 2 phòng", "lấy thêm Bãi Dứa", "Bãi Trước với Bãi Dứa"
  const km = normalize(text).match(/\b(\d|hai|ba|bon)\s*phong\b/); // câu gốc: bước chuẩn hóa đổi "đặt 2 phòng" thành "đặt phòng"
  const k = km ? NUM_ROOMS[km[1]] ?? +km[1] : 0;
  if (k >= 2 && !d.whole) { d.roomsWanted = Math.min(k, h.rooms.length); delete d.roomsAuto; }
  const named = findRooms(h, text).filter((r) => !/nguyen can/.test(n));
  const addMode = !d.whole && !!d.roomId && (/\b(them|ca|luon ca)\b/.test(n) || (d.roomsWanted ?? 1) > roomsOf(d).length) && !/\b(doi|chuyen|thay|doi qua|doi sang)\b/.test(n);
  if (!d.whole && named.length >= 2) { d.roomId = named[0].id; d.moreRooms = named.slice(1).map((r) => r.id); d.roomsWanted = Math.max(d.roomsWanted ?? 1, named.length); }
  else if (room && !d.whole && addMode && room.id !== d.roomId) { d.moreRooms = [...new Set([...(d.moreRooms ?? []), room.id])].filter((x) => x !== d.roomId); d.roomsWanted = Math.max(d.roomsWanted ?? 1, roomsOf(d).length); }
  else if (room && !d.whole) { const had = !!d.roomId; d.roomId = room.id; if (!addMode && had) { delete d.moreRooms; if ((d.roomsWanted ?? 1) > 1 && k < 2) delete d.roomsWanted; } }
  if (k === 1 && !d.whole) { delete d.moreRooms; delete d.roomsWanted; } // "thôi 1 phòng thôi"
  // Sức chứa: không nhận số khách vượt quá phòng đã chọn (hoặc vượt quá mọi phòng)
  if (d.guests) {
    const picked = roomsOf(d).map((id) => h.rooms.find((r) => r.id === id)).filter(Boolean) as typeof h.rooms;
    const chosen0 = d.roomId && !d.whole ? h.rooms.find((r) => r.id === d.roomId) : null;
    // nhiều phòng: sức chứa = cộng các phòng đã chọn
    const chosen = chosen0 && picked.length > 1 ? { ...chosen0, name: picked.map((r) => r.name).join(' + '), maxGuests: picked.every((r) => r.maxGuests != null) ? picked.reduce((a, r) => a + (r.maxGuests ?? 0), 0) : null } : chosen0;
    const maxAll = d.whole ? wholeCap(h) : Math.max(0, ...h.rooms.map((r) => r.maxGuests ?? 0));
    const c = contactLine(h);
    const more = c ? ` Đoàn đông hơn thì anh/chị liên hệ chủ homestay qua ${c} để sắp xếp nhiều phòng ạ.` : ' Đoàn đông hơn thì anh/chị liên hệ chủ homestay để sắp xếp nhiều phòng ạ.';
    const wantN = Math.max(d.roomsWanted ?? 1, picked.length, 1);
    const pendingRooms = !d.whole && wantN > picked.length && d.guests <= maxAll * wantN; // còn chờ chọn thêm phòng: đủ chỗ khi đủ phòng
    const capEach = Math.max(1, Math.min(...picked.map((r) => r.maxGuests ?? maxAll)));
    const needRooms = Math.ceil(d.guests / capEach);
    if (d.roomsAuto && d.guests <= capEach && picked.length <= 1) { delete d.roomsWanted; delete d.roomsAuto; } // khách giảm số khách: thôi gợi ý thêm phòng
    const hadValid = prevGuests != null && chosen?.maxGuests != null && prevGuests <= chosen.maxGuests;
    if (chosen?.maxGuests != null && d.guests > chosen.maxGuests && !pendingRooms && needRooms <= h.rooms.length && !d.whole && !hadValid) {
      // Ngay từ đầu 4 khách mà Bãi Trước tối đa 2: giữ số khách, đề nghị lấy thêm phòng (hỏi tiếp phòng nào), không bắt khai lại
      d.roomsWanted = needRooms; d.roomsAuto = true;
      errors.push(`${chosen.name} nhận tối đa ${chosen.maxGuests} khách, ${d.guests} khách cần ${needRooms} phòng${wholeCap(h) >= d.guests ? ' (hoặc thuê nguyên căn, nhắn em "thuê nguyên căn")' : ''}.${c ? ` Anh/chị cũng có thể liên hệ chủ homestay qua ${c} để sắp xếp.` : ''}`);
    } else if (chosen?.maxGuests != null && d.guests > chosen.maxGuests && !pendingRooms) {
      const want = d.guests;
      const fit = h.rooms.filter((r) => (r.maxGuests ?? 0) >= want).map((r) => r.name);
      const need = maxAll > 0 ? Math.ceil(want / maxAll) : 0;
      const alt = fit.length ? ` Phòng đủ chỗ cho ${want} khách: ${fit.join(', ')}.`
        : need > 1 ? ` Mỗi phòng bên em tối đa ${maxAll} khách, ${want} khách cần đặt ${need} phòng${wholeCap(h) >= want ? ' hoặc thuê nguyên căn' : ''} ạ.` : '';
      // Đã có số khách hợp lệ thì GIỮ số cũ, không bắt khách khai lại từ đầu
      const keep = prevGuests && prevGuests <= chosen.maxGuests ? prevGuests : undefined;
      errors.push(`${chosen.name} nhận tối đa ${chosen.maxGuests} khách, không đủ chỗ cho ${want} khách ạ.${alt}${more}${keep ? ` Em tạm giữ ${keep} khách như trước, anh/chị muốn đổi phòng${need > 1 ? ', đặt thêm phòng hay thuê nguyên căn' : ''} thì nhắn em nhé.` : ''}`);
      d.guests = keep;
    } else if (!chosen && maxAll > 0 && d.guests > maxAll * (d.whole ? 1 : wantN)) {
      // Giữ số khách hợp lệ trước đó (vd 10 khi khách hỏi đổi lên 11), không bắt khai lại từ đầu
      const keep = prevGuests && prevGuests <= maxAll ? prevGuests : undefined;
      const moreW = c ? ` Nhóm đông hơn thì anh/chị trao đổi trực tiếp với chủ homestay qua ${c} nhé.` : '';
      errors.push(d.whole ? `Thuê nguyên căn nhà ở tối đa ${maxAll} khách, chưa nhận được ${d.guests} khách ạ.${moreW}${keep ? ` Em vẫn giữ ${keep} khách như trước ạ.` : ''}` : `Mỗi phòng bên em nhận tối đa ${maxAll} khách, không đủ chỗ cho ${d.guests} khách ạ.${more}`);
      d.guests = keep;
    }
  }

  if (d.consent && d.known) {
    if (!d.name && d.known.name) d.name = d.known.name;
    if (!d.contact && d.known.contact) d.contact = d.known.contact;
  }
  if (d.consent) {
    if (!d.contact) {
      const email = text.match(EMAIL_FIND)?.[0];
      const c = normalizeContact(phones[0] ?? email ?? '');
      if (c && d.instant && c.includes('@')) errors.push('Dạ đặt phòng cần số điện thoại, anh/chị cho em xin số nhé.');
      else if (c) d.contact = c;
      else if (d.awaiting === 'contact' && (phones.length || email)) errors.push('Số điện thoại/email chưa đúng định dạng ạ.');
      // khách gõ một dãy số nhưng thiếu/thừa chữ số (vd 9 số): báo rõ, không để rơi xuống AI
      else if (d.awaiting === 'contact' && (/[\d@]/.test(text) || (wordCount(text) <= 2 && !/\?/.test(text)))) errors.push('Số điện thoại chưa đúng ạ: cần đủ 10 chữ số, ví dụ 0912345678 (hoặc anh/chị gửi email).');
    }
    if (!d.name && (d.awaiting === 'name' || d.awaiting === 'contact' || phones.length)) {
      const nm = looksLikeName(text.replace(PHONE_FIND, ' ').replace(EMAIL_FIND, ' '));
      if (nm) d.name = nm;
    }
  }

  // Thuê nguyên căn không đặt thẳng được (chưa có giá cả nhà trên lịch): mời liên hệ chủ
  if (d.instant && d.whole) {
    delete d.whole;
    const c = contactLine(h);
    return { consumed: true, errors, prompt: '', ready: false, paused: `Dạ thuê nguyên căn thì anh/chị liên hệ chủ homestay${c ? ` qua ${c}` : ''} để báo giá và giữ cả nhà ạ. Đặt từng phòng thì anh/chị nhắn em đặt ngay được nhé.` };
  }
  if (JSON.stringify(d) !== before) consumed = true;
  if (errors.length) consumed = true;
  const prompt = nextPrompt(d, h);
  return { consumed, errors, prompt, ready: prompt === '', };
}

/** Gợi ý bấm nhanh theo bước đang chờ; rỗng = widget dùng bộ gợi ý mặc định. */
export function quickRepliesFor(d: Draft, h?: Homestay): string[] {
  if (d.cancel?.step === 'confirm') return ['Đồng ý hủy', 'Không hủy'];
  if (!d.active) return [];
  if (d.awaiting === 'consent') return ['Đồng ý', 'Không'];
  if (d.awaiting === 'room') return (h ? h.rooms.map((r) => ({ id: r.id, name: r.name })) : []).filter((r) => !roomsOf(d).includes(r.id)).map((r) => r.name).slice(0, 4); // chỉ phòng chưa chọn
  if (d.awaiting === 'guests') return ['1 khách', '2 khách', '3 khách', '4 khách'];
  return []; // chờ ngày, tên, SĐT: không gợi ý gì, khách muốn dừng thì nhắn "hủy"
}

export interface ChatInput { conversationId?: string | null; message: string; /** Trang "Luồng xử lý" thử một câu: không tính lượt dùng, không báo Platform, không tạo yêu cầu đặt phòng. */ dryRun?: boolean; /** Khách tự chọn thời gian chờ trước câu đệm (ms, 0 = tắt). Không gửi thì lấy theo Platform, rồi mặc định 5 giây. */ fillerAfterMs?: number | null }

export const FILLER_DEFAULT_MS = 5000;
export const FILLER_DEFAULT_TEXT = 'Dạ anh/chị đợi em một chút nhé, em đang xem ạ.';
/** Thời gian chờ câu đệm: payload của khách > cấu hình theo key ở Platform > 5 giây. */
export function fillerDelay(input: ChatInput, intent: { fillerAfterMs?: number | null } | null): number {
  const v = input.fillerAfterMs ?? intent?.fillerAfterMs ?? FILLER_DEFAULT_MS;
  return Math.max(0, Math.min(30_000, Number(v) || 0));
}

// Cache câu trả lời của AI: cùng câu hỏi + cùng ngữ cảnh đưa cho model (dữ liệu homestay, kịch bản, ngày) + chưa có lịch sử thì trả lại ngay.
// Khóa gồm cả system prompt nên sửa dữ liệu/kịch bản ở admin là tự hết hiệu lực.
const ANSWER_TTL_MS = 6 * 3600_000, ANSWER_MAX = 300;
const answerCaches = new WeakMap<object, Map<string, { text: string; exp: number }>>(); // mỗi CSDL một cache
const cacheOf = (db: object) => { let m = answerCaches.get(db); if (!m) answerCaches.set(db, m = new Map()); return m; };
const cacheGetA = (db: object, k: string) => { const c = cacheOf(db), e = c.get(k); if (!e) return null; if (Date.now() > e.exp) { c.delete(k); return null; } c.delete(k); c.set(k, e); return e.text; };
const cacheSetA = (db: object, k: string, text: string) => { const c = cacheOf(db); c.set(k, { text, exp: Date.now() + ANSWER_TTL_MS }); if (c.size > ANSWER_MAX) c.delete(c.keys().next().value!); };
export const clearAnswerCache = (db: object) => cacheOf(db).clear();

export async function handleChat(ctx: ChatCtx, input: ChatInput, onDelta?: (chunk: string) => void, onFiller?: (text: string) => void): Promise<ChatResult> {
  const { cfg, db, clock } = ctx;
  const message = (input.message ?? '').toString().trim();
  if (!message) throw new HttpError(400, 'empty_message', 'Tin nhắn trống');
  if (message.length > cfg.maxMessageChars) throw new HttpError(400, 'message_too_long', `Tin nhắn tối đa ${cfg.maxMessageChars} ký tự`);
  if (usageToday(db, cfg, clock).chats >= effectiveDailyLimit(db, cfg.dailyChatLimit)) {
    throw new HttpError(429, 'daily_limit', 'Hôm nay trợ lý đã đạt giới hạn tin nhắn. Vui lòng liên hệ trực tiếp chủ homestay.');
  }

  const h = getHomestay(db);
  const ts = nowISO(clock);
  let convId = input.conversationId || null;
  if (convId) {
    const c = loadConversation(db, convId);
    if (c.msg_count >= cfg.maxMessagesPerConversation) throw new HttpError(429, 'conversation_limit', 'Cuộc trò chuyện đã đạt giới hạn tin nhắn. Vui lòng bắt đầu phiên mới hoặc liên hệ chủ homestay.');
  } else {
    convId = newId();
    db.prepare('INSERT INTO conversations(id, created_at, updated_at) VALUES(?,?,?)').run(convId, ts, ts);
  }
  const conv = loadConversation(db, convId);
  const draft: Draft = JSON.parse(conv.draft || '{}');
  let state = conv.state;
  let lastBooking = conv.last_booking_id;
  let bookingRequestId: string | null = null;

  const userMsgId = Number(db.prepare('INSERT INTO messages(conversation_id, role, content, created_at) VALUES(?,?,?,?)').run(convId, 'user', message, ts).lastInsertRowid);
  traceStore.enterWith({ conv: convId, turn: String(userMsgId) }); // từ đây mọi request gửi Platform mang mã hội thoại + lượt
  if (!input.dryRun) bumpUsage(db, cfg, clock, 0, 0, 1);

  const t0 = Date.now();
  // Đo từng chặng để admin thấy chậm ở đâu: crm (lịch/đơn), retrieve (tìm đoạn liên quan, gồm embedding), llm (model), còn lại là code
  const tm: Record<string, number> = {};
  const T = async <X>(k: string, fn: () => Promise<X>): Promise<X> => { const a = Date.now(); try { return await fn(); } finally { tm[k] = (tm[k] ?? 0) + (Date.now() - a); } };
  // Ý định từ Platform, chạy song song: không chờ, không đổi câu trả lời; có kết quả thì ghi vào tin trả lời để so với bộ định tuyến
  const intentP = classifyRemote(cfg, message, ctx.fetchImpl ?? fetch);
  // Câu đệm: trả lời lâu quá N giây mà chưa có chữ nào thì gửi một câu chờ theo ý định (không hứa hẹn gì, không lưu vào lịch sử)
  let emitted = false, finished = false, fillerTimer: ReturnType<typeof setTimeout> | undefined;
  const userDelta = onDelta;
  if (onDelta) onDelta = (c: string) => { if (c) emitted = true; userDelta!(c); };
  if (onFiller && input.fillerAfterMs !== 0) {
    void intentP.then((it) => {
      const delay = fillerDelay(input, it);
      if (finished || delay <= 0) return;
      fillerTimer = setTimeout(() => { if (!finished && !emitted) onFiller((it && it.level !== 'low' && it.filler) || FILLER_DEFAULT_TEXT); }, Math.max(0, delay - (Date.now() - t0)));
      fillerTimer.unref?.();
    });
  }
  const scripts = getScripts(db);
  let cards: RoomCards | undefined;
  let gaveContact: string | null = null; // lượt này khách tự đưa SĐT/email
  let forgot = false; // lượt này khách bảo xóa tên/SĐT
  let nluBook = false; // AI hiểu ra ý đặt phòng: bên ngoài mở luồng đặt
  let source = 'llm'; // tầng đã trả lời câu này
  const n = fixTypos(message); // bỏ dấu + sửa lỗi gõ nhẹ ('phonhf' -> 'phong')
  const today = todayISO(cfg, clock);
  const handoffObj = { phone: h.contact.phone, zaloUrl: h.contact.zaloUrl };
  let handoff = false;
  let humanRequested = false;
  let degraded = false;
  let reply: string;
  const focusRoom = draft.focusRoom; delete draft.focusRoom; // chỉ giữ một lượt

  const unk = () => unknownReply(h, scripts.replies.unknown);
  // Khách đã chọn phòng (lúc tra lịch/đặt) rồi hỏi WC, view, tiện nghi mà không nói tên phòng: trả lời cho đúng phòng đó
  const pinned = (q: string, raw: string, whole = raw) => {
    const r = draft.roomId && !findRoom(h, whole) && !/\bnao\b|cac phong|may phong|phong khac/.test(fixTypos(whole)) && /(ve sinh|\bwc\b|toilet|\bview\b|nhin ra|giuong|ban cong|may chieu|ban lam viec|tu lanh|tivi|may lanh|nuoc nong|bon tam|giat say)/.test(q) ? h.rooms.find((x) => x.id === draft.roomId) : undefined;
    return r ? dataAnswer(h, `${fixTypos(r.name)} ${q}`, true, `${r.name} ${raw}`) : null;
  };
  const answerQuestion = async (): Promise<string> => {
    if (SECRET_Q.test(n) && !/wifi/.test(n)) { source = 'secret'; return 'Dạ em không thể chia sẻ thông tin hệ thống hay khóa truy cập ạ. Em có thể giúp anh/chị về phòng, giá, chính sách hoặc đặt phòng nhé.'; }

    // Thuê nguyên căn có kèm ngày ("bao nguyên cái nhà cuối tuần sau"): mục nguyên căn + lịch trống của tất cả phòng
    if (/nguyen can/.test(n) && !draft.active) {
      const ds = extractDates(message, today, true);
      const f = h.faq.find((x) => normalize(x.question + ' ' + x.answer).includes('nguyen can'));
      if (ds.length >= 2 && f) {
        try {
          const av = await T('crm', () => checkAvailability(db, ds[0], ds[1], null, fetchImpl, ctx.crm));
          const free = av.rooms.filter((r) => r.available);
          const g = extractGuests(message, false);
          if (g) draft.guests = g;
          draft.checkIn = ds[0]; draft.checkOut = ds[1];
          source = av.source === 'crm' ? 'crm' : 'avail_local';
          const cal = free.length === av.rooms.length ? `cả ${av.rooms.length} phòng đang trống theo lịch` : free.length ? `còn trống ${free.length}/${av.rooms.length} phòng (${free.map((r) => r.name).join(', ')}), nên chưa thuê nguyên căn được trọn vẹn` : 'các phòng đều đã kín';
          const c = contactLine(h);
          return `Dạ ${lowerHead(h, f.answer)}\n\n${fmtDate(ds[0])} → ${fmtDate(ds[1])} (${av.nights} đêm${g ? `, ${g} khách` : ''}): ${cal}. Đây chưa phải giữ chỗ${c ? `, giá nguyên căn và giữ chỗ anh/chị trao đổi với chủ homestay qua ${c} nhé` : ', chủ homestay sẽ xác nhận lại ạ'}.`;
        } catch { /* không tra được lịch: trả mục nguyên căn như thường */ }
      }
    }
    // ---- Định tuyến: câu nào trả lời được bằng code thì không gọi AI ----
    const R = scripts.routing;
    if (R.smalltalk) {
      const st = classifySmallTalk(message);
      if (st) { source = 'smalltalk'; return st === 'greeting' ? (scripts.replies.greeting.trim() || h.greeting) : scripts.replies[st]; }
    }
    if (R.spam) {
      const recent = (db.prepare("SELECT content FROM messages WHERE conversation_id = ? AND role = 'user' ORDER BY id DESC LIMIT 4").all(convId) as { content: string }[]).map((r) => r.content);
      const why = spamReason(message, recent.slice(1));
      if (why === 'flood') { const again = dataAnswer(h, n, true, message); if (again) { source = 'data_repeat'; return 'Dạ em gửi lại thông tin ạ:\n' + again.text.replace(/^Dạ\s+/, ''); } }
      if (why) { source = 'spam'; return scripts.replies.spam; }
    }
    if (R.data) {
      const isLabel = h.widget.quickReplies.some((q) => fixTypos(q) === n);
      // Câu dài vẫn cho qua tầng dữ liệu nếu là chê đắt / cân nhắc / nguyên căn (khách hay nói dài ở các ý này)
      // Đang so 2 phòng, câu sau không nói tên ("phòng nào rẻ hơn, cuối tuần thì sao"): áp lại cặp phòng đó
      if (draft.compare?.length && !findRoom(h, message) && /(re hon|dat hon|nao re|nao dat|nao hon|cuoi tuan|ngay le|khac|nen chon|chon phong nao|cai nao)/.test(n) && !/cho khac/.test(n)) {
        const names = draft.compare.map((id) => h.rooms.find((r) => r.id === id)?.name).filter(Boolean).join(' với ');
        const c = dataAnswer(h, `${fixTypos(names)} ${n}`, true, `${names} ${message}`);
        if (c?.kind === 'compare') { source = 'data'; return c.text; }
      }
      const familyQ = CHILD.test(normalize(message)) && /(o chung|chung phong|ngu chung|o duoc|tinh tien|phu thu|tinh phi|mat phi|du cho|1 phong)/.test(normalize(message));
      const whole = dataAnswer(h, n, true, message);
      const multi = !familyQ && wordCount(message) > 9 && splitClauses(message).length >= 2 && !['room_facts', 'price_objection', 'compare', 'family', 'group', 'capacity'].includes(whole?.kind ?? ''); // câu dài nhiều ý: để khối tách ý bên dưới trả lời đủ
      if (isLabel || wordCount(message) <= 9 || findRooms(h, message).length >= 2 || NEARBY_Q.test(n) || WEEKEND_PRICE_Q.test(n) || whole?.kind === 'capacity' || (!multi && (/(mac qua|dat qua|re hon|cho khac|suy nghi|hoi lai|nguyen can|may chieu|ban lam viec)/.test(n) || /(bon tam|tu lanh|ban cong|tivi|may lanh|nuoc nong|giat say|san thuong|ve sinh|\bwc\b|rong nhat|dien tich)/.test(n) || (CHILD.test(normalize(message)) && /(o chung|chung phong|ngu chung|o duoc|tinh tien|phu thu|tinh phi|mat phi|du cho|1 phong)/.test(normalize(message)))))) {
        const a = pinned(n, message) || dataAnswer(h, n, true, message);
        if (a?.kind === 'compare') draft.compare = findRooms(h, message).slice(0, 3).map((r) => r.id);
        if (a) { source = isLabel ? 'label' : 'data'; cards = a.cards; return a.text; }
      }
    }
    // Câu gộp nhiều ý ("có bếp không, giá bao nhiêu, đậu ô tô được không"): tách từng ý, MỖI ý đều trả lời được bằng dữ liệu thì ghép lại, khỏi gọi AI.
    // Chỉ cần một ý không khớp là bỏ cả nhóm để AI xử lý như cũ (không trả lời thiếu ý).
    if (R.data && wordCount(message) > 4) {
      const parts = splitClauses(message).filter((x) => { const f = fixTypos(x); if (/^(e|em|a|anh|chi|c|hi|hello|alo|chao|oi|ui|ua|ê|ơi)( (e|em|oi|a|anh|chi|nha|nhe|ban))*$/.test(f) || /^(ê|ơi|ê e|alo|hi|hello)$/i.test(x.trim())) return false; return !((BOOK_NEG.test(f) || /^(minh |toi |em )?chi (muon )?hoi( thoi)?$/.test(f)) && wordCount(x) <= 5 && !dataAnswer(h, f, true, x)); });
      if (parts.length >= 2 && parts.length <= 4) {
        const named = findRoom(h, message); // tên phòng nói ở ý trước áp cho ý sau ("Bãi Dứa có máy chiếu k? wc riêng hả")
        const outs = parts.map((x) => pinned(fixTypos(x), x, message) || (named && !findRoom(h, x) ? dataAnswer(h, `${fixTypos(named.name)} ${fixTypos(x)}`, true, `${named.name} ${x}`) : null) || dataAnswer(h, fixTypos(x), true, x));
        if (outs.every(Boolean)) {
          const uniq: string[] = [];
          for (const o of outs as { text: string }[]) { const t = o.text.replace(/^Dạ\s+/, ''); if (!uniq.includes(t)) uniq.push(t); }
          source = 'data_multi';
          const ASK = /\s*Anh\/chị hỏi chủ homestay qua [^.]*(nhé|ạ)\.?/g;
          const asks = uniq.join(' ').match(ASK);
          const body = uniq.map((t) => t.replace(ASK, '').trim()).filter(Boolean).map((t, i) => (i ? t[0].toUpperCase() + t.slice(1) : lowerHead(h, t)));
          return 'Dạ ' + body.join('\n\n') + (asks ? ' ' + asks.at(-1)!.trim() : '');
        }
        // Trả được phần lớn, chỉ thiếu 1 ý (vd "chỗ hát karaoke"): trả các ý có dữ liệu, nói rõ ý còn thiếu, KHÔNG đẩy cả câu sang AI
        const miss = parts.filter((_, i) => !outs[i]);
        if (miss.length === 1 && outs.filter(Boolean).length >= 1 && wordCount(miss[0]) <= 6 && !/\b(sao|the nao|nen|bao nhieu|nhan|lam|giup|duoc khong|may|nao|dau|ai|khi nao|neu|thi|gia su|tang)\b/.test(fixTypos(miss[0])) && (/\bco\b/.test(fixTypos(miss[0])) || /\bco\b/.test(fixTypos(parts[parts.indexOf(miss[0]) - 1] ?? '')))) {
          const tidy = (t: string) => t.replace(/[?.!,\s]+$/, '').replace(/(\s+(không|ko|k|hông|hok|chưa|hả|nhỉ|ạ|e|em|a|nha|nhé|vậy|v))+$/i, '').trim();
          const what0 = (fixTypos(miss[0]).match(/\bco (.+?)( (khong|ko|k|hong|chua|ha|nhi|e|em|a))*$/)?.[1] ? miss[0].replace(/^.*?\bcó\s+/i, '') : miss[0]);
          const what = tidy(what0);
          const got = [...new Set((outs.filter(Boolean) as { text: string }[]).map((o) => o.text.replace(/^Dạ\s+/, '')))];
          const c = contactLine(h);
          source = 'data_multi';
          return 'Dạ ' + got.map((t, i) => (i ? t[0].toUpperCase() + t.slice(1) : lowerHead(h, t))).join('\n\n') + `\n\nCòn "${what}" thì em chưa có thông tin chính thức ạ${c ? `, anh/chị hỏi chủ homestay qua ${c} giúp em nhé` : ''}.`;
        }
      }
    }
    // Khách tự để lại SĐT (chưa đặt gì, không kèm câu hỏi): xác nhận đã nhớ, hỏi ngày để tra lịch
    if (gaveContact && !draft.active && !/\?/.test(message) && !INFO_MID.test(n) && wordCount(message) <= 16) {
      source = 'contact_noted';
      if (!draft.checkIn) draft.availAsk = true;
      return `Dạ em ghi nhận số ${gaveContact}${draft.guests ? ` và ${draft.guests} khách` : ''} ạ. Khi anh/chị muốn đặt, em sẽ hỏi trước rồi mới dùng số này, anh/chị khỏi nhập lại. ${draft.checkIn ? 'Anh/chị muốn đặt phòng nào ạ?' : 'Anh/chị dự định đi ngày nào để em kiểm tra phòng trống ạ?'}`;
    }
    // Khách chỉ kể số người ("nhà a 2 vợ chồng với 1 bé, tính đi Vũng Tàu"): ghi nhận, báo sức chứa nếu vượt, hỏi ngày. Không để AI đoán
    const gSaid = extractGuests(message, false);
    if (gSaid && !draft.active && !/\?/.test(message) && !/\b(k|ko|khong|hong|khg|chua|nao|sao|gi|nhi|ha|dc|duoc)( e| em| a| ah| nhe)?$/.test(n) && !/co phong|phong nao|con cho|du (phong|cho)/.test(n) && !INFO_MID.test(n) && !AVAIL_Q.test(n) && !isBookIntent(n) && !extractDates(message, today, true).length && wordCount(message) <= 20) {
      // Vừa tra phòng trống theo ngày (chưa đặt): khách nói thêm số người thì tra lại đúng ngày đó, không hỏi lại ngày
      if (draft.checkIn && draft.checkOut && draft.checkIn >= today) { const again = await availAnswer([draft.checkIn, draft.checkOut], !!draft.availGuess); if (again) return again; }
      source = 'guests_noted';
      const cap = Math.max(0, ...h.rooms.map((r) => r.maxGuests ?? 0));
      const kid = CHILD.test(normalize(message)) || /\b(be|chau)\b(?! boi)/.test(n);
      const capNote = cap && gSaid > cap ? ` Mỗi phòng bên em đang ghi tối đa ${cap} khách nên nhà mình có thể cần ${Math.ceil(gSaid / cap)} phòng${kid ? `, còn bé ở chung được không thì anh/chị hỏi chủ homestay${contactLine(h) ? ' qua ' + contactLine(h) : ''} giúp em` : ''} ạ.` : '';
      if (!draft.checkIn) draft.availAsk = true;
      // Đã biết ngày nhận (khách nói ở câu trước): chỉ hỏi ngày trả, không hỏi lại "đi ngày nào"
      if (draft.availIn) return `Dạ em ghi nhận nhà mình ${gSaid} người${kid ? ' (tính cả bé)' : ''}, nhận phòng ${fmtDate(draft.availIn)} ạ.${capNote} Anh/chị trả phòng ngày nào để em kiểm tra phòng trống nhé?`;
      return `Dạ em ghi nhận nhà mình ${gSaid} người${kid ? ' (tính cả bé)' : ''} ạ.${capNote} Anh/chị dự định đi ngày nào để em kiểm tra phòng trống nhé?`;
    }
    // Chưa đặt gì mà khách nói "chưa đồng ý / chỉ xem giá thôi / không đặt nữa": trấn an bằng câu có sẵn, không gọi AI
    if (!draft.active && !lastBooking && !/\?/.test(message) && wordCount(message) <= 12 && (PAUSE.test(n) || BOOK_NEG.test(n) || /\b(khong|ko|thoi|chua) (dat|book)( nua)?\b|\bthoi (khong|ko) dat\b/.test(n))) {
      source = 'not_booking';
      return 'Dạ vâng ạ, em chưa lưu thông tin gì của anh/chị và cũng chưa tạo yêu cầu đặt phòng nào. Anh/chị cần xem thêm phòng hay giá cứ nhắn em nhé.';
    }
    // Gõ bậy ("dábdklajsbnd"): hỏi lại, không đoán ý (AI hay đoán thành hỏi giá)
    if (isGibberish(message)) { source = 'gibberish'; return 'Dạ em chưa hiểu ý anh/chị ạ. Anh/chị nhắn lại giúp em nhé, ví dụ: "xem các phòng", "giá phòng", "còn phòng 15/6 không".'; }
    // Không liên quan homestay (thời tiết, toán, thơ...): trả lời có sẵn, không gọi AI
    if (!classifySmallTalk(message) && isOffTopic(n)) { source = 'offtopic'; return scripts.replies.offtopic; }
    // Cách B: AI chỉ hiểu ý → luật trả lời bằng dữ liệu. Không ra được câu nào thì mới để AI tự viết như cũ.
    if (nluOn) {
      const u = await T('nlu', () => understand(cfg, message, fetchImpl));
      if (u?.nlu) {
        if (u.nlu.y.includes('gap_nguoi') || u.nlu.y.includes('phan_nan')) {
          handoff = true; source = 'nlu'; humanRequested = true;
          const c = contactLine(h);
          return u.nlu.y.includes('phan_nan') ? `Dạ em xin lỗi vì trải nghiệm chưa tốt của anh/chị ạ. Em đã ghi nhận để chủ homestay xử lý${c ? `, anh/chị liên hệ trực tiếp qua ${c} để được hỗ trợ nhanh nhất nhé` : ''}.` : `Dạ em đã ghi nhận để chủ homestay biết anh/chị cần gặp người${c ? `, anh/chị có thể liên hệ trực tiếp qua ${c}` : ''} ạ.`;
        }
        if (u.nlu.y.includes('dat_phong') && !u.nlu.gia_dinh && !draft.active) {
          const r = u.nlu.phong ? findRoom(h, u.nlu.phong) : null;
          if (r) draft.roomId = r.id;
          nluBook = true; return '';
        }
        if (u.nlu.so_khach && u.nlu.so_khach <= 20) draft.guests = u.nlu.so_khach;
        const xs = await answersFrom(u.nlu);
        if (xs.length) { source = 'nlu'; return 'Dạ ' + xs.join('\n\n'); }
      }
    }
    if (!ctx.llm) {
      const a = mockAnswer(h, message);
      source = 'mock';
      if (a.handoff) handoff = true;
      return a.handoff ? unk() : a.text;
    }
    try {
      // Chỉ đưa cho AI những lượt chính AI đã trả lời; câu mẫu của code (chào, đặt phòng, dữ liệu...) làm model nhỏ bắt chước
      const rows = (db.prepare('SELECT role, content, source FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?').all(convId, cfg.maxHistory) as any[]).reverse();
      const hist: any[] = [];
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i], nx = rows[i + 1];
        if (r.role === 'user' && nx && nx.role === 'assistant' && nx.source && !['llm', 'llm_error', 'llm_guard', 'cache'].includes(nx.source)) { i++; continue; }
        if (r.role === 'assistant' && r.source && !['llm', 'llm_error', 'llm_guard', 'cache'].includes(r.source)) continue;
        hist.push(r);
      }
      const ci = customerInfo(draft, h); // tra thông tin khách đã cho trước khi đưa vào AI
      const ciLine = customerLine(ci);
      const draftNote = (draft.active ? `\nĐang trong luồng đặt phòng, hệ thống sẽ tự hỏi tiếp bước còn thiếu.` : '') +
        (ciLine ? `\nThông tin khách đã cho trong cuộc chat (dùng lại, KHÔNG hỏi lại): ${ciLine}.` : '');
      const dateNote = /(hom nay|ngay mai|tuan|thang|cuoi tuan|le |tet)/.test(n) ? `\n\nNgày hôm nay: ${today}` : '';
      // Chỉ đưa vài đoạn liên quan tới câu hỏi (prompt ngắn: model nhỏ đỡ rối, chạy CPU đọc nhanh hơn).
      // Tìm kết hợp: vector (hiểu ý) + từ khóa tại máy (khớp đúng tên, con số), trộn bằng RRF; không có kết quả nào mới đưa toàn bộ dữ liệu.
      const hits = await T('retrieve', () => hybridRetrieve(cfg, db, h, message, 4, fetchImpl));
      // Code tra dữ kiện trước, model chỉ diễn đạt lại: ít token phải sinh, ít bịa số
      const fact = dataAnswer(h, n, false, message);
      const factNote = fact ? `Dữ kiện đã tra bằng hệ thống (chính xác, dùng đúng số liệu này): ${fact.text}` : '';
      const note = fact ? draftNote + '\nTrả lời tự nhiên, tối đa 2 câu, dựa trên dữ kiện đã tra.' : draftNote;
      const related = [...(factNote ? [factNote] : []), ...hits.map((x) => x.text)];
      const system = hits.length || fact
        ? composeSystem({ persona: scripts.persona, notes: scripts.llmNotes, core: coreContext(h), related, draftNote: note, dateNote })
        : composeSystem({ persona: scripts.persona, notes: scripts.llmNotes, core: buildContext(h), draftNote: note, dateNote });
      const ck = hist.length === 1 && !draft.active ? `${n}\u0000${createHash('sha1').update(JSON.stringify(h)).digest('hex')}\u0000${system}` : null;
      const cached = ck ? cacheGetA(db, ck) : null;
      if (cached) { source = 'cache'; onDelta?.(cached); return cached; }
      const r = await T('llm', () => ctx.llm!.generate(system, hist, onDelta));
      if (!input.dryRun) bumpUsage(db, cfg, clock, r.inputTokens, r.outputTokens);
      const bare = /^chua co thong tin( xac nhan)?[.! ]*$/.test(normalize(r.text ?? '')); // model nhỏ hay chỉ lặp đúng cụm này
      const safe = r.text && !bare ? guardReply(r.text) : null;
      if (!safe || badMoney(h, safe)) { handoff = true; source = 'llm_guard'; return unk(); }
      if (ck) cacheSetA(db, ck, safe);
      return safe;
    } catch (e) {
      console.warn('[llm] lỗi:', (e as Error).message);
      degraded = true; handoff = true; source = 'llm_error';
      const c = contactLine(h);
      return `Dạ xin lỗi, hiện em đang gặp sự cố kỹ thuật nên chưa trả lời được.${c ? ` Anh/chị vui lòng liên hệ chủ homestay qua ${c} nhé.` : ' Anh/chị vui lòng thử lại sau ít phút.'}`;
    }
  };

  const fetchImpl = ctx.fetchImpl ?? fetch;
  const money = (r: { total?: number | null }) => (r.total ? `, khoảng ${vnd(r.total)}` : '');

  // Hỏi phòng trống/giá theo ngày: tra CRM (hoặc dữ liệu chat nếu chưa nối CRM) rồi trả thẳng, không nhờ AI đoán
  // force: khách chỉ hỏi "mai còn phòng không" (mới có ngày nhận): tra luôn 1 đêm, không bắt khai ngày trả, số khách trước
  // guessed: ngày trả do em tự đoán (khách mới nói ngày nhận) → mời khách nói thêm số đêm; khách đã nói đủ ngày thì không
  const availAnswer = async (force?: [string, string], guessed: boolean = !!force): Promise<string | null> => {
    if (!force && WEEKEND_PRICE_Q.test(n) && !/cuoi tuan (nay|toi|sau|nua)|\d{1,2}\s*[\/.-]\s*\d{1,2}/.test(n)) return null;
    let ds = force ?? extractDates(message, today, !!draft.availAsk || AVAIL_ONLY.test(n) || AVAIL_YN.test(n));
    if (!ds.length && draft.availAsk && draft.availIn) { const o = checkoutFrom(message, draft.availIn); if (o) ds = [draft.availIn, o]; }
    if (ds.length === 1 && draft.availAsk && draft.availIn && ds[0] <= draft.availIn && !/\d{1,2}\/\d{1,2}\/\d{2,4}/.test(message)) {
      const alt = draft.availIn.slice(0, 4) + ds[0].slice(4); // "10/1" sau "8/1/2027": cùng năm với ngày nhận
      if (alt > draft.availIn) ds = [alt];
    }
    if (ds.length === 1 && draft.availAsk && draft.availIn && ds[0] > draft.availIn) ds = [draft.availIn, ds[0]]; // khách chỉ nói thêm ngày trả
    // "thứ 7 này có phòng không em": mới có một ngày → tra tạm 1 đêm (nói rõ là đang đoán), không để AI liệt kê phòng
    if (ds.length === 1 && !force && !draft.active && !draft.availAsk && AVAIL_Q.test(n) && !BOOK_STRONG.test(n)) { ds = [ds[0], addDay(ds[0], 1)]; guessed = true; }
    if (ds.length < 2 || (!force && (!(AVAIL_Q.test(n) || draft.availAsk) || BOOK_STRONG.test(n)))) return null;
    if (ds[1] > ds[0] && nightsBetween(ds[0], ds[1]) > 30) {
      // "ngày 5/12" khi đã nhận phòng 2/1: nói rõ hai ngày em đang hiểu để khách sửa, không lẳng lặng đổi ngày nhận
      source = 'avail_ask';
      return `Dạ em đang hiểu là nhận phòng ${fmtDate(ds[0])}, trả phòng ${fmtDate(ds[1])} (${nightsBetween(ds[0], ds[1])} đêm), quá 30 đêm cho một yêu cầu ạ. Anh/chị xem lại giúp em ngày trả phòng nhé?`;
    }
    const sameAsGuess = !force && !!draft.availGuess && draft.checkIn === ds[0] && draft.checkOut === ds[1]; // "Mốt a về" trúng đúng ngày em vừa tạm tính
    delete draft.availAsk; delete draft.availIn; delete draft.availGuess;
    const g = extractGuests(message, false) ?? draft.guests ?? null;
    let av: AvailResult;
    try { av = await T('crm', () => checkAvailability(db, ds[0], ds[1], g, fetchImpl, ctx.crm)); } catch { return null; }
    source = av.source === 'crm' ? 'crm' : 'avail_local';
    draft.checkIn = ds[0]; draft.checkOut = ds[1]; if (g) draft.guests = g; // nếu khách đặt tiếp thì khỏi hỏi lại
    const line1 = (r: (typeof av.rooms)[number]) => `• ${r.name}: ` + (!r.available ? 'đã kín' : r.fitsGuests === false ? `trống nhưng chỉ nhận tối đa ${r.maxGuests} khách` : `còn trống${money(r)}`);
    const prevAsk = ds.length === 2 && !extractDates(message, today).slice(1).length; // chỉ nói thêm ngày trả: giữ phòng đã hỏi
    const want = findRoom(h, message) ?? (prevAsk && draft.roomId ? h.rooms.find((r) => r.id === draft.roomId) ?? null : null);
    const mine = want ? av.rooms.filter((r) => r.roomId === want.id) : [];
    const others = want ? av.rooms.filter((r) => r.roomId !== want.id && r.available && r.fitsGuests !== false).map((r) => r.name) : [];
    if (want) draft.roomId = want.id;
    if (sameAsGuess && !want) {
      const fr = av.rooms.filter((r) => r.available && r.fitsGuests !== false).map((r) => r.name);
      return `Dạ vậy là ${fmtDate(ds[0])} → ${fmtDate(ds[1])} (${av.nights} đêm${g ? `, ${g} khách` : ''}), đúng như em vừa xem ạ. ` + (fr.length ? `Còn trống: ${fr.join(', ')}. Anh/chị muốn đặt phòng nào ạ?` : 'Ngày này các phòng đều đã kín, anh/chị đổi ngày giúp em nhé.');
    }
    const lines = mine.length ? [...mine.map(line1), ...(others.length ? [`Các phòng khác còn trống: ${others.join(', ')}.`] : [])] : av.rooms.map(line1);
    const head = `Dạ theo ${av.source === 'crm' ? 'lịch hiện tại' : 'những yêu cầu em ghi nhận qua chat (chưa nối lịch thật)'}, ${fmtDate(ds[0])} → ${fmtDate(ds[1])} (${av.nights} đêm${g ? `, ${g} khách` : ''}):`;
    const capMax = Math.max(0, ...av.rooms.map((r) => r.maxGuests ?? 0));
    const freeAll = av.rooms.filter((r) => r.available);
    if (g && capMax && g > capMax && freeAll.length) {
      const need = Math.ceil(g / capMax);
      lines.push(freeAll.length >= need
        ? `Nhà mình ${g} người có thể đặt ${need} phòng (mỗi phòng tối đa ${capMax} khách), các phòng còn trống: ${freeAll.map((r) => r.name).join(', ')}.`
        : `Nhà mình ${g} người cần ${need} phòng nhưng chỉ còn ${freeAll.length} phòng trống: ${freeAll.map((r) => r.name).join(', ')}.`);
    }
    const tail = guessed && av.nights === 1
      ? 'Em đang xem 1 đêm. Anh/chị ở mấy đêm hay đi mấy người thì nhắn em, em xem lại cho đúng nhé.'
      : want && mine.some((r) => r.available && r.fitsGuests !== false) ? `Đây chưa phải giữ chỗ, chủ homestay sẽ xác nhận lại. Anh/chị muốn đặt ${want.name} thì nhắn em nhé.`
      : want && av.rooms.some((r) => r.available && r.fitsGuests !== false) ? `${want.name} đã kín ngày này ạ. Anh/chị muốn xem phòng khác còn trống ở trên, hoặc đổi ngày thì nhắn em nhé.` : 'Đây chưa phải giữ chỗ, chủ homestay sẽ xác nhận lại. Anh/chị muốn đặt phòng nào ạ?';
    if (guessed && av.nights === 1) { draft.availAsk = true; draft.availIn = ds[0]; draft.availGuess = true; } // khách nói thêm "ở 2 đêm", "trả ngày 5" thì tra lại từ cùng ngày nhận
    const full = `${head}\n${lines.join('\n')}\n${tail}`;
    // Thẻ phòng: chỉ phòng còn trống; phòng kín/không đủ chỗ vẫn nói bằng chữ ở phần mở đầu
    const shown = mine.length ? mine.filter((r) => r.available && r.fitsGuests !== false).map((r) => r.roomId).concat(av.rooms.filter((r) => r.roomId !== want!.id && r.available && r.fitsGuests !== false).map((r) => r.roomId)) : null;
    const busy = av.rooms.filter((r) => !r.available || r.fitsGuests === false).map(line1);
    const c = availCards(h, av, shown, busy.length ? `${head}\n${busy.join('\n')}\nCác phòng còn trống:` : `${head} các phòng còn trống:`, tail);
    if (c) cards = c;
    return full;
  };

  // Cách B: từ kết quả AI hiểu câu → trả lời TỪNG ý bằng luật dữ liệu (AI không viết số liệu). Hỏi giá khi đã có ngày → tổng theo lịch.
  const answersFrom = async (x: Nlu): Promise<string[]> => {
    const out: string[] = [];
    for (const { y, q } of toCanonical(x)) {
      if (y === 'hoi_gia' && draft.checkIn && draft.checkOut) {
        const want = x.phong ? findRoom(h, x.phong) : draft.roomId ? h.rooms.find((r) => r.id === draft.roomId) ?? null : null;
        try {
          const av = await T('crm', () => checkAvailability(db, draft.checkIn!, draft.checkOut!, draft.guests ?? null, fetchImpl, ctx.crm));
          const pick = av.rooms.filter((r) => (want ? r.roomId === want.id : true) && r.total);
          if (pick.length) { out.push(`${fmtDate(draft.checkIn)} → ${fmtDate(draft.checkOut)} (${av.nights} đêm), giá tham khảo:\n` + pick.map((r) => `• ${r.name}: tổng khoảng ${vnd(r.total!)}`).join('\n')); continue; }
        } catch { /* không tra được lịch: dùng đơn giá bên dưới */ }
      }
      const a = dataAnswer(h, q, false, q);
      if (a) { const t = a.text.replace(/^Dạ\s+/, ''); out.push(t[0].toUpperCase() + t.slice(1)); }
    }
    if (!draft.active && !draft.checkIn && !draft.availAsk && (x.y.some((i) => i === 'hoi_phong_trong' || i === 'hoi_phong_cho_so_nguoi') || AVAIL_ONLY.test(n)) && out.length) {
      draft.availAsk = true;
      out.push('Anh/chị đi ngày nào (nhận và trả phòng) để em kiểm tra lịch trống ạ?');
    }
    const bullets = (t: string) => t.split('\n').filter((l) => l.startsWith('•'));
    const u = [...new Set(out)].filter((t, i, a) => { const b = bullets(t); return !b.length || !a.slice(0, i).some((p) => b.every((l) => bullets(p).includes(l))); });
    if (u.length) u[0] = u[0][0].toLowerCase() + u[0].slice(1); // đứng sau chữ "Dạ"
    return u;
  };
  const nluOn = cfg.nluMode === 'on' && !!ctx.llm;

  // Tra đơn đã đặt theo số điện thoại
  const lookupAnswer = async (): Promise<string | null> => {
    if (draft.active || SECRET_Q.test(n) || !(draft.lookup || LOOKUP_Q.test(n))) return null;
    const known = draft.known?.contact && /^\d+$/.test(draft.known.contact) ? draft.known.contact : null;
    const phone = normalizeContact(message.match(PHONE_FIND)?.[0] ?? '') ?? known;
    if (!phone || !/^\d+$/.test(phone)) {
      if (draft.lookup && (NO.test(n) || CANCEL.test(n) || wordCount(message) > 6)) { delete draft.lookup; return null; }
      draft.lookup = (draft.lookup ?? 0) + 1;
      source = 'lookup';
      if (draft.lookup > 3) { delete draft.lookup; handoff = true; return `Dạ em chưa nhận được số điện thoại hợp lệ ạ. Anh/chị liên hệ trực tiếp chủ homestay${contactLine(h) ? ' qua ' + contactLine(h) : ''} để được kiểm tra đơn nhé.`; }
      if ((message.replace(/\D/g, '').length >= 9)) return 'Dạ số điện thoại này chưa hợp lệ ạ (cần số Việt Nam 10 chữ số, ví dụ 0912 345 678). Anh/chị nhập lại giúp em nhé?';
      return 'Dạ để tra đơn, anh/chị cho em xin số điện thoại đã dùng khi đặt phòng ạ?';
    }
    delete draft.lookup;
    const r = await T('crm', () => lookupBookings(db, phone, fetchImpl, ctx.crm));
    source = r.source === 'crm' ? 'lookup_crm' : 'lookup_local';
    if (r.error) { handoff = true; return `Dạ hiện em chưa tra được đơn trên hệ thống ạ. Anh/chị liên hệ chủ homestay${contactLine(h) ? ' qua ' + contactLine(h) : ''} để được kiểm tra giúp nhé.`; }
    if (!r.found.length) { handoff = true; return `Dạ em không thấy đơn nào với số ${phone} ạ. Anh/chị kiểm tra lại số đã dùng khi đặt, hoặc liên hệ chủ homestay${contactLine(h) ? ' qua ' + contactLine(h) : ''} nhé.`; }
    const lines = r.found.map((b) => `• ${b.id}${b.room ? ` – ${b.room}` : ''}, ${fmtDate(b.checkIn)} → ${fmtDate(b.checkOut)}${b.guests ? `, ${b.guests} khách` : ''} – ${b.status}`);
    return `Dạ đơn của số ${phone}:\n${lines.join('\n')}\nĐổi ngày hoặc hủy đơn thì chủ homestay sẽ hỗ trợ trực tiếp ạ.`;
  };

  // Hủy đơn đã đặt: hỏi SĐT -> tra đơn -> đọc chính sách hủy -> khách đồng ý -> hủy thật (CRM hoặc yêu cầu local)
  const contactHint = () => (contactLine(h) ? ' qua ' + contactLine(h) : '');
  const cancelAnswer = async (): Promise<string | null> => {
    if (draft.active || SECRET_Q.test(n)) return null;
    let c = draft.cancel;
    if (!c) {
      if (!CANCEL_Q.test(n) || POLICY_Q.test(n)) return null;
      draft.cancel = { step: 'phone' }; source = 'cancel';
      if (!(draft.known?.contact && /^\d+$/.test(draft.known.contact)) && !message.match(PHONE_FIND)) return 'Dạ để hủy đơn, anh/chị cho em xin số điện thoại đã dùng khi đặt phòng ạ?';
      c = draft.cancel; // đã biết SĐT: tra đơn luôn
    }
    source = 'cancel';
    const stop = () => { delete draft.cancel; };
    if (c.step === 'confirm') {
      if (YES.test(n) || /^huy( di| luon| nhe| nha)?$/.test(n)) {
        const res = await T('crm', () => cancelBooking(db, c.id!, c.phone!, fetchImpl, ctx.crm)); stop();
        if (res.ok) return `Dạ em đã hủy đơn ${c.id} cho anh/chị rồi ạ.${res.note ? ' ' + res.note : ''} Cảm ơn anh/chị đã báo sớm ạ.`;
        handoff = true; return `Dạ em chưa hủy được đơn ${c.id} trên hệ thống ạ${res.note ? ` (${res.note})` : ''}. Anh/chị liên hệ chủ homestay${contactHint()} để được hỗ trợ nhé.`;
      }
      if (NO.test(n) || CANCEL_Q.test(n) === false) { stop(); return `Dạ em giữ nguyên đơn ${c.id} ạ. Cần gì anh/chị cứ nhắn em nhé.`; }
      return `Anh/chị xác nhận hủy đơn ${c.id} giúp em (trả lời "đồng ý" hoặc "không") ạ?`;
    }
    const phone = normalizeContact(message.match(PHONE_FIND)?.[0] ?? '') ?? c.phone ?? (draft.known?.contact && /^\d+$/.test(draft.known.contact) ? draft.known.contact : null);
    if (!phone || !/^\d+$/.test(phone)) {
      c.tries = (c.tries ?? 0) + 1;
      if (POLICY_Q.test(n)) { stop(); return null; } // đang hỏi chính sách hủy chứ không phải đưa SĐT
      if (NO.test(n) || c.tries > 3 || wordCount(message) > 8) { stop(); return c.tries > 3 ? `Dạ em chưa nhận được số điện thoại hợp lệ ạ. Anh/chị liên hệ chủ homestay${contactHint()} để hủy đơn nhé.` : null; }
      return 'Dạ anh/chị cho em xin số điện thoại đã dùng khi đặt phòng để em tìm đơn ạ?';
    }
    const r = await T('crm', () => lookupBookings(db, phone, fetchImpl, ctx.crm));
    if (r.error) { stop(); handoff = true; return `Dạ hiện em chưa tra được đơn trên hệ thống ạ. Anh/chị liên hệ chủ homestay${contactHint()} để hủy đơn nhé.`; }
    const ok = r.found.filter(isCancellable);
    const line = (b: typeof r.found[number]) => `• ${b.id}${b.room ? ` – ${b.room}` : ''}, ${fmtDate(b.checkIn)} → ${fmtDate(b.checkOut)} – ${b.status}`;
    if (!r.found.length) { stop(); handoff = true; return `Dạ em không thấy đơn nào với số ${phone} ạ. Anh/chị kiểm tra lại số đã dùng khi đặt, hoặc liên hệ chủ homestay${contactHint()} nhé.`; }
    if (!ok.length) { stop(); handoff = true; return `Dạ các đơn của số ${phone} hiện không hủy qua chat được ạ:\n${r.found.map(line).join('\n')}\nAnh/chị liên hệ chủ homestay${contactHint()} để được hỗ trợ nhé.`; }
    let pick = ok.length === 1 ? ok[0] : null;
    if (!pick) {
      const said = normalize(message).replace(/\s/g, '');
      pick = ok.find((b) => said.includes(normalize(b.id).replace(/\s/g, ''))) ?? null;
    }
    if (!pick) { draft.cancel = { step: 'pick', phone }; return `Dạ số ${phone} có ${ok.length} đơn có thể hủy:\n${ok.map(line).join('\n')}\nAnh/chị muốn hủy đơn nào (gửi mã đơn) ạ?`; }
    draft.cancel = { step: 'confirm', phone, id: pick.id };
    const pol = h.policies.cancellation ? `\nChính sách hủy: ${h.policies.cancellation}` : '';
    return `Dạ em tìm thấy:\n${line(pick)}${pol}\nAnh/chị xác nhận hủy đơn ${pick.id} ạ? (trả lời "đồng ý" hoặc "không")`;
  };

  // Khách nói số người từ trước ("anh đi 2 người…"): nhớ lại, khi đặt/tra lịch khỏi hỏi lại
  if (!draft.active) { const g0 = extractGuests(message, false); if (g0 && g0 >= 1 && g0 <= 20) draft.guests = g0; }
  const FORGET = /\b(xoa|bo|dung luu|khong luu|ko luu|quen|huy) (giup |dum |giùm )?(cai |het )?(so|sdt|so dien thoai|thong tin|ten|lien he|email)( (cua )?(minh|toi|anh|chi|a|em|tui))?\b/;
  if (FORGET.test(n) && (draft.known?.contact || draft.known?.name || draft.contact || draft.name) && !draft.cancel) {
    if (draft.known) { delete draft.known.contact; delete draft.known.name; }
    delete draft.contact; delete draft.name; delete draft.consent;
    if (draft.active && (draft.awaiting === 'name' || draft.awaiting === 'contact')) { draft.active = false; draft.awaiting = null; }
    forgot = true;
  }
  { // SĐT/email khách tự đưa ở bất kỳ lượt nào: nhớ lại, lúc đặt/tra/hủy đơn khỏi hỏi lần hai (vẫn hỏi đồng ý trước khi dùng để đặt)
    const c0 = normalizeContact(message.match(PHONE_FIND)?.[0] ?? message.match(EMAIL_FIND)?.[0] ?? '');
    if (c0) { draft.known = { ...draft.known, contact: c0 }; gaveContact = c0; }
  }
  if (!draft.guests && draft.known?.guests) draft.guests = draft.known.guests;
  const awaitingPersonal = draft.awaiting === 'name' || draft.awaiting === 'contact';
  let pre: string | null = null;
  if (forgot) { source = 'forget'; pre = `Dạ vâng ạ, em sẽ không lưu và không dùng lại tên, số điện thoại của anh/chị nữa.${lastBooking ? ` Riêng yêu cầu ${lastBooking} đã gửi thì chủ homestay vẫn cần số đó để liên hệ, anh/chị muốn hủy yêu cầu cứ nhắn em nhé.` : ''} Ngày đi và số khách em vẫn giữ để tư vấn tiếp ạ.`; }
  else if (!(SECRET_Q.test(n) && !/wifi/.test(n)) && !(HUMAN_Q.test(n) && !awaitingPersonal) && !STATUS_Q.test(n)) pre = (await cancelAnswer()) ?? (await lookupAnswer());
  if (pre !== null) {
    reply = pre;
  } else if (SECRET_Q.test(n) && !/wifi/.test(n)) {
    reply = await answerQuestion();
  } else if (!draft.active && !awaitingPersonal && !HUMAN_WANT.test(n) && TOPICS.filter((t) => t.re.test(n)).length >= 2 && TOPICS.filter((t) => t.re.test(n) && t.id !== 'contact').length >= 1) {
    source = 'data_multi';
    const got: string[] = [];
    for (const t of TOPICS.filter((x) => x.re.test(n) && x.id !== 'contact')) {
      const a = dataAnswer(h, canon(normalize(t.q)), false, t.q);
      if (a && !got.some((g) => g === a.text)) got.push(a.text);
    }
    // Các đoạn câu không thuộc chủ đề nào ("có bếp không", "giặt sấy") vẫn trả lời riêng, như khối tách ý theo dấu phẩy
    for (const x of splitClauses(message)) {
      const fx = fixTypos(x);
      if (TOPICS.some((t) => t.re.test(fx))) continue;
      const a = dataAnswer(h, fx, true, x);
      if (a && !got.some((g) => g === a.text)) got.push(a.text);
    }
    const c = contactLine(h);
    if (TOPICS.find((x) => x.id === 'contact')!.re.test(n) && c) got.push(`Hotline chủ homestay: ${c.replace(/^hotline\s*/i, '')}.`);
    reply = got.length ? got.map((t, i) => (i ? t.replace(/^Dạ\s+/, '').replace(/^./, (ch) => ch.toUpperCase()) : t)).join('\n\n') : await answerQuestion();
  } else if (HUMAN_Q.test(n) && !awaitingPersonal && !HUMAN_WANT.test(n) && /(dia chi|o dau|vi tri|duong (di|vao)|dau xe|\boto\b|o to|gio nhan|tra phong|\bgia\b|wifi|\bbep\b|\bcoc\b|huy phong)/.test(n)) {
    // "Có chỗ đậu ô tô không? Cho anh địa chỉ và hotline": xin số kèm hỏi thông tin → trả lời đủ các ý rồi kèm hotline
    source = 'data_multi';
    const parts = message.split(/[?!.;\n]|,|\s(?:và|với|va|voi)\s/i).map((x) => x.trim()).filter((x) => x && !/^(cho )?(anh|chị|em|mình|a|c)?\s*(xin )?(số )?(hotline|zalo|sđt|số điện thoại)( (nhé|nha|nhe|ạ|luôn|với))?$/i.test(x));
    const got: string[] = [];
    for (const x of parts) { const a = dataAnswer(h, canon(normalize(x)), false, x); if (a && !got.includes(a.text)) got.push(a.text); }
    const c = contactLine(h);
    reply = got.length ? got.map((t, i) => (i ? t.replace(/^Dạ\s+/, '').replace(/^./, (ch) => ch.toUpperCase()) : t)).join('\n\n') : await answerQuestion();
    if (c) reply += `\n\nHotline chủ homestay: ${h.contact.phone ?? c}.`;
  } else if (HUMAN_Q.test(n) && !awaitingPersonal) {
    handoff = true; source = 'handoff'; humanRequested = HUMAN_WANT.test(n);
    const c = contactLine(h);
    reply = c ? (humanRequested ? `Dạ em đã ghi nhận để chủ homestay biết anh/chị cần gặp người. Trong lúc chờ, anh/chị có thể liên hệ trực tiếp qua ${c} ạ.` : `Dạ anh/chị có thể liên hệ trực tiếp chủ homestay qua ${c} ạ.`) : 'Dạ hiện homestay chưa cấu hình kênh liên hệ trực tiếp, anh/chị vui lòng để lại yêu cầu đặt phòng, chủ homestay sẽ liên hệ lại ạ.';
  } else if (STATUS_Q.test(n)) {
    source = 'status';
    const booked = lastBooking && ctx.crm ? crmStatus(ctx.crm, db, lastBooking) : null;
    if (booked) reply = `Dạ đơn ${lastBooking} của anh/chị: ${booked.toLowerCase()} ạ.`;
    else if (lastBooking) reply = `Dạ yêu cầu ${lastBooking} của anh/chị đang chờ chủ homestay xác nhận, chưa phải đặt phòng thành công ạ. Chủ homestay sẽ liên hệ lại với anh/chị.`;
    else reply = 'Dạ hiện chưa có yêu cầu đặt phòng nào được ghi nhận trong cuộc trò chuyện này, và em cũng chưa thể xác nhận phòng trống ạ. Anh/chị muốn gửi yêu cầu đặt phòng không ạ?';
  } else if (DATE_Q.test(n) && relativeDates(n, today).length) {
    // Khách hỏi "cuối tuần này là ngày nào": trả lời bằng ngày thật, đừng đoán giá
    source = 'data';
    const ds = relativeDates(n, today);
    const what = /cuoi tuan/.test(n) ? 'Cuối tuần' : /hom nay/.test(n) ? 'Hôm nay' : /ngay mai/.test(n) ? 'Ngày mai' : 'Ngày đó';
    reply = ds.length > 1 ? `Dạ ${what.toLowerCase()}${/cuoi tuan/.test(n) ? ' này' : ''} là ${wdOf(ds[0])} ${fmtDate(ds[0])} và ${wdOf(ds[1])} ${fmtDate(ds[1])} ạ.` : `Dạ ${what.toLowerCase()} là ${wdOf(ds[0])} ${fmtDate(ds[0])} ạ.`;
    if (draft.active) reply += ' ' + nextPrompt(draft, h);
  } else if (!draft.active && (COMPLAIN_Q.test(n) || CHANGE_Q.test(n))) {
    // Khách đã có đơn muốn đổi, hoặc đang bực: chuyển cho chủ nhà, đề nghị tra đơn theo SĐT
    handoff = true; source = 'handoff'; humanRequested = true;
    const c = contactLine(h);
    if (COMPLAIN_Q.test(n)) reply = `Dạ em xin lỗi vì trải nghiệm chưa tốt của anh/chị ạ. Em đã ghi nhận để chủ homestay xử lý, anh/chị liên hệ trực tiếp${c ? ' qua ' + c : ''} để được hỗ trợ nhanh nhất nhé.`;
    else { draft.lookup = 1; reply = `Dạ đổi ngày, đổi phòng hoặc hủy đơn đã đặt thì chủ homestay sẽ hỗ trợ trực tiếp${c ? ' qua ' + c : ''} ạ. Anh/chị gửi em số điện thoại đã đặt, em tra đơn giúp trước để chủ nắm nhé?`; }
  } else if ((draft.active || draft.availIn || draft.checkIn) && RECAP_Q.test(n) && !/\b(may gio|gio nao|gio)\b/.test(n)) {
    // Đang đặt mà khách hỏi lại "anh nhận phòng ngày nào?": đọc lại ngày em đang giữ (không nhầm sang giờ nhận phòng)
    source = 'draft_recap';
    const ci = draft.checkIn ?? draft.availIn;
    const room = draft.whole ? 'thuê nguyên căn' : draft.roomId ? h.rooms.find((r) => r.id === draft.roomId)?.name : null;
    const held = [ci ? `nhận phòng ${fmtDate(ci)}` : '', draft.checkOut ? `trả phòng ${fmtDate(draft.checkOut)}` : '', draft.guests ? `${draft.guests} khách` : '', room ?? ''].filter(Boolean);
    reply = held.length ? `Dạ em đang ghi nhận: ${held.join(', ')} ạ.` : 'Dạ em chưa ghi nhận ngày nào ạ.';
    const next = draft.active ? nextPrompt(draft, h) : draft.checkOut ? 'Anh/chị muốn đặt phòng nào ạ?' : 'Anh/chị trả phòng ngày nào để em kiểm tra phòng trống nhé?';
    reply += ` Chưa đúng thì anh/chị nhắn em "nhận phòng ngày …" để em sửa nhé. ${next}`;
  } else if (!draft.active && !extractDates(message, today).length && relativeDates(n, today).length >= 2 && /\b(di|ve|tra|nhan|o|check)\b/.test(n) && !BOOK_NEG.test(n)
    && (pre = await availAnswer(relativeDates(n, today).slice(0, 2) as [string, string], false)) !== null) {
    // "Mai anh đi 2 người. Mốt a về": đủ ngày đi và về (nói kiểu mai/mốt) → tra phòng trống luôn, không để AI chào lại
    reply = pre;
  } else if ((DETAIL_Q.test(n) || (wordCount(message) <= 6 && /\b(sao|the nao|ra sao|nhu nao)\b/.test(n) && !/(\bgia\b|\bbn\b|bao nhieu|\d|dat|trong)/.test(n))) && findRoom(h, message) && !(BOOK_STRONG.test(n) && !BOOK_NEG.test(n))) {
    // Nút "Xem chi tiết" trên thẻ phòng ("Cho mình xem chi tiết phòng Bãi Dứa"): chỉ xem, không chọn phòng hay mở luồng đặt
    const room = findRoom(h, message)!;
    const a = dataAnswer(h, canon(normalize('chi tiet phong ' + room.name)), false, 'chi tiết phòng ' + room.name) ?? dataAnswer(h, n, false, message);
    source = 'data';
    if (!draft.active) draft.focusRoom = room.id;
    reply = (a?.text ?? `Dạ phòng ${room.name}.`) + (draft.active ? ' ' + nextPrompt(draft, h) : BOOK_NEG.test(n) ? '' : `\nAnh/chị muốn đặt ${room.name} thì nhắn em ngày nhận, trả phòng và số khách nhé.`);
  } else if (!draft.active && (pre = await availAnswer()) !== null) {
    reply = pre;
  } else {
    const wasActive = !!draft.active;
    let startedNow = false;
    let midAnswer: ReturnType<typeof dataAnswer> = null;
    // "đặt Bãi Dứa giúp mình": chữ "đặt" + tên phòng cũng là ý đặt phòng
    const pickAfterAvail = !!draft.checkIn && !!draft.checkOut && !/\?/.test(message) && !BOOK_NEG.test(n) && !INFO_MID.test(n) && !/\b(sao|the nao|khong|ko|k|gi|nao|hong|chua|a)$/.test(n) && wordCount(message) <= 12 && (/\bdat\b|\blay\b|\bchot\b/.test(n) || !!findRoom(h, message));
    const bare = n.replace(/\b(phong|nhe|nha|nhé|e|em|a|anh|chi|c|minh|di|luon|lay|chon|cho|vay|thi|ok|oke)\b/g, ' ').trim();
    const pickRoomOnly = !wasActive && !/\?/.test(message) && wordCount(message) <= 6 && !!findRoom(h, message) && normalize(findRoom(h, message)!.name) === bare.replace(/\s+/g, ' ');
    const wholeBook = !wasActive && !BOOK_NEG.test(n) && !/\?/.test(message) && /\b(chot|dat|lay|book|giu)\b.{0,12}nguyen can|\b(chot|dat|lay|giu)\b.{0,20}nguyen can (luon|nha|nhe|di)\b/.test(n);
    if (wholeBook) { draft.whole = true; delete draft.roomId; }
    // Vừa xem chi tiết một phòng rồi "a chọn phòng nà" / "lấy phòng này" / "phòng đó nhé": là chọn phòng đó để đặt (trước rơi xuống AI, AI còn xin SĐT luôn)
    const pickFocus = !wasActive && !!focusRoom && !BOOK_NEG.test(n) && !/\?/.test(message) && !findRoom(h, message)
      && (/\b(chon|lay|dat|chot|book|giu)\b.{0,12}\b(nay|na|ni|do|day)\b/.test(n) || /^(phong )?(nay|na|ni|do)( (nha|nhe|di|e|em|a|luon))*$/.test(n));
    if (!wasActive && (wholeBook || isBookIntent(n) || pickFocus || (/\b(dat|chot|lay)\b/.test(n) && !BOOK_NEG.test(n) && !!findRoom(h, message)) || pickAfterAvail || pickRoomOnly || (extractDates(message, today).length && !(/nguyen can/.test(n) && !wholeBook)))) {
      draft.active = true; startedNow = true;
    }
    const dsNow = extractDates(message, today, AVAIL_ONLY.test(n));
    if (startedNow && AVAIL_ONLY.test(n) && !BOOK_STRONG.test(n) && !/\bdat\b|giu phong/.test(n) && (!/muon (o|thue)/.test(n) || /\?/.test(message) || /\b(khong|ko|k|hong|chua|ko a|khong a)$/.test(n)) && dsNow.length < 2) {
      // "Hỏi phòng trống", "còn phòng 20/2 không": tra lịch chứ chưa phải đặt → chỉ hỏi phần CÒN THIẾU, KHÔNG mở luồng đặt
      draft.active = false; startedNow = false; draft.availAsk = true; source = 'avail_ask';
      const room = findRoom(h, message);
      if (room) draft.roomId = room.id;
      const what = room ? room.name : 'phòng trống';
      if (dsNow.length === 1) {
        // Chỉ hỏi phòng trống, mới có ngày nhận: tra luôn 1 đêm rồi mời nói thêm, không hỏi dồn ngày trả/số khách như đang đặt phòng
        const next = new Date(Date.parse(dsNow[0] + 'T00:00:00Z') + 86_400_000).toISOString().slice(0, 10);
        const pre = await availAnswer([dsNow[0], next]);
        if (pre) reply = pre;
        else { draft.availIn = dsNow[0]; reply = `Dạ anh/chị ở mấy đêm (trả phòng ngày nào) để em xem ${what} từ ${fmtDate(dsNow[0])} nhé?`; }
      }
      else reply = draft.guests ? `Dạ anh/chị cho em xin ngày nhận phòng và ngày trả phòng để em kiểm tra ${what} cho ${draft.guests} khách nhé (ví dụ: 15/6 đến 17/6).` : `Dạ anh/chị cho em xin ngày nhận phòng, ngày trả phòng và số khách để em kiểm tra ${what} nhé (ví dụ: 15/6 đến 17/6, 2 khách).`;
    } else if (!draft.active && !(reply = await answerQuestion(), nluBook)) {
      // đã trả lời ở answerQuestion
    } else {
      if (nluBook) { draft.active = true; startedNow = true; }
      if (startedNow && !draft.checkIn && draft.known?.checkIn && draft.known.checkIn >= today && !extractDates(message, today).length) {
        draft.checkIn = draft.known.checkIn; draft.checkOut = draft.known.checkOut;
        if (!draft.roomId && draft.known.roomId && !findRoom(h, message)) draft.roomId = draft.known.roomId;
      }
      // Vừa xem chi tiết Bãi Dâu rồi nhắn "okie a đặt phòng này": đặt Bãi Dâu, không hỏi lại chọn phòng nào
      if (startedNow && focusRoom && !draft.roomId && !draft.whole && !findRoom(h, message) && !/\b(\d|hai|ba|bon)\s*phong\b|nguyen can/.test(normalize(message))) draft.roomId = focusRoom;
      source = 'booking';
      // Đang đặt mà khách hỏi chen (giá, WC, cọc...) hoặc hỏi thử "nếu đổi qua…": nhờ AI hiểu để trả lời ĐỦ các ý, câu giả định không đổi yêu cầu đặt
      const askish = /\?/.test(message) || /\b(bao nhieu|bn|nhieu|sao|the nao|gi|nao|khong|ko|k|hong|chua)$|\b(neu|gia su|so sanh)\b/.test(n);
      const u = nluOn && !startedNow && askish && draft.awaiting !== 'name' && draft.awaiting !== 'contact' ? await T('nlu', () => understand(cfg, message, fetchImpl)) : null;
      const prevRoom = draft.roomId, prevMore = [...(draft.moreRooms ?? [])];
      const trip = () => JSON.stringify([draft.checkIn, draft.checkOut, draft.guests, draft.roomId, draft.whole, draft.moreRooms]);
      const tripBefore = trip();
      draft.instant = !!ctx.crm;
      const step = stepBooking(draft, message, h, today, clock);
      const addedRoom = (draft.moreRooms ?? []).filter((x) => !prevMore.includes(x)).map((x) => h.rooms.find((r) => r.id === x)?.name).filter(Boolean).join(', ');
      const changed = wasActive && !startedNow && !step.cancelled && !step.paused && trip() !== tripBefore;
      if (changed) draft.availNoted = false; // đổi ngày/phòng/số khách: tra lại lịch
      if (u?.nlu?.gia_dinh && !step.cancelled && draft.roomId !== prevRoom) { draft.roomId = prevRoom; step.prompt = nextPrompt(draft, h); }
      const extra = u?.nlu && !step.cancelled && !step.ready ? await answersFrom(u.nlu) : [];
      const soft = draft.awaiting === 'consent' ? `Em vẫn giữ yêu cầu: ${summary(draft, h)}. Khi muốn gửi yêu cầu (để lại tên và số điện thoại), anh/chị nhắn em "đồng ý" nhé, chưa thì em vẫn tư vấn tiếp ạ.` : step.prompt;
      if (step.cancelled) {
        resetDraft(draft, step.forget);
        reply = step.cancelled;
      } else if (step.paused) {
        draft.active = false; draft.awaiting = null; delete draft.availNoted;
        reply = step.paused;
      } else if (step.ready && input.dryRun) {
        reply = '(Thử) Tới bước này trợ lý sẽ tạo yêu cầu đặt phòng.';
      } else if (step.ready && roomsOf(draft).length > 1) {
        // Nhiều phòng: mỗi phòng một đơn, khách chia đều; phòng nào không đặt được thì báo riêng, phòng khác vẫn giữ
        const ids = roomsOf(draft), gs = splitGuests(draft.guests!, ids.length);
        const ok: string[] = [], fail: string[] = [];
        let contact = draft.contact!, total = 0, allPrice = true;
        for (let i = 0; i < ids.length; i++) {
          const name = h.rooms.find((r) => r.id === ids[i])?.name ?? ids[i];
          try {
            const { booking, confirmed } = createBooking(ctx, {
              conversationId: convId, checkIn: draft.checkIn, checkOut: draft.checkOut, guestCount: gs[i],
              roomId: ids[i], customerName: draft.name, contact: draft.contact, consent: !!draft.consent, note: `Đặt ${ids.length} phòng cùng lúc`,
            });
            contact = booking.contact; bookingRequestId = booking.id; lastBooking = booking.id;
            if (confirmed) { total += confirmed.total; allPrice &&= confirmed.priceConfirmed; }
            ok.push(confirmed ? `• ${booking.id}: ${confirmed.roomName}, ${booking.guestCount} khách, ${confirmed.priceConfirmed ? '' : 'khoảng '}${vnd(confirmed.total)}` : `• ${booking.id}: ${name}, ${booking.guestCount} khách (chờ chủ homestay xác nhận)`);
          } catch (e) {
            if (!(e instanceof HttpError)) throw e;
            fail.push(`• ${name}: ${e.message.replace(/\.$/, '')}`);
          }
        }
        const dates = `${fmtDate(draft.checkIn!)} → ${fmtDate(draft.checkOut!)}`;
        if (ok.length) {
          state = 'booking_requested';
          resetDraft(draft);
          reply = `Dạ em đã đặt ${ok.length} phòng, ${dates}:\n${ok.join('\n')}${total ? `\n${allPrice ? 'Tổng' : 'Tổng tham khảo'} ${vnd(total)}.` : ''}`
            + (fail.length ? `\n\nChưa đặt được:\n${fail.join('\n')}\nAnh/chị muốn đổi sang phòng khác thì nhắn em nhé.` : '')
            + `\nChủ homestay liên hệ qua ${contact} khi cần ạ. Em cảm ơn anh/chị!`;
        } else {
          draft.awaiting = null; delete draft.moreRooms; delete draft.roomsWanted;
          reply = `Dạ em chưa đặt được phòng nào ${dates}:\n${fail.join('\n')}\n` + nextPrompt(draft, h);
        }
      } else if (step.ready) {
        try {
          const { booking, confirmed } = createBooking(ctx, {
            conversationId: convId, checkIn: draft.checkIn, checkOut: draft.checkOut, guestCount: draft.guests,
            roomId: draft.whole ? null : draft.roomId ?? null, customerName: draft.name, contact: draft.contact, consent: !!draft.consent, note: draft.whole ? 'Thuê nguyên căn' : null,
          });
          bookingRequestId = booking.id; lastBooking = booking.id; state = 'booking_requested';
          resetDraft(draft);
          reply = confirmed
            ? `Dạ em đặt phòng thành công rồi ạ. Mã đơn ${booking.id}: ${confirmed.roomName}, ${fmtDate(booking.checkIn)} → ${fmtDate(booking.checkOut)}, ${booking.guestCount} khách, ${confirmed.priceConfirmed ? 'tổng' : 'giá tham khảo'} ${vnd(confirmed.total)}.${confirmed.reminder ? ` ${confirmed.reminder}` : ''} Em cảm ơn anh/chị!`
            : `Dạ em đã ghi nhận yêu cầu ${booking.id}. Đây mới là yêu cầu chờ xác nhận, chưa phải đặt phòng thành công: chủ homestay sẽ kiểm tra phòng trống và liên hệ anh/chị qua ${booking.contact} ạ. Em cảm ơn anh/chị!`;
        } catch (e) {
          if (!(e instanceof HttpError)) throw e;
          draft.checkIn = draft.checkOut = undefined; draft.awaiting = null;
          reply = `Dạ ${e.message.toLowerCase()} ạ. ` + nextPrompt(draft, h);
        }
      } else if (extra.length) {
        source = 'nlu';
        reply = 'Dạ ' + extra.join('\n\n') + '\n\n' + [...step.errors, soft].join(' ');
      } else if (!startedNow && !step.errors.length && INFO_MID.test(n) && (midAnswer = dataAnswer(h, message, true))) {
        // Hỏi giá khi đã có ngày: báo TỔNG theo đúng ngày đã chọn (lịch CRM tính cả cuối tuần/lễ), không chỉ đơn giá
        let text = midAnswer.text;
        if (/^price/.test(midAnswer.kind) && draft.checkIn && draft.checkOut) {
          try {
            const av = await T('crm', () => checkAvailability(db, draft.checkIn!, draft.checkOut!, draft.guests ?? null, fetchImpl, ctx.crm));
            const pick = av.rooms.filter((r) => (draft.roomId ? r.roomId === draft.roomId : true) && r.total);
            if (pick.length) text = `Dạ ${fmtDate(draft.checkIn)} → ${fmtDate(draft.checkOut)} (${av.nights} đêm), giá tham khảo:\n` + pick.map((r) => `• ${r.name}: tổng khoảng ${vnd(r.total!)}`).join('\n') + '\nChủ homestay sẽ xác nhận giá cuối cùng ạ.';
          } catch { /* không tra được lịch thì giữ câu đơn giá */ }
        }
        reply = text + '\n\n' + soft; // khách hỏi giá/tiện nghi giữa chừng: trả lời trước, rồi hỏi tiếp bước còn thiếu
      } else if (step.consumed || startedNow) {
        reply = [...step.errors, step.prompt].join(' ');
        if (changed && !u?.nlu?.gia_dinh) reply = (addedRoom ? `Dạ em thêm phòng ${addedRoom}. ` : draft.roomId && draft.roomId !== prevRoom && !draft.whole ? `Dạ em đã cập nhật phòng ${h.rooms.find((r) => r.id === draft.roomId)?.name}. ` : 'Dạ em đã cập nhật ạ. ') + reply;
        if (startedNow && !step.errors.length) reply = /^Dạ/.test(step.prompt) ? step.prompt : 'Dạ ' + step.prompt.replace(/^Anh/, 'anh');
        // "a đặt 2 phòng được không em": xác nhận số phòng trước khi hỏi ngày (trước chỉ hỏi ngày, khách không biết em đã hiểu 2 phòng chưa)
        if (startedNow && !step.errors.length && (draft.roomsWanted ?? 1) > 1 && !draft.roomId && !draft.roomsAuto) {
          reply = `Dạ được ạ, em ghi nhận đặt ${draft.roomsWanted} phòng. ` + reply.replace(/^Dạ\s+/, '').replace(/^anh/, 'Anh');
        }
        // "Bãi trước nhé e": nói rõ đã ghi nhận phòng nào rồi mới hỏi tiếp (QA C03: khách không biết em đã nhớ phòng chưa)
        if (startedNow && !step.errors.length && draft.roomId && !draft.moreRooms?.length && !draft.checkIn && (findRoom(h, message)?.id === draft.roomId || (!findRoom(h, message) && focusRoom === draft.roomId))) {
          reply = `Dạ em ghi nhận phòng ${h.rooms.find((r) => r.id === draft.roomId)!.name} ạ. ` + reply.replace(/^Dạ\s+/, '').replace(/^anh/, 'Anh');
        }
        if (startedNow) {
          const asks = splitClauses(message).filter((x) => INFO_MID.test(fixTypos(x)) && !isBookIntent(fixTypos(x)) && !/\b(chot|lay|dat)\b/.test(fixTypos(x)))
            .map((x) => dataAnswer(h, fixTypos(x), true, x)).filter(Boolean).map((a) => a!.text.replace(/^Dạ\s+/, ''));
          if (asks.length) reply = 'Dạ ' + [...new Set(asks)].map((t, i) => (i ? t[0].toUpperCase() + t.slice(1) : t)).join('\n\n') + '\n\n' + reply.replace(/^Dạ em/, 'Em').replace(/^Dạ /, '');
        }
      } else if (isBookIntent(n) || CHANGE_Q.test(n)) {
        reply = step.prompt; // khách nhắc lại ý đặt phòng: hỏi tiếp bước còn thiếu, khỏi gọi AI
      } else {
        reply = (await answerQuestion()) + '\n\n' + soft;
      }
      // Có kết nối CRM: báo phòng trống thật theo lịch CRM ngay khi đủ ngày + số khách (chủ nhà vẫn xác nhận lại)
      if (draft.active && draft.awaiting === 'consent' && !draft.availNoted && draft.checkIn && draft.checkOut && draft.guests && (ctx.crm || crmConfigured(db))) {
        draft.availNoted = true;
        try {
          const picked = roomsOf(draft);
          // nhiều phòng: mỗi phòng chỉ nhận một phần khách, không tra theo tổng số khách (trước báo nhầm "không phòng nào phù hợp 4 khách")
          const av = await T('crm', () => checkAvailability(db, draft.checkIn!, draft.checkOut!, draft.whole || picked.length > 1 ? null : draft.guests!, ctx.fetchImpl ?? fetch, ctx.crm));
          const busyPicked = av.source === 'crm' ? picked.filter((id) => av.rooms.some((r) => r.roomId === id && !r.available)) : [];
          if (av.source === 'crm' && draft.whole) {
            const free = av.rooms.filter((r) => r.available);
            reply = `Theo lịch hiện tại, ${fmtDate(draft.checkIn)} → ${fmtDate(draft.checkOut)} ${free.length === av.rooms.length ? `cả ${av.rooms.length} phòng đang trống` : free.length ? `chỉ còn trống ${free.length}/${av.rooms.length} phòng (${free.map((r) => r.name).join(', ')})` : 'các phòng đều đã kín'}${draft.instant ? '' : ', chủ homestay sẽ xác nhận lại'} ạ.\n\n` + reply;
          } else if (busyPicked.length) {
            // Phòng khách chọn đã kín ngày đó: nói rõ, bỏ phòng đó và hỏi chọn phòng khác, KHÔNG mời đồng ý đặt phòng kín
            const names = busyPicked.map((id) => h.rooms.find((r) => r.id === id)?.name ?? id);
            if (picked.length > 1) draft.roomsWanted = Math.max(draft.roomsWanted ?? 1, picked.length);
            const freeOther = av.rooms.filter((r) => r.available && !picked.includes(r.roomId)).map((r) => r.name);
            if (busyPicked.includes(draft.roomId!)) { const rest = (draft.moreRooms ?? []).filter((x) => !busyPicked.includes(x)); if (rest.length) { draft.roomId = rest[0]; draft.moreRooms = rest.slice(1); } else delete draft.roomId; }
            else draft.moreRooms = (draft.moreRooms ?? []).filter((x) => !busyPicked.includes(x));
            if (draft.moreRooms && !draft.moreRooms.length) delete draft.moreRooms;
            draft.availNoted = false; // chọn phòng khác thì tra lại lịch
            draft.awaiting = 'room';
            reply = `Theo lịch hiện tại, ${names.join(', ')} đã kín ${fmtDate(draft.checkIn)} → ${fmtDate(draft.checkOut)} ạ. `
              + (freeOther.length ? `Các phòng còn trống: ${freeOther.join(', ')}. Anh/chị muốn ${draft.roomId ? 'lấy thêm' : 'đổi sang'} phòng nào ạ?` : `Ngày này không còn phòng khác trống, anh/chị đổi ngày giúp em nhé.`);
          } else if (av.source === 'crm' && picked.length) {
            // Khách đã chọn phòng và phòng còn trống: chỉ xác nhận phòng đó, KHÔNG chèn thẻ mọi phòng (ảnh chụp: chọn Bãi Dâu mà hiện thẻ Bãi Trước/Bãi Dứa + "Đặt ngay")
            const names = picked.map((id) => h.rooms.find((r) => r.id === id)?.name ?? id).join(', ');
            reply = `Theo lịch hiện tại, ${names} còn trống ${fmtDate(draft.checkIn)} → ${fmtDate(draft.checkOut)} (${av.nights} đêm, ${draft.guests} khách)${draft.instant ? '' : ', chủ homestay sẽ xác nhận lại'} ạ.\n\n` + reply;
          } else if (av.source === 'crm') {
            const free = av.rooms.filter((r) => r.available && r.fitsGuests !== false).map((r) => r.name);
            const c = availCards(h, av, null, `Theo lịch hiện tại, các phòng còn trống cho ${fmtDate(draft.checkIn)} → ${fmtDate(draft.checkOut)} (${av.nights} đêm, ${draft.guests} khách)${draft.instant ? '' : ', chủ homestay sẽ xác nhận lại ạ'}:`, reply);
            if (c) cards = c;
            reply = (free.length
              ? `Theo lịch hiện tại, các phòng còn trống cho ${fmtDate(draft.checkIn)} → ${fmtDate(draft.checkOut)}: ${free.join(', ')}${draft.instant ? '' : ' (chủ homestay sẽ xác nhận lại ạ)'}.`
              : `Theo lịch hiện tại, ${fmtDate(draft.checkIn)} → ${fmtDate(draft.checkOut)} chưa thấy phòng nào trống phù hợp ${draft.guests} khách, ${draft.instant ? 'anh/chị đổi ngày giúp em nhé.' : 'nhưng anh/chị vẫn có thể gửi yêu cầu để chủ homestay kiểm tra thêm ạ.'}`) + '\n\n' + reply;
          }
        } catch { /* không đọc được CRM thì bỏ qua, luồng đặt phòng vẫn chạy */ }
      }
      if (draft.active) state = 'collecting_booking';
      else if (state === 'collecting_booking') state = lastBooking ? 'booking_requested' : 'chatting';
    }
  }

  if (!draft.active && state === 'collecting_booking') state = lastBooking ? 'booking_requested' : 'chatting';
  const ts2 = nowISO(clock);
  const ms = Date.now() - t0;
  const ins = db.prepare('INSERT INTO messages(conversation_id, role, content, created_at, source, ms, timings) VALUES(?,?,?,?,?,?,?)').run(convId, 'assistant', reply, ts2, source, ms, JSON.stringify({ ...tm, code: Math.max(0, ms - Object.values(tm).reduce((a, b) => a + b, 0)) }));
  const asstId = Number(ins.lastInsertRowid);
  void intentP.then((it) => { if (it) try { db.prepare('UPDATE messages SET intent = ? WHERE id = ?').run(JSON.stringify(it), asstId); } catch { /* phiên đã bị xóa */ } });
  if (!input.dryRun) void reportTurn(cfg, { conversation_id: convId, turn_id: String(userMsgId), question: message, reply, source, ms, admin_url: `${cfg.appOrigin}/admin.html#ai:chats`, info: customerLine(customerInfo(draft, h)) || undefined }, ctx.fetchImpl ?? fetch);
  db.prepare('UPDATE conversations SET state = ?, draft = ?, last_booking_id = ?, msg_count = msg_count + 2, updated_at = ? WHERE id = ?')
    .run(state, JSON.stringify(draft), lastBooking, ts2, convId);
  if (humanRequested) db.prepare('UPDATE conversations SET human_requested_at = ? WHERE id = ?').run(ts2, convId);

  finished = true; clearTimeout(fillerTimer);
  return {
    conversationId: convId, reply, state, bookingRequestId, quickReplies: quickRepliesFor(draft, h),
    handoff: handoff && (handoffObj.phone || handoffObj.zaloUrl) ? handoffObj : null,
    mode: cfg.llmMode, source, ...(cards ? { cards } : {}), ...(degraded ? { degraded: true } : {}),
  };
}

export function purgeOldConversations(db: Db, cfg: Config, clock: Clock): number {
  const cutoff = new Date(clock.now().getTime() - cfg.retentionDays * 86_400_000).toISOString();
  return Number(db.prepare('DELETE FROM conversations WHERE updated_at < ?').run(cutoff).changes);
}
