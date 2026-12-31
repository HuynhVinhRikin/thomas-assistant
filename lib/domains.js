// Model theo domain: tên khách gọi qua API (body.model), mỗi tên gói sẵn bộ ý định, câu đệm và cách tiền xử lý cho một ngành.
// Model nền (LLM local hay Claude) vẫn chọn ở /platform; khách không cần biết, chỉ gọi đúng tên domain.
// Thêm ngành mới: thêm một mục ở đây + một bộ mẫu trong intent-presets.js.
import { PRESETS } from './intent-presets.js';

export const DOMAINS = {
  'thomas-homestay': {
    label: 'Thomas Homestay',
    description: 'Tư vấn và đặt phòng homestay, khách sạn nhỏ: giá, phòng trống, tra/hủy/đổi đơn, câu đệm khi trả lời lâu.',
    preset: 'homestay',
  },
};

for (const [id, d] of Object.entries(DOMAINS)) if (!PRESETS[d.preset]) throw new Error(`domain ${id}: thiếu bộ mẫu ${d.preset}`);

export class DomainError extends Error {
  constructor(name) { super(`Không có model "${name}". Xem danh sách ở GET /v1/models.`); this.status = 404; this.code = 'model_not_found'; }
}

/** body.model → domain. Không gửi hoặc tên model thường (không bắt đầu bằng thomas-) thì null, chạy như cũ; thomas-xxx không có thì lỗi 404. */
export function resolveDomain(name) {
  if (typeof name !== 'string' || !name.trim()) return null;
  const n = name.trim().toLowerCase();
  if (DOMAINS[n]) return { id: n, ...DOMAINS[n] };
  if (n.startsWith('thomas-')) throw new DomainError(name);
  return null;
}

export const domainList = () => Object.entries(DOMAINS).map(([id, d]) => ({ id, label: d.label, description: d.description, preset: d.preset }));
