// Trả lời câu hỏi THUỘC TÍNH PHÒNG (nhà vệ sinh, hướng nhìn, giường, tiện nghi) bằng cách đọc/lọc TRƯỜNG dữ liệu,
// không dò chữ trong đoạn mô tả và không nhờ AI. Trường trống hoặc nằm trong "chưa xác nhận" → nói chưa xác nhận, không đoán.
import type { Homestay } from './knowledge.js';
import { normalize } from './util.js';

type Room = Homestay['rooms'][number];

// Thuộc tính dạng trường: từ khách hay dùng → tên trường + tên mục "chưa xác nhận" bên CRM
const ATTRS = [
  { key: 'bathroom' as const, label: 'nhà vệ sinh', re: /\b(ve sinh|wc|toilet|nha tam|phong tam|bathroom|restroom)\b/, unconf: /ve sinh|wc/ },
  { key: 'view' as const, label: 'hướng nhìn', re: /\b(view|nhin ra|huong nhin|nhin thay|cua so nhin|huong phong)\b/, unconf: /huong nhin|view/ },
  { key: 'bed' as const, label: 'giường', re: /\b(giuong|nem|bed)\b/, unconf: /giuong/ },
];

// Tiện nghi khách hay hỏi. Có trong danh sách tiện nghi của phòng → có; phòng chưa xác nhận tiện nghi → chưa xác nhận.
const AMENITY_WORDS: [RegExp, string][] = [
  [/\bmay chieu|projector\b/, 'máy chiếu'], [/\bban lam viec|desk\b/, 'bàn làm việc'], [/\b(may giat|giat say|may say(?! toc))\b/, 'giặt sấy'],
  [/\bban cong\b/, 'ban công'], [/\bbon tam\b/, 'bồn tắm'], [/\b(tu lanh|fridge)\b/, 'tủ lạnh'], [/\b(tivi|tv|smart tv)\b/, 'tivi'],
  [/\b(may lanh|dieu hoa|air ?con)\b/, 'máy lạnh'], [/\b(nuoc nong|binh nong lanh)\b/, 'nước nóng'], [/\b(may say toc)\b/, 'máy sấy tóc'],
  [/\b(phong khach)\b/, 'phòng khách'], [/\b(san thuong)\b/, 'sân thượng'], [/\b(netflix)\b/, 'netflix'],
];

const has = (list: string[] | undefined, re: RegExp) => (list ?? []).some((x) => re.test(normalize(x)));
const amenityRe = (word: string) => new RegExp(normalize(word).split(' ').join('\\s+'));

/** Giá trị một thuộc tính của phòng: chuỗi nếu đã xác nhận, null nếu chưa xác nhận */
function attrOf(r: Room, a: (typeof ATTRS)[number]): string | null {
  const v = (r[a.key] ?? '').trim();
  if (!v || has(r.unconfirmed, a.unconf)) return null;
  return v;
}

/** Phòng có tiện nghi `word` không: true/false đã biết, null = chưa xác nhận */
function amenityOf(r: Room, word: string): boolean | null {
  const re = amenityRe(word);
  if (r.amenities.some((x) => re.test(normalize(x)))) return true;
  if (!r.amenities.length || has(r.unconfirmed, /tien nghi/)) return null;
  return false;
}

/**
 * n: câu khách đã chuẩn hoá (canon). room: phòng khách nhắc tới (nếu có). contact: hotline để mời hỏi phần chưa xác nhận.
 * Trả null nếu câu không hỏi thuộc tính phòng.
 */
export function answerRoomFacts(h: Homestay, n: string, room: Room | null, contact: string | null): string | null {
  const attrs = ATTRS.filter((a) => a.re.test(n));
  const amens = AMENITY_WORDS.filter(([re]) => re.test(n)).map(([, w]) => w);
  if (!attrs.length && !amens.length) return null;
  const ask = contact ? ` Anh/chị hỏi chủ homestay qua ${contact} để biết chính xác nhé.` : ' Anh/chị hỏi chủ homestay để biết chính xác nhé.';
  const want = /\brieng\b/.test(n) && /\bchung\b/.test(n) ? null : /\brieng\b/.test(n) ? 'rieng' : /\bchung\b/.test(n) ? 'chung' : null;

  if (room) {
    // Hỏi về MỘT phòng: đọc đúng trường của phòng đó
    const parts: string[] = [];
    let unknown = false;
    for (const a of attrs) {
      const v = attrOf(room, a);
      if (v && a.key === 'bathroom' && want && !normalize(v).includes(want)) parts.push(`nhà vệ sinh ${v.toLowerCase()}, không phải ${want === 'rieng' ? 'riêng' : 'chung'}`);
      else if (v) parts.push(`${a.label} ${v.toLowerCase()}`);
      else { parts.push(`${a.label} chưa được xác nhận`); unknown = true; }
    }
    for (const w of amens) {
      const v = amenityOf(room, w);
      if (v === true) parts.push(`có ${w}`);
      else if (v === false) parts.push(`không thấy ghi có ${w}`);
      else { parts.push(`có ${w} hay không chưa được xác nhận`); unknown = true; }
    }
    return `Dạ phòng ${room.name}: ${parts.join('; ')}.${unknown || parts.some((p) => p.startsWith('không thấy')) ? ask : ''}`;
  }

  // Không nêu phòng: LỌC các phòng theo trường được hỏi
  const lines: string[] = [];
  for (const a of attrs) {
    const known = h.rooms.filter((r) => attrOf(r, a));
    const unknown = h.rooms.filter((r) => !attrOf(r, a));
    if (want && a.key === 'bathroom') {
      const fit = known.filter((r) => normalize(attrOf(r, a)!).includes(want));
      lines.push(fit.length ? `Phòng có nhà vệ sinh ${want === 'rieng' ? 'riêng' : 'chung'}: ${fit.map((r) => r.name).join(', ')}.` : `Hiện chưa có phòng nào được xác nhận có nhà vệ sinh ${want === 'rieng' ? 'riêng' : 'chung'}.`);
      const other = known.filter((r) => !fit.includes(r));
      if (other.length) lines.push(`${other.map((r) => `${r.name}: ${attrOf(r, a)!.toLowerCase()}`).join('; ')}.`);
    } else if (known.length) lines.push(`${a.label[0].toUpperCase() + a.label.slice(1)}: ${known.map((r) => `${r.name} ${attrOf(r, a)!.toLowerCase()}`).join('; ')}.`);
    if (unknown.length) lines.push(`${unknown.map((r) => r.name).join(', ')}: ${a.label} chưa xác nhận.`);
  }
  for (const w of amens) {
    const yes = h.rooms.filter((r) => amenityOf(r, w) === true);
    const unk = h.rooms.filter((r) => amenityOf(r, w) === null);
    lines.push(yes.length ? `Phòng có ${w}: ${yes.map((r) => r.name + (r.priceFromVnd ? ` (giá tham khảo từ ${r.priceFromVnd.toLocaleString('vi-VN')}đ/đêm)` : '')).join(', ')}.` : `Hiện chưa phòng nào được xác nhận có ${w}.`);
    if (unk.length) lines.push(`${unk.map((r) => r.name).join(', ')}: tiện nghi chưa xác nhận.`);
  }
  const uniq = [...new Set(lines)];
  const anyUnknown = uniq.some((l) => /chưa/.test(l));
  return `Dạ ${uniq.join('\n').replace(/^(\S)/, (c) => c.toLowerCase())}${anyUnknown ? ask : ''}`;
}

/** Danh sách dữ liệu còn thiếu theo từng phòng, để chủ nhà điền */
export function missingFacts(h: Homestay): { room: string; missing: string[] }[] {
  return h.rooms.map((r) => {
    const m: string[] = [];
    for (const a of ATTRS) if (!attrOf(r, a)) m.push(a.label);
    if (!r.amenities.length || has(r.unconfirmed, /tien nghi/)) m.push('tiện nghi');
    if (has(r.unconfirmed, /suc chua/)) m.push('sức chứa');
    if (!r.photos.length) m.push('ảnh thật');
    return { room: r.name, missing: m };
  }).filter((x) => x.missing.length);
}
