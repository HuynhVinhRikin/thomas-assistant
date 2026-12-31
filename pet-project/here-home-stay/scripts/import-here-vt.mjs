// Chuyển seed của here-vt-crm sang định dạng homestay của module chat.
// Dùng: node scripts/import-here-vt.mjs [seed.json] [out.json]
import { readFileSync, writeFileSync } from 'node:fs';
const [src = 'here-vt-crm/seed.json', out = 'data/homestay.herevt.json'] = process.argv.slice(2);
const seed = JSON.parse(readFileSync(src, 'utf8'));
const { info, policies: p, policy_labels: labels, prices_confirmed, capacity_confirmed } = seed.settings;
const note = () => ''; // không ghi chú "số mẫu" cho khách thấy; chủ xem trạng thái xác nhận giá trong CRM

const faq = [];
for (const k of ['parking', 'kitchen', 'breakfast', 'whole_house']) {
  if (p[k]) faq.push({ question: labels[k] || k, answer: p[k] });
}
if (info.directions) faq.push({ question: 'Đường đi tới Here như thế nào?', answer: info.directions + (info.map_url ? ` Bản đồ: ${info.map_url}` : '') });
if (info.nearby) faq.push({ question: 'Gần nhà có gì chơi, quán cà phê nào?', answer: info.nearby });
if (info.travel_from_hcm) faq.push({ question: 'Từ TP.HCM đi mất bao lâu?', answer: info.travel_from_hcm });

const home = {
  name: 'Here Vũng Tàu',
  address: info.address || null,
  description: [info.space].filter(Boolean).join(' '),
  greeting: 'Xin chào! Em là trợ lý của Here Vũng Tàu. Anh/chị cần xem phòng, giá hay đặt phòng ạ?',
  brandColor: '#0f766e',
  contact: { phone: '0326 088 399', zaloUrl: null },
  widget: { position: 'right', buttonLabel: 'Chat với Here', agentName: 'Trợ lý Here', agentRole: 'Hỏi phòng, giá, đặt phòng' },
  checkInTime: null,
  checkOutTime: null,
  rooms: seed.rooms.slice(0, 4).map((r) => ({
    id: r.id,
    name: r.name,
    maxGuests: r.max_guests ?? null,
    priceFromVnd: r.price_weekday ?? null,
    amenities: r.features || [],
    priceWeekendVnd: r.price_weekend ?? null,
    priceHolidayVnd: r.price_holiday ?? null,
    // trường thuộc tính: chat trả lời/lọc trên đây, không dò trong mô tả
    bathroom: r.bathroom || '', view: r.view || '', bed: r.bed || '',
    unconfirmed: r.unconfirmed || [], agentNote: r.agent_note || '',
    description: [r.summary, r.bed && `Giường: ${r.bed}.`, r.view && `View: ${r.view}.`, r.bathroom && `WC: ${r.bathroom}.`,
      `Giá cuối tuần ${r.price_weekend?.toLocaleString('vi-VN')}đ, lễ ${r.price_holiday?.toLocaleString('vi-VN')}đ${note(prices_confirmed)}.`,
      ''].filter(Boolean).join(' '),
    photos: [],
  })),
  policies: {
    cancellation: p.cancel || '', extraGuests: p.extra_fee || '', children: p.children || '', pets: p.pets || '', deposit: p.deposit || '',
  },
  faq: faq.slice(0, 30),
};
writeFileSync(out, JSON.stringify(home, null, 2) + '\n');
console.log(`Đã ghi ${out}: ${home.rooms.length} phòng, ${home.faq.length} FAQ`);
