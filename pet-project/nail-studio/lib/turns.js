// Gửi từng lượt chat sang Thomas Platform (POST /v1/turns), kể cả lượt trả lời bằng luật, để bên đó xem được hội thoại.
const PHONE = /(?:\+?84|0)(?:[ .-]?\d){9}(?!\d)/g;

export function redact(text, name) {
  const t = String(text).replace(PHONE, '[số điện thoại]');
  return name ? t.replace(new RegExp(`(?<!\\p{L})${name.replace(/[^\p{L} ]/gu, '')}(?!\\p{L})`, 'giu'), '[tên]') : t;
}

/** Không chờ kết quả ở phía khách; lỗi chỉ ghi log. */
export function createTurnReporter(conf, fetchImpl = fetch) {
  return async (turn) => {
    const { baseUrl, apiKey } = conf();
    if (!baseUrl || !apiKey) return false;
    try {
      const res = await fetchImpl(`${baseUrl.replace(/\/$/, '')}/turns`, { method: 'POST', signal: AbortSignal.timeout(3000), headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` }, body: JSON.stringify(turn) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return true;
    } catch (e) { console.warn('[turns]', e.message); return false; }
  };
}
