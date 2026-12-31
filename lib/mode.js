// Chế độ trả lời của một request: nhanh (không suy nghĩ) hoặc suy nghĩ (chậm hơn, kỹ hơn).
// Client chọn bằng một trong các cách sau (ưu tiên từ trên xuống; mặc định là nhanh):
//   body  { "think": true } | { "enable_thinking": true } | { "mode": "fast" | "thinking" } | { "reasoning_effort": "none" | "low" | "medium" | "high" }
//   URL   ?think=true | ?mode=thinking
//   chữ " /think" hoặc " /no_think" ở cuối tin cuối của user (kiểu Qwen3; sẽ được cắt khỏi nội dung trước khi gọi model)
const truthy = (v) => (typeof v === 'string' ? ['1', 'true', 'on', 'yes'].includes(v.toLowerCase()) : !!v);
const has = (v) => v !== undefined && v !== null && v !== '';

/** @returns {{ think: boolean, source: string, messages: object[] }} messages đã cắt /think, /no_think */
export function resolveMode(body, searchParams, messages) {
  let think = null, source = 'default';
  const set = (v, s) => { if (think === null) { think = v; source = s; } };
  if (has(body.think)) set(truthy(body.think), 'body.think');
  if (has(body.enable_thinking)) set(truthy(body.enable_thinking), 'body.enable_thinking');
  if (has(body.mode)) set(String(body.mode).toLowerCase() === 'thinking', 'body.mode');
  if (has(body.reasoning_effort)) set(!['none', 'minimal', 'off'].includes(String(body.reasoning_effort).toLowerCase()), 'body.reasoning_effort');
  if (searchParams?.has('think')) set(truthy(searchParams.get('think')), 'query.think');
  if (searchParams?.has('mode')) set(String(searchParams.get('mode')).toLowerCase() === 'thinking', 'query.mode');
  let out = messages;
  const last = Array.isArray(messages) ? messages[messages.length - 1] : null;
  if (last && last.role === 'user' && typeof last.content === 'string') {
    const m = last.content.match(/\s*\/(no_think|think)\s*$/i);
    if (m) {
      out = [...messages.slice(0, -1), { ...last, content: last.content.slice(0, m.index) }];
      set(m[1].toLowerCase() === 'think', 'suffix');
    }
  }
  return { think: think ?? false, source, messages: out };
}
