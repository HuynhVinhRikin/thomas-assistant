import { addDays, dayDiff, fold, toHHMM, toMin, viDate } from './text.js';

export const ACTIVE = (b) => !/huy|hủy|huỷ/i.test(b.status || '');

export const servicesOf = (shop, ids) => ids.map((id) => shop.menu.find((s) => s.id === id)).filter(Boolean);
/** Món được miễn phí khi làm kèm (freeWith trong shop.json), vd tháo gel khi làm bộ mới. Thời gian vẫn tính đủ. */
export const isGift = (s, list) => Boolean(s.freeWith?.some((id) => list.some((x) => x.id === id)));
export const total = (list) => ({ price: list.reduce((a, s) => a + (isGift(s, list) ? 0 : s.price), 0), minutes: list.reduce((a, s) => a + s.minutes, 0) });

export const staffById = (shop, id) => shop.staff.find((x) => x.id === id);

/**
 * Thợ còn rảnh trong khoảng [start, end). Dòng không ghi thợ (hoặc ghi tên lạ) vẫn chiếm một người,
 * nên khi số dòng đó bằng số thợ rảnh thì coi như hết chỗ.
 */
export function freeStaff(shop, bookings, date, start, end) {
  const rows = bookings.filter((b) => b.date === date && ACTIVE(b)).map((b) => ({ s: toMin(b.time), e: toMin(b.end), who: fold(b.staff) })).filter((b) => b.s < end && b.e > start);
  const names = shop.staff.map((x) => fold(x.name));
  const free = shop.staff.filter((x) => !rows.some((b) => b.who === fold(x.name)));
  const loose = rows.filter((b) => !names.includes(b.who));
  const peak = Math.max(0, ...[start, ...loose.map((b) => b.s)].filter((p) => p >= start && p < end).map((p) => loose.filter((b) => b.s <= p && b.e > p).length));
  return free.length > peak ? free : [];
}

const isFree = (shop, bookings, date, start, minutes, staff) => freeStaff(shop, bookings, date, start, start + minutes).some((x) => !staff || staff === 'any' || x.id === staff);

/** Giờ còn nhận được cho một ngày và tổng số phút làm. */
export function freeSlots(shop, bookings, date, minutes, now, staff) {
  const out = [];
  if (date < now.date || dayDiff(now.date, date) > shop.bookAheadDays) return out;
  for (let s = toMin(shop.open); s + minutes <= toMin(shop.close); s += shop.slotMinutes) {
    if (date === now.date && s < now.minutes + 30) continue;
    if (isFree(shop, bookings, date, s, minutes, staff)) out.push(s);
  }
  return out;
}

/** null = đặt được; ngược lại { code, message, alternatives }. */
export function checkSlot(shop, bookings, date, start, minutes, now, staff) {
  if (date < now.date) return { code: 'past', message: `Ngày ${viDate(date)} đã qua rồi ạ.` };
  if (dayDiff(now.date, date) > shop.bookAheadDays) return { code: 'too_far', message: `Tiệm nhận lịch trước tối đa ${shop.bookAheadDays} ngày, đến ${viDate(addDays(now.date, shop.bookAheadDays))} ạ.` };
  const slots = freeSlots(shop, bookings, date, minutes, now, staff);
  const near = [...slots].sort((a, b) => Math.abs(a - start) - Math.abs(b - start)).slice(0, 3).sort((a, b) => a - b).map(toHHMM);
  const fail = (code, message) => ({ code, message, alternatives: near });
  if (start < toMin(shop.open) || start + minutes > toMin(shop.close)) return fail('closed', `Tiệm mở ${shop.open}–${shop.close}, lịch này cần ${minutes} phút nên không xếp được lúc ${toHHMM(start)} ạ.`);
  if (date === now.date && start < now.minutes + 30) return fail('soon', `Giờ ${toHHMM(start)} hôm nay sát quá, tiệm cần báo trước 30 phút ạ.`);
  if (!isFree(shop, bookings, date, start, minutes, staff)) {
    const others = freeStaff(shop, bookings, date, start, start + minutes);
    const who = staffById(shop, staff)?.name;
    if (!who) return fail('full', `${toHHMM(start)} ${viDate(date)} đã kín thợ ạ.`);
    return { ...fail('full', `${toHHMM(start)} ${viDate(date)} thợ ${who} đã có khách ạ.${others.length ? ` Cùng giờ còn thợ ${others.map((x) => x.name).join(', ')}.` : ''}`), others: others.map((x) => x.name) };
  }
  return null;
}
