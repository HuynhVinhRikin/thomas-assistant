export const fold = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().replace(/\s+/g, ' ').trim();
export const money = (n) => (n % 1000 === 0 ? `${(n / 1000).toLocaleString('vi-VN')}k` : `${n.toLocaleString('vi-VN')}đ`);

const TZ = 'Asia/Ho_Chi_Minh';
/** Giờ Việt Nam, không phụ thuộc múi giờ máy chủ. */
export function nowVN(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute), stamp: `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}` };
}
export const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
export const dayDiff = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
const WD = ['CN', 'thứ 2', 'thứ 3', 'thứ 4', 'thứ 5', 'thứ 6', 'thứ 7'];
export const viDate = (iso) => `${WD[new Date(iso + 'T00:00:00Z').getUTCDay()]} ${Number(iso.slice(8))}/${Number(iso.slice(5, 7))}`;
export const toMin = (hhmm) => { const m = /^(\d{1,2})[:h](\d{2})?/.exec(String(hhmm).trim()); return m ? Number(m[1]) * 60 + Number(m[2] || 0) : NaN; };
export const toHHMM = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

const isoOf = (y, m, d) => { const t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null; };

/** Đọc ngày khách nói. Trả về YYYY-MM-DD hoặc null. */
export function parseDate(text, today) {
  const t = fold(text);
  let m = /\b(\d{1,2})\s*[/-]\s*(\d{1,2})(?:\s*[/-]\s*(\d{4}))?\b/.exec(t) || /\b(\d{1,2}) thang (\d{1,2})(?: nam (\d{4}))?/.exec(t);
  if (m) {
    const y = m[3] ? Number(m[3]) : Number(today.slice(0, 4));
    let iso = isoOf(y, Number(m[2]), Number(m[1]));
    if (iso && !m[3] && iso < today) iso = isoOf(y + 1, Number(m[2]), Number(m[1]));
    return iso;
  }
  if (/\b(ngay kia|ngay mot|mot)\b/.test(t) && !/\bmot (bo|nguoi|tieng|cai|chut)\b/.test(t)) return addDays(today, 2);
  // "mai" cũng là tên người: chỉ hiểu là ngày mai khi đi cùng từ chỉ thời gian hoặc đứng riêng
  if (/\b(ngay mai|sang mai|trua mai|chieu mai|toi mai)\b/.test(t) || /(^|\d\s*h\d*|gio|g|vao|dat|lich|hen)\s+mai\b/.test(t) || /^mai\b/.test(t)) return addDays(today, 1);
  if (/\b(hom nay|bua nay|toi nay|chieu nay|sang nay|trua nay|ti nua|lat nua)\b/.test(t)) return today;
  const dow = new Date(today + 'T00:00:00Z').getUTCDay();
  m = /\b(?:thu|t)\s?([2-7])\b/.exec(t);
  const target = m ? Number(m[1]) - 1 : /\b(chu nhat|cn)\b/.test(t) ? 0 : /\bcuoi tuan\b/.test(t) ? 6 : null;
  if (target !== null) {
    let diff = (target - dow + 7) % 7;
    if (/tuan (sau|toi)/.test(t)) diff += diff === 0 || target === 0 || target > dow ? 7 : 0;
    return addDays(today, diff);
  }
  m = /\b(?:ngay|mung|mong) (\d{1,2})\b/.exec(t);
  if (m) {
    const [y, mo] = today.split('-').map(Number);
    let iso = isoOf(y, mo, Number(m[1]));
    if (iso && iso < today) iso = isoOf(mo === 12 ? y + 1 : y, mo === 12 ? 1 : mo + 1, Number(m[1]));
    return iso;
  }
  return null;
}

/** Đọc giờ khách nói, trả về số phút trong ngày hoặc null. `bare` = đang hỏi giờ nên nhận cả số trần. */
export function parseTime(text, { open = 540, bare = false } = {}) {
  const t = fold(text);
  // Chữ có dấu giữ phân biệt "giờ" với "g"/"gel"
  let m = /\b(\d{1,2})\s*(?::|h|g(?![a-z])|gio)\s*(\d{2}|ruoi|kem \d{1,2})?/.exec(t);
  if (!m && bare) m = /^(?:luc |tam |khoang )?(\d{1,2})(?: ?(ruoi))?(?: (?:sang|trua|chieu|toi))?(?: a| nhe| nha)?$/.exec(t);
  if (!m) return null;
  let h = Number(m[1]);
  let mi = m[2] === 'ruoi' ? 30 : Number(m[2]) || 0;
  if (m[2]?.startsWith('kem')) { h -= 1; mi = 60 - Number(m[2].slice(4)); }
  if (h > 23 || mi > 59) return null;
  if (/\b(chieu|toi)\b/.test(t) && h < 12) h += 12;
  else if (!/\bsang\b/.test(t) && h * 60 < open && h >= 1 && h + 12 <= 23) h += 12; // "3h" ở tiệm mở 9h nghĩa là 15h
  return h * 60 + mi;
}

export function parsePhone(text) {
  const m = /(?:\+?84|0)(?:[ .-]?\d){9}(?!\d)/.exec(String(text));
  if (!m) return null;
  const p = m[0].replace(/\D/g, '').replace(/^84/, '0');
  return /^0[35789]\d{8}$/.test(p) ? p : null;
}
