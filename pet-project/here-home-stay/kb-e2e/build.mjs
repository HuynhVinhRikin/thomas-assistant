// Dựng kbase của Here Vũng Tàu (đúng dữ liệu thật trong CRM + kbase chat, không thêm gì bịa) thành body cho
// POST /v1/knowledge/dump: { "documents": [{ id, title, text }] }. Mỗi chủ đề một tài liệu để chấm tìm kiếm theo id.
// Chạy: node kb-e2e/build.mjs  →  kb-e2e/here-vt-kbase.json
import { readFileSync, writeFileSync } from 'node:fs';

const here = (p) => new URL(p, import.meta.url);
const crm = JSON.parse(readFileSync(here('../here-vt-crm/seed.json'), 'utf8'));
const hs = JSON.parse(readFileSync(here('../data/homestay.herevt.json'), 'utf8'));
const S = crm.settings, I = S.info, P = S.policies, L = S.policy_labels;
const vnd = (n) => n.toLocaleString('vi-VN') + 'đ';
const phone = hs.contact.phone;
const ask = `hỏi Here qua hotline ${phone}`;

const docs = [];
const add = (id, title, ...parts) => docs.push({ id, title, text: parts.filter(Boolean).join('\n\n') });

add('tong-quan', hs.name, `${hs.name} là homestay 4 phòng ở Vũng Tàu, địa chỉ ${I.address}`,
  `Bốn phòng mang tên bốn bãi biển: ${crm.rooms.map((r) => r.name).join(', ')}. ${I.naming_note}`,
  `Liên hệ Here: hotline ${phone}, Instagram @here.vt.`);
add('khong-gian', 'Không gian nhà', I.space);
add('duong-di', 'Đường đi và vị trí', `Địa chỉ: ${I.address}`, I.directions, `Bản đồ: ${I.map_url}`, I.travel_from_hcm);
add('xung-quanh', 'Xung quanh và khoảng cách', I.nearby);

const weekend = 'Đêm thứ sáu và thứ bảy tính giá cuối tuần; các đêm khác tính giá ngày thường.';
add('gia-phong', 'Giá phòng', weekend,
  `Ngày lễ tính giá lễ, gồm các đêm: ${S.holidays.join(', ')}.`,
  ...crm.rooms.map((r) => `${r.name}: ngày thường ${vnd(r.price_weekday)}/đêm, cuối tuần ${vnd(r.price_weekend)}/đêm, lễ ${vnd(r.price_holiday)}/đêm.`),
  S.prices_confirmed ? '' : `Đây là giá tham khảo, Here xác nhận lại khi chốt phòng. Giảm giá, ưu đãi ở dài ngày: ${ask}.`);

for (const r of crm.rooms) {
  add('phong-' + r.id.toLowerCase().replace(/_/g, '-'), 'Phòng ' + r.name,
    `Phòng ${r.name}: ${r.summary}`,
    `Sức chứa ghi nhận: tối đa ${r.max_guests} khách${r.max_guests_confirmed ? '' : ' (Here chưa xác nhận)'}.`,
    r.features.length ? `Tiện nghi: ${r.features.join(', ')}.` : '',
    r.bathroom ? `Nhà vệ sinh: ${r.bathroom.toLowerCase()}.` : '', r.view ? `Hướng nhìn: ${r.view.toLowerCase()}.` : '', r.bed ? `Giường: ${r.bed}.` : '',
    r.unconfirmed.length ? `Chưa xác nhận: ${r.unconfirmed.join(', ').toLowerCase()}. Muốn biết thì xem ảnh trên Instagram @here.vt hoặc ${ask}.` : '');
}

// Chính sách đã có → mỗi mục một tài liệu; mục Here chưa công bố gom lại, nói rõ là chưa có để model không đoán
const known = Object.entries(P).filter(([, v]) => v.trim());
const ids = { parking: 'dau-xe', whole_house: 'nguyen-can', kitchen: 'bep' };
for (const [k, v] of known) add(ids[k] ?? 'cs-' + k, L[k], v);
const unknown = Object.entries(P).filter(([, v]) => !v.trim()).map(([k]) => L[k]);
if (unknown.length) add('chua-cong-bo', 'Chính sách Here chưa công bố',
  `Here chưa công bố các mục: ${unknown.join(', ')}.`,
  `Khách hỏi các mục này thì không tự trả lời có hay không, mời khách ${ask}.`);

const out = { documents: docs };
writeFileSync(here('./here-vt-kbase.json'), JSON.stringify(out, null, 1) + '\n');
// Bản .md để nạp tay ở Platform (Khách hàng → Nạp kiến thức): mỗi "## tiêu đề" là một tài liệu, dòng tiêu đề = Tên, phần dưới = Nội dung
writeFileSync(here('./here-vt-kbase.md'), docs.map((d) => `## ${d.title}\n\n${d.text}\n`).join('\n'));
console.log(`${docs.length} tài liệu → kb-e2e/here-vt-kbase.json + .md:`, docs.map((d) => d.id).join(', '));
