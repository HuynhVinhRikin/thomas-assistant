// CRM giả lập của homestay Here Vũng Tàu, để agent Orchexa tra phòng trống, ghi yêu cầu đặt phòng và chuyển câu hỏi cho chủ nhà.
// Node >= 20, không cần cài gói. Website: /   CRM chủ nhà: /crm   REST: /api/*   MCP (Streamable HTTP): /mcp
// Dữ kiện về nhà và phòng lấy từ Here_Vung_Tau_KBase.txt (29/12/2026). Giá, sức chứa, giờ nhận trả phòng... là SỐ MẪU
// để demo chạy được: chủ nhà sửa ở CRM > Cài đặt. Mục nào chưa xác nhận thì công cụ báo rõ để agent không tự khẳng định.
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = Number(process.env.PORT) || 3014;
const API_KEY = process.env.API_KEY;
if (!API_KEY) { console.error("Thiếu API_KEY (xem .env)"); process.exit(1); }
const MCP_TOKEN = process.env.MCP_TOKEN; // cho /mcp/<token>: form MCP của Orchexa chưa gửi được key
const DB_FILE = process.env.DB_FILE || path.join(__dirname, "data", "db.json");
const DEMO_NOW = process.env.DEMO_NOW || ""; // ví dụ 2026-12-29T10:00 để cố định "bây giờ" khi test
const SEED = JSON.parse(fs.readFileSync(path.join(__dirname, "seed.json"), "utf8"));
const PUBLIC_URL = (process.env.PUBLIC_URL || "https://herevt.v-servia.id.vn").replace(/\/$/, "");
const imageOf = (r) => `${PUBLIC_URL}/img/${r.image}`;

const HOME = "Here Vũng Tàu";
const PHONE = "0326 088 399", IG = "https://www.instagram.com/here.vt/";
const CONTACT = `nhắn Instagram @here.vt hoặc gọi ${PHONE}`;
const DAYS_AHEAD = 180; // lịch mở trước bao nhiêu ngày
const UNKNOWN = `Chưa xác nhận. Không tự trả lời có/không: mời khách ${CONTACT}, hoặc ghi yêu cầu bằng gui_yeu_cau_cho_here.`;

class ApiError extends Error {
  constructor(status, code, message, extra = {}) { super(message); Object.assign(this, { status, code, extra }); }
}

// ---------- thời gian (giờ Việt Nam) ----------
const nowVN = () => DEMO_NOW ? `${DEMO_NOW}:00`.slice(0, 19) : new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 19);
const today = () => nowVN().slice(0, 10);
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400e3);
const WEEKDAYS = ["Chủ nhật", "Thứ hai", "Thứ ba", "Thứ tư", "Thứ năm", "Thứ sáu", "Thứ bảy"];
const dow = (d) => new Date(`${d}T00:00:00Z`).getUTCDay();
const weekday = (d) => WEEKDAYS[dow(d)];
const nightsOf = (from, to) => Array.from({ length: Math.max(0, daysBetween(from, to)) }, (_, i) => addDays(from, i));
const lastNight = () => addDays(today(), DAYS_AHEAD);

// ---------- dữ liệu ----------
let db;
const rooms = () => db.rooms;
const S = () => db.settings;
const save = () => {
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  fs.writeFileSync(`${DB_FILE}.tmp`, JSON.stringify(db, null, 2));
  fs.renameSync(`${DB_FILE}.tmp`, DB_FILE);
};
// Đơn mẫu ghi theo số ngày so với hôm nay, để lịch luôn có dữ liệu quanh ngày chạy demo
function seed() {
  const at = new Date().toISOString(), t0 = today();
  db = JSON.parse(JSON.stringify(SEED));
  db.bookings = db.bookings.map((b) => {
    const { in_days, nights, paid, ...rest } = b, check_in = addDays(t0, in_days), r = db.rooms.find((x) => x.id === b.room);
    const total = nightsOf(check_in, addDays(check_in, nights)).reduce((s, d) => s + priceOf(r, d), 0), paid_amount = Math.round(total * paid / 1000) * 1000;
    return { ...rest, check_in, check_out: addDays(check_in, nights), total, paid_amount,
      payments: paid_amount ? [{ at, amount: paid_amount, method: "Chuyển khoản", note: paid < 1 ? "Cọc" : "Thanh toán đủ", by: "Chủ nhà" }] : [],
      reschedule_count: 0, source: "mẫu", created_at: at, updated_at: at };
  });
  db.blocks = db.blocks.map(({ in_days, nights, ...rest }) => ({ ...rest, from: addDays(t0, in_days), to: addDays(t0, in_days + nights) }));
  db.requests = db.requests.map((r) => ({ ...r, created_at: at, updated_at: at }));
  db.activity = [];
  act("Hệ thống", "", "Đưa dữ liệu về mẫu");
  save();
}
function act(actor, ref, text) {
  db.activity.unshift({ at: new Date().toISOString(), actor, ref, text });
  db.activity.length = Math.min(db.activity.length, 500);
}
const nextId = (list, prefix, start) => `${prefix}${Math.max(start, ...list.map((x) => Number(String(x.id).slice(prefix.length)) || 0)) + 1}`;

// ---------- giá và phòng trống ----------
const priceType = (d) => (S().holidays.includes(d) ? "Lễ" : [5, 6].includes(dow(d)) ? "Cuối tuần" : "Ngày thường");
const priceOf = (r, d) => ({ "Lễ": r.price_holiday, "Cuối tuần": r.price_weekend, "Ngày thường": r.price_weekday })[priceType(d)];
const holds = (b) => ["pending", "confirmed", "checked_in"].includes(b.status);
function nightState(r, night, ignoreId) {
  const b = db.bookings.find((x) => holds(x) && x.id !== ignoreId && x.room === r.id && x.check_in <= night && night < x.check_out);
  if (b) return { free: false, reason: b.status === "pending" ? "Đang có yêu cầu chờ xác nhận" : "Đã có khách", booking_id: b.id };
  const k = db.blocks.find((x) => x.room === r.id && x.from <= night && night < x.to);
  if (k) return { free: false, reason: k.reason || "Chủ nhà khoá lịch", block_id: k.id };
  return { free: true };
}
const priceNote = () => S().prices_confirmed ? "Giá theo bảng giá Here đã cập nhật." : "GIÁ THAM KHẢO, chưa được Here xác nhận: khi báo cho khách phải nói là giá tham khảo, Here sẽ xác nhận lại khi chốt.";
function quote(r, checkIn, checkOut, ignoreId) {
  const nights = nightsOf(checkIn, checkOut).map((d) => ({ night: d, weekday: weekday(d), price_type: priceType(d), price: priceOf(r, d), ...nightState(r, d, ignoreId) }));
  const total = nights.reduce((s, n) => s + n.price, 0);
  return { room_id: r.id, room_name: r.name, image_url: imageOf(r), ...(r.image_note ? { image_note: r.image_note } : {}), max_guests: r.max_guests, bathroom: r.bathroom || "Chưa xác nhận",
    available: nights.every((n) => n.free), busy_nights: nights.filter((n) => !n.free).map((n) => n.night),
    nights: nights.map(({ booking_id, block_id, ...n }) => n), total, currency: "VND", price_confirmed: !!S().prices_confirmed };
}

// ---------- kiểm tra đầu vào ----------
const fold = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/gi, "d").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
function phoneOf(v) {
  const p = String(v ?? "").replace(/\D/g, "").replace(/^84(?=\d{9}$)/, "0");
  if (!/^0\d{9,10}$/.test(p)) throw new ApiError(400, "invalid_phone", "Số điện thoại không hợp lệ, cần 10 số bắt đầu bằng 0. Hỏi lại khách.");
  return p;
}
const roomList = () => rooms().map((r) => ({ room_id: r.id, room_name: r.name }));
function roomOf(v, required = true) {
  const q = fold(v).replace(/^phong /, "");
  if (!q) { if (required) throw new ApiError(400, "missing_room", "Thiếu tên phòng.", { rooms: roomList() }); return null; }
  const r = rooms().find((x) => fold(x.id) === q || fold(x.name) === q) || rooms().find((x) => x.aliases.some((a) => q === a || q.includes(a)));
  if (!r) throw new ApiError(400, "unknown_room", "Here không có phòng tên này. Phòng của Here: Bãi Trước, Bãi Sau, Bãi Dứa, Bãi Dâu (tên bãi biển cũng là tên phòng).", { rooms: roomList() });
  return r;
}
function dateOf(v, name) {
  const d = String(v ?? "").trim();
  const t = new Date(`${d}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(t) || t.toISOString().slice(0, 10) !== d)
    throw new ApiError(400, "invalid_date", `${name} phải có dạng YYYY-MM-DD và là ngày có thật. Hôm nay là ${today()} (${weekday(today())}).`);
  return d;
}
function stayOf(x) {
  const checkIn = dateOf(x.check_in, "check_in"), checkOut = dateOf(x.check_out, "check_out");
  if (checkOut <= checkIn) throw new ApiError(400, "invalid_stay", "Ngày trả phòng phải sau ngày nhận phòng ít nhất 1 đêm.");
  if (checkIn < today()) throw new ApiError(400, "past_date", `Ngày nhận phòng ${checkIn} đã qua. Hôm nay là ${today()} (${weekday(today())}).`);
  if (addDays(checkOut, -1) > lastNight())
    throw new ApiError(400, "out_of_range", `Lịch mới mở tới đêm ${lastNight()}. Nói với khách là chưa mở lịch ngày này, mời khách ${CONTACT}. KHÔNG tự báo còn phòng.`, { handoff: true });
  if (daysBetween(checkIn, checkOut) > 30) throw new ApiError(400, "too_long", `Ở trên 30 đêm: mời khách ${CONTACT} để Here báo giá ở dài ngày.`, { handoff: true });
  return { checkIn, checkOut };
}
const intOf = (v, def, name, min = 0) => {
  if (v === undefined || v === null || v === "") return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min) throw new ApiError(400, "invalid_number", `${name} phải là số nguyên từ ${min}.`);
  return n;
};
const text = (v, max = 500) => String(v ?? "").trim().slice(0, max);

// ---------- hiển thị ----------
const STATUS = { pending: "Chờ Here xác nhận", confirmed: "Đã xác nhận", checked_in: "Đang ở", checked_out: "Đã trả phòng", cancelled: "Đã hủy", no_show: "Không đến" };
const REQ_STATUS = { new: "Mới", contacted: "Đã liên hệ", done: "Đã xong" };
const TOPICS = ["Đặt phòng / giá", "Đậu ô tô / đường vào", "Thuê nguyên căn", "Phòng có WC riêng", "Đổi / hủy đơn", "Trẻ em / thú cưng", "Khác"];
const policy = (k) => S().policies[k]?.trim() || null;
const policiesView = () => Object.fromEntries(Object.entries(S().policy_labels).map(([k, label]) => [k, { label, value: policy(k) || UNKNOWN, confirmed: !!policy(k) }]));
const viewRoom = (r) => ({ room_id: r.id, room_name: r.name, image_url: imageOf(r), ...(r.image_note ? { image_note: r.image_note } : {}), summary: r.summary, features: r.features,
  bathroom: r.bathroom || "Chưa xác nhận", view: r.view || "Chưa xác nhận", bed: r.bed || "Chưa xác nhận",
  max_guests: r.max_guests, max_guests_confirmed: !!r.max_guests_confirmed, unconfirmed: r.unconfirmed, agent_note: r.agent_note,
  price_weekday: r.price_weekday, price_weekend: r.price_weekend, price_holiday: r.price_holiday, price_confirmed: !!S().prices_confirmed });
const viewBooking = (b) => {
  const r = rooms().find((x) => x.id === b.room);
  return { booking_id: b.id, status: STATUS[b.status], status_code: b.status, customer_name: b.customer_name, customer_phone: b.customer_phone,
    room_id: b.room, room_name: r?.name, check_in: b.check_in, check_out: b.check_out, check_in_at: `${b.check_in}T14:00:00+07:00`,
    nights: daysBetween(b.check_in, b.check_out), guests: b.guests, total: b.total, price_confirmed: !!b.price_confirmed, paid_amount: b.paid_amount || 0,
    currency: "VND", ...(b.arrival_time ? { arrival_time: b.arrival_time } : {}), ...(b.vehicle ? { vehicle: b.vehicle } : {}),
    note: b.note || "", ...(b.cancel_reason ? { cancel_reason: b.cancel_reason } : {}) };
};
const viewRequest = (q) => ({ request_id: q.id, status: REQ_STATUS[q.status], customer_name: q.customer_name, customer_phone: q.customer_phone,
  topic: q.topic, question: q.question, ...(q.booking_id ? { booking_id: q.booking_id } : {}), ...(q.answer ? { answer: q.answer } : {}), created_at: q.created_at });
const changePolicy = () => policy("cancel") || "Here chưa công bố chính sách đổi hủy và hoàn cọc. Không hứa hoàn tiền: nói với khách Here sẽ liên hệ để thống nhất.";

function bookingsOfPhone(phone) {
  const rank = { checked_in: 0, confirmed: 1, pending: 1, checked_out: 2, no_show: 3, cancelled: 3 };
  return db.bookings.filter((y) => y.customer_phone === phone)
    .sort((a, c) => (rank[a.status] ?? 2) - (rank[c.status] ?? 2) || a.check_in.localeCompare(c.check_in));
}
// Có mã thì mã phải khớp SĐT. Không có mã: SĐT chỉ có một đơn còn hiệu lực thì lấy đơn đó.
function ownedBooking(x) {
  if (!String(x.customer_phone ?? "").trim()) throw new ApiError(400, "missing_phone", "Cần số điện thoại khách đã dùng khi đặt. Hỏi khách.");
  const phone = phoneOf(x.customer_phone);
  const id = String(x.booking_id ?? "").trim().toUpperCase().replace(/\s+/g, "");
  if (!id) {
    const L = bookingsOfPhone(phone).filter((y) => ["pending", "confirmed"].includes(y.status));
    if (!L.length) throw new ApiError(404, "not_found", "Số điện thoại này chưa có đơn nào còn hiệu lực. Nhờ khách kiểm tra lại số đã dùng khi đặt.");
    if (L.length > 1) throw new ApiError(409, "many_bookings", `Số này có ${L.length} đơn: ${L.map((y) => `${y.id} (${y.check_in} → ${y.check_out})`).join(", ")}. Hỏi khách muốn đơn nào rồi gọi lại kèm mã.`);
    return L[0];
  }
  const b = db.bookings.find((y) => y.id === id && y.customer_phone === phone);
  if (!b) { log(`tra đơn không khớp: ${id.slice(0, 12)}`); throw new ApiError(404, "not_found", "Mã đơn và số điện thoại không khớp. Không tiết lộ thông tin, nhờ khách kiểm tra lại."); }
  return b;
}
const timeOf = (v) => {
  const s = String(v ?? "").trim().toLowerCase().replace(/h$/, ":00").replace(/h(\d\d)$/, ":$1").replace(/^(\d)(?=:)/, "0$1");
  const t = /^\d{1,2}$/.test(s) ? `${s.padStart(2, "0")}:00` : s;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) throw new ApiError(400, "invalid_time", "arrival_time phải có dạng HH:mm, ví dụ 15:30.");
  return t;
};

// Sửa phòng / ngày / số khách / giờ đến / phương tiện / ghi chú của một đơn. staff=true: chủ nhà sửa, đơn giữ trạng thái và được vượt sức chứa.
function changeBooking(b, x, staff) {
  const editable = staff ? ["pending", "confirmed", "checked_in"] : ["pending", "confirmed"];
  if (!editable.includes(b.status)) throw new ApiError(409, "not_changeable", `Đơn đang ${STATUS[b.status]}, không sửa được.${staff ? "" : ` Mời khách ${CONTACT}.`}`, { handoff: !staff });
  const has = (k) => x[k] !== undefined && x[k] !== null && x[k] !== "";
  const changes = [], previous = { room: b.room, check_in: b.check_in, check_out: b.check_out, guests: b.guests, total: b.total };
  const room = has("room") ? roomOf(x.room) : rooms().find((r) => r.id === b.room);
  let checkIn = b.check_in, checkOut = b.check_out;
  if (has("check_in") || has("check_out")) {
    if (b.status === "checked_in") throw new ApiError(409, "in_house", "Khách đang ở: chỉ sửa được giờ đến, phương tiện, ghi chú.");
    ({ checkIn, checkOut } = stayOf({ check_in: has("check_in") ? x.check_in : b.check_in, check_out: has("check_out") ? x.check_out : b.check_out }));
  }
  if (room.id !== b.room && b.status === "checked_in") throw new ApiError(409, "in_house", "Khách đang ở: đổi phòng thì làm trực tiếp tại nhà, không đổi trong hệ thống.");
  const guests = has("guests") ? intOf(x.guests, b.guests, "guests", 1) : b.guests;
  if (guests > room.max_guests && !staff) throw new ApiError(400, "over_capacity", `Phòng ${room.name} nhận tối đa ${room.max_guests} khách. Gợi ý đặt thêm phòng hoặc ghi yêu cầu cho chủ nhà.`);
  const moved = room.id !== b.room || checkIn !== b.check_in || checkOut !== b.check_out;
  if (moved) {
    const q = quote(room, checkIn, checkOut, b.id);
    if (!q.available) {
      const alt = rooms().filter((o) => o.id !== room.id).map((o) => quote(o, checkIn, checkOut, b.id)).filter((o) => o.available).map(({ nights, ...o }) => o);
      throw new ApiError(409, "not_available", `Phòng ${room.name} không trống các đêm ${q.busy_nights.join(", ")}.`, { busy_nights: q.busy_nights, alternatives: alt });
    }
    if (room.id !== b.room) changes.push(`phòng ${rooms().find((r) => r.id === b.room)?.name} → ${room.name}`);
    if (checkIn !== b.check_in || checkOut !== b.check_out) changes.push(`ngày ${b.check_in} → ${b.check_out} thành ${checkIn} → ${checkOut}`);
    Object.assign(b, { room: room.id, check_in: checkIn, check_out: checkOut, total: q.total });
  }
  if (guests !== b.guests) { changes.push(`số khách ${b.guests} → ${guests}`); b.guests = guests; }
  if (x.arrival_time !== undefined) { const t = x.arrival_time === "" ? "" : timeOf(x.arrival_time); if (t !== b.arrival_time) { changes.push(`giờ đến ${t || "bỏ trống"}`); b.arrival_time = t; } }
  if (x.vehicle !== undefined && text(x.vehicle, 40) !== b.vehicle) { b.vehicle = text(x.vehicle, 40); changes.push(`phương tiện ${b.vehicle || "bỏ trống"}`); }
  if (x.note !== undefined && text(x.note) !== b.note) { b.note = text(x.note); changes.push("ghi chú"); }
  const reconfirm = !staff && b.status === "confirmed" && (moved || guests !== previous.guests);
  if (reconfirm) b.status = "pending";
  if (changes.length) b.updated_at = new Date().toISOString();
  return { changes, previous, reconfirm };
}

// ---------- công cụ (REST và MCP dùng chung) ----------
const str = (description) => ({ type: "string", description });
const int = (description) => ({ type: "integer", description });
const P = {
  check_in: str("Ngày nhận phòng, dạng YYYY-MM-DD"),
  check_out: str("Ngày trả phòng, dạng YYYY-MM-DD. Ở 1 đêm thì là ngày hôm sau ngày nhận"),
  room: str("Tên phòng: Bãi Trước, Bãi Sau, Bãi Dứa hoặc Bãi Dâu (mã BAI_TRUOC, BAI_SAU, BAI_DUA, BAI_DAU)"),
  guests: int("Tổng số khách ở phòng này"),
  phone: str("Số điện thoại khách"),
  id: str("Mã đơn dạng HR1001, lấy từ lời khách hoặc kết quả công cụ. Không tự nghĩ ra."),
};
// Tên công cụ ĐỌC cố ý không chứa book / appoint / schedule: Orchexa (booking_claim_guard) coi các chữ đó là bằng chứng đã đặt.
const tools = [
  { name: "thong_tin_homestay", method: "GET", path: "/api/info", props: {}, required: [],
    description: "Thông tin chung của Here Vũng Tàu: địa chỉ, cách liên hệ, chỉ đường, không gian, khu vực xung quanh, và các chính sách (giờ nhận trả phòng, cọc, đổi hủy, đậu ô tô, trẻ em, thú cưng, bếp, ăn sáng, thuê nguyên căn). Chính sách nào confirmed=false thì KHÔNG tự trả lời có hay không, mời khách liên hệ Here. Chỉ đọc.",
    run: () => ({ name: HOME, ...S().info, phone: PHONE, instagram: IG, policies: policiesView(),
      rooms: rooms().map((r) => ({ room_id: r.id, room_name: r.name, summary: r.summary })), today: today(), today_weekday: weekday(today()) }) },

  { name: "list_rooms", method: "GET", path: "/api/rooms", props: {}, required: [],
    description: "Xem 4 phòng của Here (Bãi Trước, Bãi Sau, Bãi Dứa, Bãi Dâu): tiện nghi đã xác nhận, nhà vệ sinh, hướng nhìn, sức chứa, giá tham khảo, và mục còn chưa xác nhận (unconfirmed). Không áp mô tả phòng này cho phòng khác. Mỗi phòng có image_url để gửi kèm; phòng có image_note thì ảnh chỉ là minh họa, phải nói rõ với khách. Không cho biết còn hay hết phòng: muốn biết thì gọi check_room_availability.",
    run: () => ({ rooms: rooms().map(viewRoom), weekend_nights: "Đêm thứ sáu và thứ bảy", holiday_nights: S().holidays, price_note: priceNote() }) },

  { name: "check_room_availability", method: "GET", path: "/api/availability",
    props: { check_in: P.check_in, check_out: P.check_out, guests: P.guests, room: { ...P.room, description: P.room.description + ". Bỏ trống để xem cả 4 phòng" } },
    required: ["check_in", "check_out"],
    description: "Xem phòng nào còn trống và giá từng đêm cho một kỳ ở. LUÔN gọi trước khi báo còn phòng hay báo giá, không trả lời theo trí nhớ hay theo ảnh lịch trên Instagram. available=true nghĩa là mọi đêm đều trống. Nếu price_confirmed=false thì giá là giá tham khảo. Còn trống KHÔNG có nghĩa là đã giữ chỗ.",
    run: (x) => {
      const { checkIn, checkOut } = stayOf(x), guests = intOf(x.guests, 0, "guests", 0), want = roomOf(x.room, false);
      const all = rooms().map((r) => ({ ...quote(r, checkIn, checkOut), fits_guests: !guests || guests <= r.max_guests }));
      const main = want ? all.filter((q) => q.room_id === want.id) : all;
      const out = { check_in: checkIn, check_out: checkOut, nights: daysBetween(checkIn, checkOut), ...(guests ? { guests } : {}), results: main,
        free_rooms: all.filter((q) => q.available).map((q) => q.room_name), price_note: priceNote(),
        hold_note: "Kết quả chỉ để tư vấn, chưa giữ chỗ. Muốn đặt thì gọi create_booking để gửi yêu cầu; Here xác nhận rồi mới chắc chắn." };
      if (want && !main[0].available) out.alternatives = all.filter((q) => q.room_id !== want.id && q.available).map(({ nights, ...q }) => q);
      if (guests && !all.some((q) => q.fits_guests)) out.group_note = `Không phòng nào nhận ${guests} khách (sức chứa ${S().capacity_confirmed ? "" : "tham khảo, "}tối đa ${Math.max(...rooms().map((r) => r.max_guests))} khách/phòng). Gợi ý chia nhiều phòng, hoặc mời khách hỏi Here về thuê nguyên căn.`;
      return out;
    } },

  { name: "create_booking", method: "POST", path: "/api/bookings",
    props: { room: P.room, check_in: P.check_in, check_out: P.check_out, guests: P.guests, customer_name: str("Họ tên khách"), customer_phone: P.phone,
      arrival_time: str("Giờ dự kiến đến, HH:mm, nếu khách nói"), vehicle: str("Phương tiện: xe máy / ô tô / taxi, nếu khách nói. Đi ô tô thì nhắc khách gọi Here hỏi chỗ đậu"), note: str("Yêu cầu riêng, nếu có") },
    required: ["room", "check_in", "check_out", "guests", "customer_name", "customer_phone"],
    description: "Gửi yêu cầu đặt phòng tới Here, trạng thái Chờ Here xác nhận. Chỉ gọi khi khách đã đồng ý sau khi nghe phòng và giá, và đã có tên phòng, ngày nhận, ngày trả, số khách, họ tên, SĐT. Với Bãi Dứa phải nói trước là dùng nhà vệ sinh chung. Trả về booking_id: đọc đúng mã cho khách. Nói rõ chưa giữ chỗ chắc chắn cho tới khi Here gọi hoặc nhắn xác nhận. Không đọc số tài khoản, không nhận số thẻ.",
    outcome: "appointment.booked",
    run: (x) => {
      const r = roomOf(x.room), { checkIn, checkOut } = stayOf(x), guests = intOf(x.guests, 0, "guests", 1);
      const phone = phoneOf(x.customer_phone), name = text(x.customer_name, 80);
      if (!name) throw new ApiError(400, "missing_name", "Thiếu họ tên khách.");
      if (guests > r.max_guests && !x._staff) throw new ApiError(400, "over_capacity", `Phòng ${r.name} nhận tối đa ${r.max_guests} khách${r.max_guests_confirmed ? "" : " (số tham khảo, chưa xác nhận)"}. Gợi ý đặt thêm phòng, hoặc ghi yêu cầu cho Here bằng gui_yeu_cau_cho_here.`);
      const same = db.bookings.find((b) => holds(b) && b.customer_phone === phone && b.room === r.id && b.check_in === checkIn && b.check_out === checkOut);
      if (same) return { ...viewBooking(same), already_existed: true }; // agent gọi lặp thì không tạo đơn thứ hai
      const q = quote(r, checkIn, checkOut);
      if (!q.available) {
        const alt = rooms().filter((o) => o.id !== r.id).map((o) => quote(o, checkIn, checkOut)).filter((o) => o.available).map(({ nights, ...o }) => o);
        throw new ApiError(409, "not_available", `Phòng ${r.name} không trống các đêm ${q.busy_nights.join(", ")}.`, { busy_nights: q.busy_nights, alternatives: alt });
      }
      const now = new Date().toISOString();
      const b = { id: nextId(db.bookings, "HR", 1000), customer_name: name, customer_phone: phone, room: r.id, check_in: checkIn, check_out: checkOut, guests,
        status: x._staff ? "confirmed" : "pending", total: q.total, price_confirmed: !!S().prices_confirmed, paid_amount: 0, payments: [],
        arrival_time: x.arrival_time ? timeOf(x.arrival_time) : "", vehicle: text(x.vehicle, 40), note: text(x.note),
        reschedule_count: 0, source: x._staff ? "chủ nhà" : "agent", created_at: now, updated_at: now };
      db.bookings.push(b); save();
      return { ...viewBooking(b), price_note: priceNote(),
        ...(r.bathroom === "Dùng chung" ? { reminder: `Phòng ${r.name} dùng nhà vệ sinh chung.` } : {}),
        ...(/o ?to|oto|xe hoi|car/.test(fold(b.vehicle)) ? { parking_note: `Khách đi ô tô: nhắc khách gọi ${PHONE} hỏi điểm đậu trước khi đến (đường vào có dốc).` } : {}),
        next_step: `Yêu cầu đã gửi, CHƯA giữ chỗ chắc chắn. Here sẽ gọi hoặc nhắn khách để xác nhận phòng, giá và cọc. Khách cần gấp thì ${CONTACT}.` };
    } },

  { name: "tra_cuu_don", method: "GET", path: "/api/bookings/lookup", props: { booking_id: { ...P.id, description: "Không bắt buộc. Mã đơn HR1001 nếu khách có" }, customer_phone: P.phone },
    required: ["customer_phone"],
    description: "Xem lại đơn của khách. CHỈ CẦN số điện thoại: có SĐT là gọi ngay. Không truyền mã thì trả mọi đơn và yêu cầu của số đó (đơn còn hiệu lực xếp trước). Có mã thì trả đúng đơn đó, mã phải khớp SĐT. Kết quả có change_policy để giải thích trước khi khách đổi hay hủy. Chỉ đọc.",
    run: (x) => {
      const id = String(x.booking_id ?? "").trim().toUpperCase();
      if (id) { const b = ownedBooking(x); return { type: "one", ...viewBooking(b), change_policy: changePolicy() }; }
      if (!String(x.customer_phone ?? "").trim()) throw new ApiError(400, "missing_phone", "Cần số điện thoại khách đã dùng khi đặt. Hỏi khách.");
      const phone = phoneOf(x.customer_phone), L = bookingsOfPhone(phone), Q = db.requests.filter((y) => y.customer_phone === phone);
      if (!L.length && !Q.length) throw new ApiError(404, "not_found", "Số điện thoại này chưa có đơn hay yêu cầu nào. Nhờ khách kiểm tra lại số đã dùng.");
      const active = L.filter((b) => ["checked_in", "confirmed", "pending"].includes(b.status));
      return { type: "by_phone", customer_phone: phone, customer_name: (L[0] || Q[0]).customer_name, active_bookings: active.length,
        bookings: L.map(viewBooking), requests: Q.map(viewRequest), change_policy: changePolicy(),
        hint: active.length > 1 ? "Khách có nhiều đơn còn hiệu lực: đọc tóm tắt từng đơn (mã, phòng, ngày) rồi hỏi khách muốn xem đơn nào." : "Đọc lại cho khách: phòng, ngày nhận/trả, số khách, trạng thái, tiền." };
    } },

  { name: "reschedule_booking", method: "POST", path: "/api/bookings/{booking_id}/reschedule",
    props: { booking_id: P.id, customer_phone: P.phone, check_in: { ...P.check_in, description: "Ngày nhận phòng MỚI, YYYY-MM-DD" }, check_out: { ...P.check_out, description: "Ngày trả phòng MỚI, YYYY-MM-DD" } },
    required: ["booking_id", "customer_phone", "check_in", "check_out"],
    description: "Đổi ngày của đơn, giữ nguyên mã và phòng. Chỉ gọi khi khách đã xác nhận ngày mới. Công cụ kiểm tra phòng còn trống ngày mới và trả chênh lệch giá. Đơn đã xác nhận thì việc đổi chuyển về Chờ Here xác nhận lại.",
    outcome: "appointment.rescheduled",
    run: (x) => {
      const b = ownedBooking(x);
      if (!["pending", "confirmed"].includes(b.status)) throw new ApiError(409, "not_changeable", `Đơn đang ${STATUS[b.status]}, không đổi ngày qua trợ lý được. Mời khách ${CONTACT}.`, { handoff: true });
      if (b.reschedule_count >= 2) throw new ApiError(409, "too_many_changes", `Đơn đã đổi ngày ${b.reschedule_count} lần. Mời khách ${CONTACT} để Here xử lý.`, { handoff: true });
      const { checkIn, checkOut } = stayOf(x), r = rooms().find((y) => y.id === b.room), q = quote(r, checkIn, checkOut, b.id);
      if (!q.available) {
        const alt = rooms().filter((o) => o.id !== r.id).map((o) => quote(o, checkIn, checkOut)).filter((o) => o.available).map(({ nights, ...o }) => o);
        throw new ApiError(409, "not_available", `Phòng ${r.name} không trống các đêm ${q.busy_nights.join(", ")}.`, { busy_nights: q.busy_nights, other_free_rooms: alt });
      }
      const previous = { check_in: b.check_in, check_out: b.check_out, total: b.total };
      const reconfirm = b.status === "confirmed";
      Object.assign(b, { check_in: checkIn, check_out: checkOut, total: q.total, status: "pending", reschedule_count: b.reschedule_count + 1, updated_at: new Date().toISOString() }); save();
      return { ...viewBooking(b), previous, price_difference: q.total - previous.total, change_policy: changePolicy(),
        next_step: reconfirm ? "Đơn chuyển về Chờ Here xác nhận lại ngày mới. Tiền cọc đã chuyển giữ nguyên cho đơn." : "Here sẽ xác nhận ngày mới với khách." };
    } },

  { name: "update_booking", method: "POST", path: "/api/bookings/{booking_id}/update",
    props: { booking_id: P.id, customer_phone: P.phone, room: { ...P.room, description: "Phòng MỚI nếu khách muốn đổi phòng" }, guests: { ...P.guests, description: "Số khách MỚI" },
      arrival_time: str("Giờ đến dự kiến mới, HH:mm"), vehicle: str("Phương tiện mới: xe máy / ô tô / taxi"), note: str("Ghi chú hoặc yêu cầu riêng mới (thay ghi chú cũ)") },
    required: ["booking_id", "customer_phone"],
    description: "Sửa đơn đã có: đổi phòng, số khách, giờ đến, phương tiện hoặc ghi chú. Chỉ truyền mục khách muốn đổi. Đổi NGÀY thì dùng reschedule_booking. Công cụ kiểm tra phòng mới còn trống, sức chứa, rồi trả giá mới. Đơn đã xác nhận mà đổi phòng hay số khách thì chuyển về chờ chủ nhà xác nhận lại. Chỉ gọi khi khách đã xác nhận thay đổi.",
    run: (x) => {
      const b = ownedBooking(x);
      if (x.check_in !== undefined || x.check_out !== undefined) throw new ApiError(400, "use_reschedule", "Đổi ngày thì gọi reschedule_booking.");
      const { changes, previous, reconfirm } = changeBooking(b, x, false);
      if (!changes.length) return { ...viewBooking(b), changed: false, message: "Không có gì thay đổi so với đơn hiện tại." };
      save();
      return { ...viewBooking(b), changed: true, changes, previous, price_difference: b.total - previous.total,
        next_step: reconfirm ? "Đơn chuyển về chờ xác nhận lại. Chủ nhà sẽ liên hệ khách để xác nhận thay đổi." : "Đã cập nhật đơn." };
    } },

  { name: "cancel_booking", method: "POST", path: "/api/bookings/{booking_id}/cancel", props: { booking_id: P.id, customer_phone: P.phone, reason: str("Lý do hủy, nếu khách nói") },
    required: ["booking_id", "customer_phone"],
    description: "Hủy đơn. Trước khi gọi: tra_cuu_don, đọc change_policy cho khách và chờ khách đồng ý hủy. Không tự hứa hoàn cọc: đơn đã đóng tiền thì Here sẽ liên hệ khách về khoản cọc.",
    outcome: "appointment.cancelled",
    run: (x) => {
      const b = ownedBooking(x);
      if (b.status === "cancelled") return { ...viewBooking(b), already_cancelled: true };
      if (!["pending", "confirmed"].includes(b.status)) throw new ApiError(409, "not_cancellable", `Đơn đang ${STATUS[b.status]}, không hủy qua trợ lý được. Mời khách ${CONTACT}.`, { handoff: true });
      Object.assign(b, { status: "cancelled", cancel_reason: text(x.reason), updated_at: new Date().toISOString() }); save();
      return { ...viewBooking(b), change_policy: changePolicy(),
        refund_note: b.paid_amount ? `Đơn đã đóng ${b.paid_amount.toLocaleString("vi-VN")}đ. Here sẽ liên hệ khách về khoản này theo chính sách, không hứa hoàn tiền.` : "Đơn chưa đóng tiền." };
    } },

  { name: "gui_yeu_cau_cho_here", method: "POST", path: "/api/requests",
    props: { customer_name: str("Họ tên khách"), customer_phone: P.phone, topic: str(`Chủ đề, một trong: ${TOPICS.join("; ")}`), question: str("Câu hỏi hoặc yêu cầu của khách, ghi đủ ý để Here trả lời"),
      booking_id: { ...P.id, description: "Không bắt buộc. Mã đơn liên quan, nếu có" } },
    required: ["customer_name", "customer_phone", "question"],
    description: "Ghi câu hỏi hoặc yêu cầu của khách để chủ nhà Here gọi lại: chỗ đậu ô tô, thuê nguyên căn, cần WC riêng, giá ở dài ngày, trẻ em, thú cưng, hay mọi điều chưa có trong dữ liệu. Gọi khi khách muốn được Here liên hệ. Trả về request_id.",
    outcome: "lead.created",
    run: (x) => {
      const phone = phoneOf(x.customer_phone), name = text(x.customer_name, 80), question = text(x.question, 1000);
      if (!name) throw new ApiError(400, "missing_name", "Thiếu họ tên khách.");
      if (!question) throw new ApiError(400, "missing_question", "Thiếu nội dung câu hỏi.");
      const topic = TOPICS.find((t) => fold(t) === fold(x.topic)) || TOPICS.find((t) => fold(x.topic) && fold(t).includes(fold(x.topic))) || "Khác";
      const same = db.requests.find((q) => q.status === "new" && q.customer_phone === phone && q.question === question);
      if (same) return { ...viewRequest(same), already_existed: true };
      const now = new Date().toISOString();
      const q = { id: nextId(db.requests, "YC", 500), customer_name: name, customer_phone: phone, topic, question, booking_id: text(x.booking_id, 20).toUpperCase(), status: "new", answer: "", source: "agent", created_at: now, updated_at: now };
      db.requests.push(q); save();
      return { ...viewRequest(q), next_step: `Here sẽ gọi hoặc nhắn khách theo số ${phone}. Cần gấp thì khách gọi ${PHONE}.` };
    } },
];

// Ghi nhật ký khi trợ lý (MCP / REST) thay đổi dữ liệu
const DESCRIBE = {
  create_booking: (d) => d.already_existed ? null : `Yêu cầu đặt ${d.booking_id}: ${d.customer_name}, phòng ${d.room_name}, ${d.check_in} → ${d.check_out}, ${d.guests} khách`,
  update_booking: (d) => d.changed ? `Sửa đơn ${d.booking_id}: ${d.changes.join("; ")}` : null,
  reschedule_booking: (d) => `Đổi ngày đơn ${d.booking_id} từ ${d.previous.check_in} sang ${d.check_in} → ${d.check_out}`,
  cancel_booking: (d) => d.already_cancelled ? null : `Hủy đơn ${d.booking_id}${d.cancel_reason ? `, lý do: ${d.cancel_reason}` : ""}`,
  gui_yeu_cau_cho_here: (d) => d.already_existed ? null : `Yêu cầu ${d.request_id} (${d.topic}): ${d.customer_name}: ${d.question.slice(0, 120)}`,
};
function runTool(t, args, actor) {
  const data = t.run(args);
  const msg = DESCRIBE[t.name]?.(data);
  if (msg) { act(actor, data.booking_id || data.request_id, msg); save(); }
  return data;
}

// ---------- màn hình chủ nhà (cần API key) ----------
function staff(req, p, url, body) {
  const OWNER = "Chủ nhà";
  const touch = (x) => { x.updated_at = new Date().toISOString(); };
  if (req.method === "GET" && p === "/api/dashboard") {
    const from = url.searchParams.get("from") || addDays(today(), -7);
    const days = nightsOf(from, addDays(today(), 63));
    return { now: nowVN(), today: today(), home: HOME, settings: S(), rooms: rooms().map((r) => ({ ...r, image_url: `/img/${r.image}` })),
      calendar: days.map((d) => ({ night: d, weekday: weekday(d), price_type: priceType(d),
        rooms: Object.fromEntries(rooms().map((r) => [r.id, { ...nightState(r, d), price: priceOf(r, d) }])) })),
      bookings: db.bookings.map((b) => ({ ...viewBooking(b), source: b.source, reschedule_count: b.reschedule_count, payments: b.payments || [],
        balance: ["cancelled", "no_show"].includes(b.status) ? 0 : b.total - (b.paid_amount || 0), created_at: b.created_at, updated_at: b.updated_at })),
      requests: db.requests.map((q) => ({ ...viewRequest(q), status_code: q.status, source: q.source, updated_at: q.updated_at })),
      blocks: db.blocks, activity: db.activity.slice(0, 200), topics: TOPICS, statuses: STATUS };
  }
  let m;
  if (req.method === "POST" && p === "/api/admin/bookings") {
    const d = tools.find((t) => t.name === "create_booking").run({ ...body, _staff: true });
    if (!d.already_existed) act(OWNER, d.booking_id, `Tạo đơn ${d.booking_id}: ${d.customer_name}, phòng ${d.room_name}, ${d.check_in} → ${d.check_out}`), save();
    return d;
  }
  if (req.method === "POST" && (m = p.match(/^\/api\/admin\/bookings\/([^/]+)\/(payment|confirm|checkin|checkout|noshow|cancel)$/))) {
    const b = db.bookings.find((x) => x.id === decodeURIComponent(m[1]));
    if (!b) throw new ApiError(404, "not_found", "Không có đơn này.");
    const need = (...s) => { if (!s.includes(b.status)) throw new ApiError(409, "bad_state", `Đơn đang ${STATUS[b.status]}.`); };
    if (m[2] === "payment") {
      const amount = Math.round(Number(body.amount));
      if (!(amount > 0)) throw new ApiError(400, "invalid_amount", "Số tiền phải lớn hơn 0.");
      need("pending", "confirmed", "checked_in");
      const method = ["Tiền mặt", "Chuyển khoản"].includes(body.method) ? body.method : "Chuyển khoản";
      b.payments.push({ at: new Date().toISOString(), amount, method, note: text(body.note, 100), by: OWNER });
      b.paid_amount = (b.paid_amount || 0) + amount;
      touch(b); act(OWNER, b.id, `Thu ${amount.toLocaleString("vi-VN")}đ (${method}) cho đơn ${b.id}`);
    } else if (m[2] === "confirm") {
      need("pending");
      if (body.total !== undefined && body.total !== "") { const t = Math.round(Number(body.total)); if (!(t >= 0)) throw new ApiError(400, "invalid_amount", "Tổng tiền không hợp lệ."); b.total = t; }
      Object.assign(b, { status: "confirmed", price_confirmed: true }); touch(b); act(OWNER, b.id, `Xác nhận đơn ${b.id} (${b.total.toLocaleString("vi-VN")}đ)`);
    } else if (m[2] === "checkin") {
      need("pending", "confirmed"); b.status = "checked_in"; touch(b); act(OWNER, b.id, `Khách ${b.customer_name} nhận phòng (${b.id})`);
    } else if (m[2] === "checkout") {
      need("checked_in"); b.status = "checked_out"; touch(b);
      const due = b.total - (b.paid_amount || 0);
      act(OWNER, b.id, `Khách ${b.customer_name} trả phòng (${b.id})${due > 0 ? `, còn ${due.toLocaleString("vi-VN")}đ chưa thu` : ""}`);
    } else if (m[2] === "noshow") {
      need("pending", "confirmed"); b.status = "no_show"; touch(b); act(OWNER, b.id, `Đơn ${b.id}: khách không đến`);
    } else {
      need("pending", "confirmed"); Object.assign(b, { status: "cancelled", cancel_reason: text(body.reason) || "Chủ nhà hủy" }); touch(b); act(OWNER, b.id, `Chủ nhà hủy đơn ${b.id}`);
    }
    save(); return viewBooking(b);
  }
  if (req.method === "POST" && (m = p.match(/^\/api\/admin\/bookings\/([^/]+)$/))) {
    const b = db.bookings.find((x) => x.id === decodeURIComponent(m[1]));
    if (!b) throw new ApiError(404, "not_found", "Không có đơn này.");
    const { changes } = ["pending", "confirmed", "checked_in"].includes(b.status) ? changeBooking(b, body, true) : { changes: [] };
    if (body.note !== undefined && text(body.note) !== b.note) { b.note = text(body.note); changes.push("ghi chú"); }
    if (body.total !== undefined && body.total !== "") { const t = Math.round(Number(body.total)); if (!(t >= 0)) throw new ApiError(400, "invalid_amount", "Tổng tiền không hợp lệ."); if (t !== b.total) { b.total = t; changes.push(`tổng tiền ${t.toLocaleString("vi-VN")}đ`); } }
    touch(b); act(OWNER, b.id, `Sửa đơn ${b.id}${changes.length ? `: ${changes.join("; ")}` : ""}`); save(); return viewBooking(b);
  }
  if (req.method === "POST" && (m = p.match(/^\/api\/admin\/requests\/([^/]+)$/))) {
    const q = db.requests.find((x) => x.id === decodeURIComponent(m[1]));
    if (!q) throw new ApiError(404, "not_found", "Không có yêu cầu này.");
    if (body.status !== undefined && !REQ_STATUS[body.status]) throw new ApiError(400, "invalid_status", "Trạng thái không hợp lệ.");
    if (body.status) q.status = body.status;
    if (body.answer !== undefined) q.answer = text(body.answer, 1000);
    touch(q); act(OWNER, q.id, `Yêu cầu ${q.id}: ${REQ_STATUS[q.status]}`); save(); return viewRequest(q);
  }
  if (req.method === "POST" && p === "/api/admin/blocks") {
    const r = roomOf(body.room), from = dateOf(body.from, "from"), to = dateOf(body.to, "to");
    if (to <= from) throw new ApiError(400, "invalid_range", "Ngày mở lại phải sau ngày bắt đầu khoá.");
    const clash = db.bookings.find((b) => holds(b) && b.room === r.id && b.check_in < to && from < b.check_out);
    if (clash) throw new ApiError(409, "has_booking", `Phòng ${r.name} có đơn ${clash.id} (${clash.check_in} → ${clash.check_out}) trong khoảng này.`);
    const k = { id: nextId(db.blocks, "K", 0), room: r.id, from, to, reason: text(body.reason, 80) || "Chủ nhà khoá lịch" };
    db.blocks.push(k); act(OWNER, k.id, `Khoá phòng ${r.name} ${from} → ${to}: ${k.reason}`); save(); return k;
  }
  if (req.method === "DELETE" && (m = p.match(/^\/api\/admin\/blocks\/([^/]+)$/))) {
    const i = db.blocks.findIndex((x) => x.id === decodeURIComponent(m[1]));
    if (i < 0) throw new ApiError(404, "not_found", "Không có khoá lịch này.");
    const [k] = db.blocks.splice(i, 1); act(OWNER, k.id, `Mở lại lịch phòng ${rooms().find((r) => r.id === k.room)?.name} ${k.from} → ${k.to}`); save(); return { ok: true };
  }
  if (req.method === "POST" && (m = p.match(/^\/api\/admin\/rooms\/([^/]+)$/))) {
    const r = rooms().find((x) => x.id === decodeURIComponent(m[1]));
    if (!r) throw new ApiError(404, "not_found", "Không có phòng này.");
    for (const k of ["price_weekday", "price_weekend", "price_holiday", "max_guests"]) if (body[k] !== undefined) {
      const n = Math.round(Number(body[k])); if (!(n > 0)) throw new ApiError(400, "invalid_number", `${k} phải lớn hơn 0.`); r[k] = n;
    }
    for (const k of ["bathroom", "view", "bed", "summary", "agent_note"]) if (body[k] !== undefined) r[k] = text(body[k], 400);
    if (body.max_guests_confirmed !== undefined) r.max_guests_confirmed = !!body.max_guests_confirmed;
    if (Array.isArray(body.features)) r.features = body.features.map((f) => text(f, 80)).filter(Boolean);
    if (Array.isArray(body.unconfirmed)) r.unconfirmed = body.unconfirmed.map((f) => text(f, 80)).filter(Boolean);
    act(OWNER, r.id, `Cập nhật phòng ${r.name}`); save(); return viewRoom(r);
  }
  if (req.method === "POST" && p === "/api/admin/settings") {
    if (body.prices_confirmed !== undefined) S().prices_confirmed = !!body.prices_confirmed;
    if (body.policies && typeof body.policies === "object") for (const k of Object.keys(S().policy_labels)) if (body.policies[k] !== undefined) S().policies[k] = text(body.policies[k], 600);
    if (Array.isArray(body.holidays)) S().holidays = body.holidays.map((d) => dateOf(d, "holiday")).sort();
    act(OWNER, "", "Cập nhật cài đặt và chính sách"); save(); return S();
  }
  if (req.method === "POST" && p === "/api/admin/reset") { seed(); log("reset"); return { ok: true, bookings: db.bookings.length }; }
  return undefined;
}

// ---------- HTTP ----------
const hash = (s) => crypto.createHash("sha256").update(String(s)).digest();
const authed = (req) => {
  const k = req.headers["x-api-key"] || String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  return crypto.timingSafeEqual(hash(k), hash(API_KEY));
};
function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(body === undefined ? "" : JSON.stringify(body));
}
const errBody = (e) => ({ error: { code: e.code, message: e.message }, ...e.extra });
async function readJson(req) {
  let raw = "";
  for await (const c of req) { raw += c; if (raw.length > 100_000) throw new ApiError(413, "too_large", "Body quá lớn."); }
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { throw new ApiError(400, "invalid_json", "Body không phải JSON hợp lệ."); }
}
const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const log = (s) => console.log(new Date().toISOString(), s);
// Ghi tham số agent gửi để dò lỗi; che số điện thoại, cắt bớt chữ dài
const argsOf = (a) => JSON.stringify(a, (k, v) => k === "customer_phone" ? String(v).replace(/\d(?=\d{3})/g, "*") : typeof v === "string" && v.length > 80 ? v.slice(0, 80) + "…" : v);

function mcp(msg, ok) {
  const { id, method, params = {} } = obj(msg);
  if (id === undefined || id === null) return null;
  const result = (r) => ({ jsonrpc: "2.0", id, result: r });
  const fail = (code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
  if (method === "initialize") return result({ protocolVersion: ["2025-06-18", "2025-03-26"].includes(params.protocolVersion) ? params.protocolVersion : "2025-06-18",
    capabilities: { tools: {} }, serverInfo: { name: "here-vt-crm", version: "1.0.0" } });
  if (method === "ping") return result({});
  // Orchexa dò danh sách công cụ mà không gửi key, nên tools/list để mở; tools/call vẫn cần key.
  if (method === "tools/list") { log("MCP tools/list"); return result({ tools: tools.map((t) => ({ name: t.name, description: t.description,
    inputSchema: { type: "object", properties: t.props, required: t.required }, annotations: { readOnlyHint: t.method === "GET" } })) }); }
  if (method !== "tools/call") return fail(-32601, "Method not found");
  if (!ok) return fail(-32001, "Sai hoặc thiếu API key");
  const t = tools.find((x) => x.name === params.name);
  if (!t) return fail(-32602, "Unknown tool");
  try {
    const data = runTool(t, obj(params.arguments), "Trợ lý Here");
    log(`MCP ${t.name} ok ${argsOf(params.arguments)}`);
    return result({ content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data });
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    log(`MCP ${t.name} ${e.code} ${argsOf(params.arguments)}`);
    return result({ isError: true, content: [{ type: "text", text: JSON.stringify(errBody(e)) }] });
  }
}

const TYPES = { svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg" };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  try {
    if (p === "/health") return send(res, 200, { ok: true, service: "here-vt-crm", home: HOME });
    // "/" là website homestay (gắn khung chat Orchexa ở widget.html nếu có), "/crm" là màn hình chủ nhà
    if (req.method === "GET" && (p === "/" || p === "/crm")) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "X-Robots-Tag": "noindex", "Cache-Control": "no-cache" });
      let html = fs.readFileSync(path.join(__dirname, p === "/" ? "site.html" : "crm.html"), "utf8");
      const widget = path.join(__dirname, "widget.html");
      if (p === "/" && fs.existsSync(widget)) {
        let w = fs.readFileSync(widget, "utf8");
        // WIDGET_ORIGIN: địa chỉ công khai của homestay agent khi deploy (mặc định giữ localhost cho demo local)
        if (process.env.WIDGET_ORIGIN) w = w.replace("http://localhost:3200", process.env.WIDGET_ORIGIN.replace(/\/$/, ""));
        html = html.replace("<!-- ORCHEXA_WIDGET -->", w);
      }
      return res.end(html);
    }
    // /crm/<API key>: mở thẳng CRM, key đúng thì ghi vào trình duyệt rồi đổi địa chỉ về /crm
    if (req.method === "GET" && p.startsWith("/crm/")) {
      const k = decodeURIComponent(p.slice(5));
      if (!crypto.timingSafeEqual(hash(k), hash(API_KEY))) throw new ApiError(404, "not_found", "Không có đường dẫn này.");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "X-Robots-Tag": "noindex", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
      const html = fs.readFileSync(path.join(__dirname, "crm.html"), "utf8");
      return res.end(html.replace("<script>", `<script>localStorage.herek=${JSON.stringify(k)};history.replaceState(null,"","/crm"+location.hash);</script><script>`));
    }
    if (req.method === "GET" && /^\/img\/[a-z0-9_-]+\.(svg|png|jpg)$/.test(p) && fs.existsSync(path.join(__dirname, p))) {
      res.writeHead(200, { "Content-Type": TYPES[p.split(".").pop()], "Cache-Control": "public, max-age=3600" });
      return fs.createReadStream(path.join(__dirname, p)).pipe(res);
    }
    if (p === "/mcp" || p.startsWith("/mcp/")) {
      const viaUrl = p !== "/mcp";
      if (viaUrl && !(MCP_TOKEN && crypto.timingSafeEqual(hash(p.slice(5)), hash(MCP_TOKEN)))) throw new ApiError(404, "not_found", "Không có đường dẫn này.");
      if (req.method === "DELETE") return send(res, 200, {});
      if (req.method !== "POST") return send(res, 405, { error: { code: "method_not_allowed", message: "Dùng POST" } });
      const out = mcp(await readJson(req), viaUrl || authed(req));
      return out ? send(res, 200, out) : send(res, 202);
    }
    // Website: xem phòng và lịch trống, không cần key, không lộ thông tin khách
    if (req.method === "GET" && p === "/public/rooms") return send(res, 200, { rooms: rooms().map(viewRoom), price_confirmed: !!S().prices_confirmed, policies: policiesView(), info: S().info });
    if (req.method === "GET" && p === "/public/availability") {
      const d = tools.find((t) => t.name === "check_room_availability").run(Object.fromEntries(url.searchParams));
      return send(res, 200, { check_in: d.check_in, check_out: d.check_out, nights: d.nights,
        results: d.results.map((r) => ({ room_id: r.room_id, room_name: r.room_name, available: r.available, total: r.total, max_guests: r.max_guests, fits_guests: r.fits_guests })) });
    }
    if (!p.startsWith("/api/")) throw new ApiError(404, "not_found", "Không có đường dẫn này.");
    if (!authed(req)) throw new ApiError(401, "unauthorized", "Sai hoặc thiếu X-API-Key.");
    const body = ["POST", "DELETE"].includes(req.method) ? obj(await readJson(req)) : {};
    const s = staff(req, p, url, body);
    if (s !== undefined) return send(res, 200, s);
    for (const t of tools) {
      const key = (t.path.match(/\{(\w+)\}/) || [])[1];
      const m = req.method === t.method && p.match(new RegExp(`^${t.path.replace(/\{\w+\}/, "([^/]+)")}$`));
      if (!m) continue;
      const args = t.method === "GET" ? Object.fromEntries(url.searchParams) : { ...body };
      if (key) args[key] = decodeURIComponent(m[1]);
      const data = runTool(t, args, "Trợ lý Here (API)");
      log(`REST ${t.name} ok`);
      return send(res, 200, data);
    }
    throw new ApiError(404, "not_found", "Không có đường dẫn này.");
  } catch (e) {
    if (!(e instanceof ApiError)) { console.error(e); return send(res, 500, { error: { code: "internal", message: "Lỗi máy chủ." } }); }
    log(`${req.method} ${p.replace(/(HR|YC)\d+/i, "{id}").replace(/^\/mcp\/.*/, "/mcp/***").replace(/^\/crm\/.*/, "/crm/***")} ${e.status} ${e.code}`);
    send(res, e.status, errBody(e));
  }
});

module.exports = { tools, server, runTool, load: () => { if (fs.existsSync(DB_FILE)) db = JSON.parse(fs.readFileSync(DB_FILE, "utf8")); else seed(); } };
if (require.main === module) {
  module.exports.load();
  server.listen(PORT, "127.0.0.1", () => log(`CRM Here Vũng Tàu chạy ở http://127.0.0.1:${PORT}${DEMO_NOW ? ` (giờ demo ${DEMO_NOW})` : ""}`));
}
