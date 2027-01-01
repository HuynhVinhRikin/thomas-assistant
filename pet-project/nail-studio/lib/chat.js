// Lõi hội thoại, không phụ thuộc kênh: widget web gọi qua /api/chat, sau này Zalo gọi cùng hàm reply().
import { addDays, fold, money, nowVN, parseDate, parsePhone, parseTime, toHHMM, toMin, viDate } from './text.js';
import { randomUUID } from 'node:crypto';
import { redact } from './turns.js';
import { checkSlot, freeSlots, freeStaff, isGift, servicesOf, staffById, total } from './booking.js';

const YES = /^(ok|oke|okay|okie|dung|dung roi|dong y|xac nhan|chot|duoc|u|uh|um|yes|co|vang|da)\b/;
const NO = /^(khong|ko|k|huy|thoi|chua|doi|sai)\b/;
const REFUSE = /(khong|ko) (muon |thich |tien )?(cho|dua|de lai|cung cap|luu)|xoa (so|sdt|thong tin|ten)|dung luu/;

export function matchServices(shop, text) {
  let t = ` ${fold(text)} `;
  const found = [];
  // từ khóa dài xét trước để "tháo gel" không bị tính thêm "sơn gel"
  const keys = shop.menu.flatMap((s) => s.keywords.map((k) => [k, s.id])).sort((a, b) => b[0].length - a[0].length);
  for (const [k, id] of keys) {
    const re = new RegExp(`(?<![a-z0-9])${k}(?![a-z0-9])`);
    if (re.test(t)) { t = t.replace(new RegExp(re, 'g'), ' · '); if (!found.includes(id)) found.push(id); }
  }
  return found;
}

const line = (s) => `• ${s.name}: ${s.from ? 'từ ' : ''}${money(s.price)} (${s.minutes} phút)`;
const menuText = (shop) => [...new Set(shop.menu.map((s) => s.group))].map((g) => `${g}\n${shop.menu.filter((s) => s.group === g).map(line).join('\n')}`).join('\n\n');

const ANY_STAFF = /\b(ai|tho nao) (cung|lam cung) (duoc|dc|ok)\b|\b(bat ky|tuy tiem|tuy shop|khong chon tho)\b/;

/**
 * Khách muốn thợ nào. Tên thợ dễ trùng tên khách và chữ thường ("thảo mộc", "ngân hàng"),
 * nên chỉ nhận khi có từ gọi đi trước, hoặc đứng một mình lúc đang hỏi chọn thợ.
 */
export function matchStaff(shop, text, { asked = false, naming = false } = {}) {
  const t = fold(text);
  if (ANY_STAFF.test(t) || (asked && /^(ai|sao|gi|the nao) cung (duoc|dc)|^(khong can|ko can)\b/.test(t))) return 'any';
  const lead = naming ? 'tho|gap|chon|voi|doi sang' : 'tho|gap|chon|voi|doi sang|chi|ban|co|em|cho';
  for (const s of shop.staff) {
    const n = fold(s.name);
    if (new RegExp(`\\b(${lead})( (chi|ban|co|em|tho))? ${n}\\b(?! (moc|hang))`).test(t)) return s.id;
    if (asked && new RegExp(`^(da )?${n}( (nha|nhe|a|di))?$`).test(t.replace(/[.!,]/g, ''))) return s.id;
  }
  return null;
}

const staffText = (shop) => `Dạ tiệm có ${shop.staff.length} thợ:\n${shop.staff.map((s) => `• ${s.name}: ${s.desc}`).join('\n')}`;

function extractName(text, expecting) {
  const clean = text.replace(/\([^)]*\)/g, ' '); // bỏ ghi chú trong ngoặc
  const m = /(?:tên(?: mình| em| chị| anh)?(?: là)?(?=[\s:])|(?:mình|em|chị|anh) là(?=\s))[\s:]*([\p{L} ]{2,30})/iu.exec(clean);
  let raw = m?.[1];
  if (!raw && expecting) raw = clean.replace(/\+?\d[\d .-]*/g, ' ').replace(/(?<!\p{L})(số điện thoại|điện thoại|sđt|sdt|số|tên|phone)(?!\p{L})/giu, ' ').replace(/[,.;:-]/g, ' ');
  if (!raw) return null;
  raw = raw.replace(/\s+(nha|nhé|nhe|ạ|á|đó|nè)(?=\s|$)/giu, ' ').replace(/\s+/g, ' ').trim();
  if (!/^[\p{L} ]{2,30}$/u.test(raw) || raw.split(' ').length > 5) return null;
  if (/^(ok|oke|da|vang|khong|ko|co|duoc|dat lich|bang gia|huy|thoi)\b/.test(fold(raw)) || /^((cua|la|chi|anh|em|minh) ?)+$/.test(fold(raw))) return null;
  return raw.replace(/(^| )\p{L}/gu, (c) => c.toUpperCase());
}

export function createChat({ shop, store, llm, report, clock = () => new Date() }) {
  const sessions = new Map();
  const TTL = 2 * 3600_000;

  function session(id) {
    const now = clock().getTime();
    for (const [k, v] of sessions) if (now - v.seen > TTL) sessions.delete(k);
    let s = sessions.get(id);
    if (!s) sessions.set(id, (s = { draft: { services: [] }, booking: false, confirm: false, cancel: null, history: [], seen: now }));
    s.seen = now;
    return s;
  }

  const out = (text, quick = []) => ({ reply: text, quick });
  const reset = (s) => { s.draft = { services: [] }; s.booking = false; s.confirm = false; s.cancel = null; };

  function nextStep(s, now) {
    const d = s.draft;
    if (!d.services.length) return out('Dạ chị/anh muốn làm dịch vụ nào ạ? (chọn được nhiều món)', ['Sơn gel', 'Combo Mây', 'Chăm sóc chân', 'Bảng giá']);
    const list = servicesOf(shop, d.services);
    const { price, minutes } = total(list);
    const names = list.map((x) => x.name).join(' + ');
    if (!d.date) return out(`Dạ ${names}. Chị/anh muốn làm ngày nào ạ?`, ['Hôm nay', 'Ngày mai', 'Thứ 7']);
    // giờ đã không đặt được (ngoài giờ, kín hết) thì báo trước, khỏi hỏi thợ
    if (!d.staff && !(d.time !== undefined && checkSlot(shop, store.list(), d.date, d.time, minutes, now))) {
      // đã có giờ thì chỉ mời những thợ còn rảnh giờ đó; không còn ai thì để bước dưới báo kín
      const free = d.time === undefined ? shop.staff : freeStaff(shop, store.list(), d.date, d.time, d.time + minutes);
      if (free.length) {
        const who = free.map((x) => x.name);
        return out(`Dạ ${names}, ${viDate(d.date)}. Chị/anh muốn thợ nào ạ: ${who.join(', ')}${d.time === undefined ? '' : ` (đang rảnh lúc ${toHHMM(d.time)})`}, hay ai cũng được?`, [...who, 'Ai cũng được']);
      }
    }
    if (d.time === undefined) {
      const slots = freeSlots(shop, store.list(), d.date, minutes, now, d.staff);
      if (!slots.length && d.staff !== 'any') { const who = staffById(shop, d.staff).name; delete d.staff; return out(`Dạ ${viDate(d.date)} thợ ${who} không còn giờ trống đủ ${minutes} phút. Chị/anh chọn thợ khác hoặc ngày khác nha.`, ['Ai cũng được', 'Ngày mai', 'Thứ 7']); }
      if (!slots.length) { const day = viDate(d.date); delete d.date; return out(`Dạ ${day} không còn giờ trống đủ ${minutes} phút. Chị/anh chọn ngày khác giúp em nha.`, ['Ngày mai', 'Thứ 7']); }
      const pick = slots.filter((_, i) => i % Math.max(1, Math.floor(slots.length / 5)) === 0).slice(0, 5).map(toHHMM);
      return out(`Dạ ${viDate(d.date)}${d.staff === 'any' ? '' : ` với thợ ${staffById(shop, d.staff).name}`} mấy giờ ạ? Còn trống ví dụ: ${pick.join(', ')}.`, pick);
    }
    const problem = checkSlot(shop, store.list(), d.date, d.time, minutes, now, d.staff);
    if (problem) {
      if (problem.code === 'past' || problem.code === 'too_far') delete d.date; else delete d.time;
      return out(`${problem.message}${problem.alternatives?.length ? ` Còn: ${problem.alternatives.join(', ')}. Chị/anh chọn giờ nào ạ?` : ' Chị/anh chọn ngày khác nha.'}`, [...(problem.others || []), ...(problem.alternatives || [])]);
    }
    if (!d.name && !d.phone) return out(`Dạ ${toHHMM(d.time)} ${viDate(d.date)} còn chỗ. Chị/anh cho em xin tên và số điện thoại để tiệm giữ lịch nha (chỉ dùng cho lịch hẹn này).`);
    if (!d.name) return out('Dạ chị/anh cho em xin tên để ghi lịch ạ.');
    if (!d.phone) return out('Dạ chị/anh cho em xin số điện thoại (10 số) để tiệm giữ lịch ạ.');
    s.confirm = true;
    return out(`Em chốt lại nha:\n• ${names}\n• ${toHHMM(d.time)}–${toHHMM(d.time + minutes)}, ${viDate(d.date)}\n• Thợ: ${d.staff === 'any' ? 'tiệm sắp xếp' : d.staff ? staffById(shop, d.staff).name : ''}\n• ${d.name}, ${d.phone}\n• Tạm tính ${money(price)}\nChị/anh đồng ý để tiệm lưu thông tin và giữ lịch này không ạ?`, ['Đồng ý', 'Đổi giờ', 'Đổi thợ', 'Thôi']);
  }

  const PRICE_Q = /(gia(?! han)|bao nhieu|nhiu|may tien|bn tien|bao lau|mat may tieng)/;
  const TOPICS = [
    [/bao hanh|bong|troc/, 'Bảo hành'], [/di tre|den tre|tre gio|tre lich|(tre|muon) \d+ ?(p\b|phut)|den muon/, 'Đi trễ'], [/khu khuan|dung cu|ve sinh|sach khong/, 'Dụng cụ'],
    [/thanh toan|chuyen khoan|quet the|tien mat/, 'Thanh toán'], [/\b(gui|dau|do|de) (xe|oto|o to)\b|\bbai (do |dau |gui )?xe\b/, 'Gửi xe'],
  ];

  function priceText(ids) {
    const list = servicesOf(shop, ids);
    const rows = list.map((x) => `${line(x)}. ${x.desc}`);
    if (list.length > 1) {
      const { price, minutes } = total(list);
      const gift = list.filter((x) => isGift(x, list)).map((x) => x.name.toLowerCase());
      rows.push(`Tổng: ${money(price)}, khoảng ${minutes} phút${gift.length ? ` (${gift.join(', ')} được miễn phí)` : ''}.`);
    }
    return rows.join('\n');
  }

  /** Một tin có thể hỏi nhiều ý (giá và bảo hành, bảo hành và đi trễ): gom đủ, không dừng ở ý đầu. */
  function info(t, s) {
    const picked = matchServices(shop, t);
    const out = [];
    if (/(bang gia|menu|dich vu gi|co nhung dich vu|gia ca)/.test(t)) out.push(menuText(shop));
    else if (PRICE_Q.test(t) && picked.length) out.push(priceText(picked));
    else if (/(gia|bao nhieu tien)\b/.test(t)) out.push(menuText(shop));
    if (/\b(dia chi|o dau|duong nao|cho nao)\b/.test(t) && !TOPICS[4][0].test(t)) out.push(`Dạ tiệm ở ${shop.address} ạ.`);
    if (/(may gio (mo|dong)|gio mo cua|mo cua|dong cua|lam den may gio)/.test(t)) out.push(`Dạ tiệm mở ${shop.open}–${shop.close} tất cả các ngày ạ.`);
    if (/(hotline|so dien thoai (cua )?(tiem|shop)|lien he|gap nhan vien|gap nguoi|noi chuyen voi)/.test(t)) out.push(`Dạ chị/anh gọi tiệm theo số ${shop.phone} nha.`);
    if (/\btho\b|nhan vien nao/.test(t) && !ANY_STAFF.test(t) && !matchStaff(shop, t)) out.push(staffText(shop));
    for (const [re, key] of TOPICS) if (re.test(t)) out.push(shop.policies.find(([k]) => k === key)?.[1]);
    return out.filter(Boolean).join('\n') || null;
  }

  async function handle(s, id, text) {
    const now = nowVN(clock());
    const t = fold(text);
    const d = s.draft;

    // Khách không muốn đưa / bảo xóa thông tin: quên ngay
    if (REFUSE.test(t)) { delete d.name; delete d.phone; s.confirm = false; s.booking = false; s.history = []; return out(`Dạ em không lưu tên và số của chị/anh. Khi cần giữ lịch, chị/anh gọi tiệm ${shop.phone} nha.`, ['Bảng giá']); }

    // Hủy lịch đã đặt: cần mã lịch + số điện thoại
    const code = /\bm[0-9a-f]{6}\b/i.exec(text)?.[0];
    if (s.cancel || /\b(huy|bo) (lich|hen)\b/.test(t)) {
      if (!s.cancel && s.booking) { reset(s); return out('Dạ em bỏ lịch đang đặt dở rồi ạ.', ['Đặt lịch', 'Bảng giá']); }
      s.cancel ||= {};
      if (code) s.cancel.code = code;
      s.cancel.phone = parsePhone(text) || s.cancel.phone;
      if (/^(thoi|khong|ko)\b/.test(t)) { s.cancel = null; return out('Dạ em giữ nguyên lịch ạ.'); }
      if (!s.cancel.code || !s.cancel.phone) return out('Dạ chị/anh gửi em mã lịch (dạng M1A2B3) và số điện thoại đã đặt nha.', ['Thôi']);
      const b = await store.cancel(s.cancel.code, s.cancel.phone);
      reset(s);
      return b ? out(`Dạ em đã hủy lịch ${b.id} lúc ${b.time} ${viDate(b.date)} rồi ạ.`, ['Đặt lịch']) : out(`Em không thấy lịch khớp mã và số này. Chị/anh gọi tiệm ${shop.phone} giúp em nha.`);
    }

    if (s.confirm) {
      if (YES.test(t) && !/\b(doi|nhung|ma)\b/.test(t)) {
        const r = await store.create(shop, { services: d.services, date: d.date, time: d.time, name: d.name, phone: d.phone, staff: d.staff, source: id.startsWith('zalo:') ? 'zalo' : 'web' });
        s.confirm = false;
        if (!r.ok) { delete d.time; return out(`${r.message} Còn: ${(r.alternatives || []).join(', ')}. Chị/anh chọn giờ khác nha.`, r.alternatives); }
        const b = r.booking;
        reset(s);
        return out(`Dạ em giữ lịch rồi ạ ✨\nMã lịch: ${b.id}\n${b.time} ${viDate(b.date)}, ${b.services}\nThợ: ${b.staff}\nTạm tính ${money(b.price)}. Hẹn gặp chị/anh tại ${shop.address}!`, ['Bảng giá']);
      }
      if (/^(thoi|huy|khong dat)\b/.test(t)) { reset(s); return out('Dạ em không đặt nữa ạ. Cần gì chị/anh nhắn em nha.', ['Đặt lịch', 'Bảng giá']); }
    }
    if (s.booking && /^(thoi|khong dat nua|huy)\b/.test(t)) { reset(s); return out('Dạ em dừng đặt lịch ạ. Cần gì chị/anh nhắn em nha.', ['Đặt lịch', 'Bảng giá']); }

    // Gom thông tin từ câu này
    const phone = parsePhone(text);
    const noPhone = phone ? text.replace(/(?:\+?84|0)(?:[ .-]?\d){9}/, ' ') : text;
    const asking = /(\?|bao nhieu|nhiu|bao lau|the nao|khong a|ko a)/.test(text + ' ' + t);
    const picked = matchServices(shop, noPhone);
    const date = parseDate(noPhone, now.date) ?? (d.services.length && /^(\d{1,2})$/.test(t) && !d.date ? parseDate('ngày ' + t, now.date) : null);
    const time = parseTime(noPhone, { open: toMin(shop.open), bare: Boolean(d.date) && d.time === undefined });
    const naming = s.booking && d.time !== undefined && Boolean(d.staff) && !d.name;
    const staff = matchStaff(shop, noPhone, { asked: s.booking && Boolean(d.date) && !d.staff, naming });
    const wants = (staff && staff !== 'any') || /\b(dat|hen|giu cho|book)\b|lam (luc|vao)/.test(t) || (picked.length && (date || time !== null) && !/gia|bao nhieu/.test(t)) || /\b(con cho|con trong|con lich)\b|\b(muon|can) lam (mong|nail)\b/.test(t);
    const answer = !wants && (asking || !s.booking) ? info(t, s) : null;

    const inBooking = s.booking || wants;
    if (answer) {
      if (picked.length && !s.booking && PRICE_Q.test(t)) s.draft.services = picked; // nhớ món khách vừa hỏi giá để khỏi hỏi lại
      return s.booking ? out(`${answer}\n\n${nextStep(s, now).reply}`) : out(answer, ['Đặt lịch', 'Bảng giá']);
    }

    const expectingName = naming && !asking && !picked.length && !date && !staff;
    const name = inBooking || phone ? extractName(text, expectingName) : null;
    // đang chờ số điện thoại mà khách gõ số không hợp lệ: nói rõ, giữ lại tên đã đưa
    const digits = noPhone.replace(/\([^)]*\)/g, ' ').match(/\d[\d .-]*\d|\d/)?.[0].replace(/\D/g, '') ?? '';
    if (s.booking && d.time !== undefined && d.staff && !d.phone && !phone && !date && time === null && digits.length >= 3 && (/\b(sdt|so|dien thoai|phone)\b/.test(t) || digits.length >= 7 || /^\D*\d[\d .-]*\D{0,6}$/.test(t))) {
      if (name) d.name = name;
      return out(`Dạ số điện thoại chưa đúng ạ (cần 10 số, ví dụ 09xx xxx xxx). ${d.name ? `Chị/anh ${d.name} gửi lại giúp em số nha.` : 'Chị/anh gửi lại tên và số giúp em nha.'}`);
    }
    const got = picked.length || staff || date || time !== null || phone || name;

    if (inBooking || (picked.length && !asking)) {
      s.booking = true;
      s.confirm = false;
      const adding = !/\bdoi\b/.test(t) && (/\b(them|nua|kem)\b/.test(t) || /^(va|voi) /.test(t));
      if (picked.length) d.services = adding ? [...new Set([...d.services, ...picked])] : picked;
      if (date) d.date = date;
      if (staff) d.staff = staff;
      if (time !== null) d.time = time;
      if (phone) d.phone = phone;
      if (name) d.name = name;
      if (/doi gio/.test(t) && time === null) delete d.time;
      if (/doi ngay/.test(t) && !date) delete d.date;
      if (/doi tho/.test(t) && !staff) delete d.staff;
      if (got || wants || /doi (gio|ngay|tho)/.test(t)) return nextStep(s, now);
    }

    if (/^(hi|hello|alo|chao|xin chao|shop oi|tiem oi)\b/.test(t)) return out(`Dạ em chào chị/anh, em là trợ lý của ${shop.name}. Chị/anh cần xem giá hay đặt lịch ạ?`, ['Bảng giá', 'Đặt lịch', 'Địa chỉ']);
    if (/^(cam on|thanks|tks)\b/.test(t)) return out('Dạ không có chi ạ 🌸');

    const ai = llm ? await llm(shop, s.history.concat({ role: 'user', content: noPhone }), id, s.turn) : null;
    if (ai) s.source = 'ai';
    const fallback = ai || `Dạ câu này em chưa rõ. Chị/anh gọi tiệm ${shop.phone} giúp em nha.`;
    return s.booking ? out(`${fallback}\n\n${nextStep(s, now).reply}`) : out(fallback, ['Bảng giá', 'Đặt lịch']);
  }

  return {
    async reply(conversationId, message) {
      const s = session(conversationId);
      // tin của cùng một khách xử lý lần lượt
      const run = (s.queue || Promise.resolve()).then(async () => {
        await store.refresh();
        const started = Date.now();
        const nameBefore = s.draft.name; // chốt lịch xong thì draft bị xóa, giữ lại để còn che tên
        s.turn = randomUUID();
        s.source = 'luat';
        const r = await handle(s, conversationId, message);
        const name = s.draft.name || nameBefore;
        void report?.({ conversation_id: conversationId, turn_id: s.turn, question: redact(message, name).slice(0, 2000), reply: redact(r.reply, name).slice(0, 2000), source: s.source, ms: Date.now() - started });
        // không đưa tên, SĐT vào lịch sử gửi cho model
        const safe = message.replace(/(?:\+?84|0)(?:[ .-]?\d){9}/g, '[số điện thoại]');
        s.history.push({ role: 'user', content: safe }, { role: 'assistant', content: r.reply.replace(/0\d{9}/g, '[số điện thoại]') });
        s.history = s.history.slice(-8);
        return r;
      });
      s.queue = run.catch(() => {});
      return run;
    },
  };
}
