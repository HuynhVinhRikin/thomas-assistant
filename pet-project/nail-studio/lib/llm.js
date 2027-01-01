import { money } from './text.js';

export function systemPrompt(shop) {
  return [
    `Bạn là trợ lý chat của ${shop.name}, một tiệm nail. Xưng "em", gọi khách "chị/anh", trả lời tiếng Việt, tối đa 2 câu ngắn.`,
    'Chỉ dùng DỮ LIỆU bên dưới. Không có thì nói chưa rõ và mời khách gọi tiệm. Không hứa ưu đãi. Không được nói là đã đặt hay đã giữ lịch.',
    `DỮ LIỆU: Địa chỉ ${shop.address}. Hotline ${shop.phone}. Mở ${shop.open}–${shop.close} mỗi ngày.`,
    ...shop.menu.map((s) => `- ${s.name}: ${s.from ? 'từ ' : ''}${money(s.price)}, ${s.minutes} phút. ${s.desc}`),
    `Thợ: ${shop.staff.map((s) => `${s.name} (${s.desc})`).join('; ')}`,
    ...shop.policies.map(([k, v]) => `- ${k}: ${v}`),
  ].join('\n');
}

/** Bỏ câu trả lời của AI nếu có số tiền ngoài menu hoặc tự nhận đã đặt lịch. */
export function safeReply(text, shop) {
  if (!text) return null;
  const allowed = new Set(shop.menu.map((s) => s.price));
  for (const m of text.matchAll(/(\d[\d.,]*)\s*(k\b|nghìn|ngàn|đồng|đ(?![a-zà-ỹ])|vnđ|vnd|triệu|tr\b)/gi)) {
    const unit = m[2].toLowerCase();
    const n = /^(k|nghìn|ngàn)/.test(unit) ? Number(m[1].replace(/\D/g, '')) * 1000 : /^tr/.test(unit) ? Number(m[1].replace(',', '.')) * 1e6 : Number(m[1].replace(/\D/g, ''));
    if (!allowed.has(n)) return null;
  }
  if (/(đã|vừa) (đặt|giữ|ghi|lưu|xác nhận|hủy|huỷ)/i.test(text)) return null;
  return text;
}

/** Gọi Thomas Platform (API tương thích OpenAI). Không cấu hình thì trả null. */
export function createLlm({ baseUrl, apiKey, model, fetchImpl = fetch, timeoutMs = 20000 }) {
  if (!baseUrl || !apiKey) return null;
  return async (shop, history, conversationId, turnId) => {
    try {
      const res = await fetchImpl(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST', signal: AbortSignal.timeout(timeoutMs),
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}`, 'x-thomas-purpose': 'reply', 'x-thomas-conversation': conversationId, ...(turnId ? { 'x-thomas-turn': turnId } : {}) },
        body: JSON.stringify({ model, max_tokens: 200, temperature: 0.2, think: false, messages: [{ role: 'system', content: systemPrompt(shop) }, ...history.slice(-6)] }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = await res.json();
      return safeReply(String(j.choices?.[0]?.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim(), shop);
    } catch (e) { console.warn('[llm]', e.message); return null; }
  };
}
