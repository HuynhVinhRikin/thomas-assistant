import os from 'node:os';
import { config } from './config.js';
import * as llm from './llm.js';
import { activeModel } from './model.js';

// Đo tốc độ model trên máy này. Chạy thẳng vào backend được chọn, BỎ QUA cache/faq/rules của pipeline để ra số thật.
// Mỗi ca đo 2 lần: "lạnh" (prompt mới hoàn toàn) và "ấm" (lặp lại đúng prompt đó, Ollama có thể dùng lại phần đã đọc).
const QUESTION = 'Phòng gia đình cho 4 người giá bao nhiêu và có bếp không? Trả lời ngắn gọn.';
const PARA = 'Homestay có bốn phòng ngủ, phòng khách và bếp chung, khách tự nấu nướng được. Giờ nhận phòng từ 14:00, trả phòng trước 12:00. Có chỗ đậu ô tô và xe máy, đường vào có đoạn dốc. Hủy trước ba ngày được hoàn cọc, phụ thu mỗi khách vượt sức chứa một trăm nghìn đồng. ';
const CASES = [
  { id: 'short', label: 'Ngắn (câu hỏi đơn, không dữ liệu)', chars: 0 },
  { id: 'medium', label: 'Vừa (khoảng 1.000 token dữ liệu)', chars: 1400 },
  { id: 'long', label: 'Dài (kiểu Here Stay, vài nghìn token)', chars: 4200 },
];
const system = (chars, nonce) => `[${nonce}] Bạn là trợ lý tư vấn của homestay. Trả lời ngắn gọn bằng tiếng Việt.\n` + (chars ? 'Dữ liệu homestay:\n' + PARA.repeat(Math.ceil(chars / PARA.length)).slice(0, chars) : '');

export const job = { status: 'idle', backend: null, startedAt: null, finishedAt: null, rows: [], env: null, error: null, total: 0 };

async function once(backend, sys) {
  const t0 = Date.now(); let ttfb = null;
  const r = await llm.chatWith(backend, [{ role: 'system', content: sys }, { role: 'user', content: QUESTION }], { maxTokens: 100, think: false, onDelta: () => { if (ttfb == null) ttfb = Date.now() - t0; } });
  const total = Date.now() - t0;
  ttfb ??= total;
  const pt = r.usage?.prompt_tokens || 0, ct = r.usage?.completion_tokens || 0;
  // Ollama báo thời gian đọc prompt / sinh chữ chính xác; Anthropic thì tự suy ra từ chữ đầu tiên
  const prefillMs = r.timing?.prefillMs || ttfb, decodeMs = r.timing?.decodeMs || Math.max(1, total - ttfb);
  return { totalMs: total, ttfbMs: ttfb, promptTokens: pt, completionTokens: ct, prefillTps: pt && prefillMs ? Math.round(pt / (prefillMs / 1000)) : null, decodeTps: ct ? +(ct / (decodeMs / 1000)).toFixed(1) : null, loadMs: Math.round(r.timing?.loadMs || 0) };
}

export function start(backend) {
  if (job.status === 'running') throw Object.assign(new Error('Đang có một lượt đo chạy, chờ nó xong'), { status: 409, code: 'busy' });
  if (!llm.BACKENDS.includes(backend)) throw Object.assign(new Error('backend phải là ollama hoặc anthropic'), { status: 400, code: 'invalid_backend' });
  if (backend === 'anthropic' && !config.anthropicApiKey) throw Object.assign(new Error('Chưa cài ANTHROPIC_API_KEY trong file .env'), { status: 400, code: 'anthropic_no_key' });
  Object.assign(job, { status: 'running', backend, startedAt: Date.now(), finishedAt: null, rows: [], error: null, total: CASES.length * 2 + 1, env: null });
  (async () => {
    try {
      const cpus = os.cpus();
      job.env = { cpu: cpus[0]?.model?.trim(), cores: cpus.length, ramGb: +(os.totalmem() / 1073741824).toFixed(1), model: backend === 'anthropic' ? config.anthropicModel : activeModel() };
      // làm nóng: nạp model vào bộ nhớ, ghi lại thời gian nạp lần đầu
      const warm = await once(backend, system(0, 'warmup'));
      job.warmupMs = warm.totalMs; job.loadMs = warm.loadMs;
      if (backend === 'ollama') job.env.processor = await llm.localPs();
      for (const c of CASES) {
        const sys = system(c.chars, Math.random().toString(36).slice(2));
        for (const kind of ['lạnh', 'ấm']) {
          try { job.rows.push({ case: c.id, label: c.label, kind, ...(await once(backend, sys)) }); }
          catch (e) { job.rows.push({ case: c.id, label: c.label, kind, error: String(e.message || e) }); }
        }
      }
      job.status = 'done';
    } catch (e) { job.status = 'error'; job.error = String(e.message || e); }
    job.finishedAt = Date.now();
  })();
}
