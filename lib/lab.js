import os from 'node:os';
import * as llm from './llm.js';

// Phòng lab: chạy cùng một kịch bản chat nhiều lượt trên nhiều model local, lần lượt từng model (không chạy song song
// để CPU không bị chia, số đo mới công bằng), rồi so tốc độ. Bỏ qua rules/faq/cache của pipeline để đo đúng model.
const SYSTEM = `Bạn là trợ lý của Here Vũng Tàu, homestay 4 phòng (Bãi Trước, Bãi Sau, Bãi Dứa, Bãi Dâu), mỗi phòng tối đa 2 khách.
Giá tham khảo: Bãi Trước, Bãi Sau, Bãi Dâu từ 600.000đ/đêm (cuối tuần 800.000đ, lễ 1.000.000đ); Bãi Dứa từ 550.000đ/đêm (cuối tuần 750.000đ, lễ 950.000đ).
Nhà ở 444/67 Trần Phú, Vũng Tàu, lối vào là con dốc trong hẻm 444. Có bếp cho khách tự nấu, máy giặt sấy miễn phí, phòng khách rộng cho nhóm bạn, chỗ đậu ô tô và xe máy (ô tô gọi 0326 088 399 trước để được chỉ lối).
Thuê nguyên căn tối đa 10 người, giá hỏi Here. Gần nhà có Trạm Bình Minh và Bụi Retreat để uống cà phê, ngắm hoàng hôn.
Quy tắc: trả lời ngắn gọn bằng tiếng Việt, chỉ dựa vào dữ liệu trên, không biết thì nói chưa có thông tin và mời liên hệ 0326 088 399. Không bịa giá. Chủ nhà xác nhận mọi yêu cầu đặt phòng.`;

export const SCRIPT = [
  'chào bạn', 'bên mình có những phòng nào vậy', 'giá phòng Bãi Dứa bao nhiêu một đêm', 'giá cuối tuần có khác không',
  'có bếp để tự nấu không', 'có máy giặt không', 'đậu ô tô được không, đường vào có khó không', 'gần đó có quán cà phê nào không',
  'phòng nào nhìn ra biển được', 'nhóm mình 8 người thì ở được không', 'giá thuê nguyên căn bao nhiêu', 'hơi đắt so với mình nghĩ',
  'mai Vũng Tàu thời tiết sao bạn', 'cho mình đặt Bãi Sau cuối tuần này 2 người', 'phòng đó có bàn làm việc không', 'trẻ em đi cùng được không',
  'đường đi tới nhà như nào', 'cho mình số điện thoại của chủ nhà', 'cảm ơn bạn nhé', 'thôi để mình suy nghĩ thêm, tạm biệt',
];

const pct = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return Math.round(s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]); };
const avg = (a) => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : null);
export function summarize(turns) {
  const ok = turns.filter((t) => !t.error);
  const tot = ok.map((t) => t.totalMs), ttfb = ok.map((t) => t.ttfbMs), tps = ok.map((t) => t.tps).filter((x) => x != null);
  return { turns: turns.length, errors: turns.length - ok.length, avgMs: avg(tot), p50Ms: pct(tot, 50), p90Ms: pct(tot, 90), maxMs: tot.length ? Math.max(...tot) : null, avgTtfbMs: avg(ttfb), p90TtfbMs: pct(ttfb, 90), avgTps: tps.length ? +(tps.reduce((x, y) => x + y, 0) / tps.length).toFixed(1) : null, completionTokens: ok.reduce((x, t) => x + (t.completionTokens || 0), 0), promptTokens: ok.reduce((x, t) => x + (t.promptTokens || 0), 0) };
}

export const job = { status: 'idle', startedAt: null, finishedAt: null, models: [], turns: 0, maxTokens: 0, current: null, results: {}, env: null, error: null };
let stopFlag = false;
export const stop = () => { stopFlag = true; };

export function start({ models, turns = 15, maxTokens = 150, think = false, numCtx, numThread } = {}) {
  if (job.status === 'running') throw Object.assign(new Error('Đang có một lượt lab chạy, chờ nó xong hoặc bấm Dừng'), { status: 409, code: 'busy' });
  const list = [...new Set((Array.isArray(models) ? models : []).filter((m) => typeof m === 'string' && /^[\w.\-:\/]{1,120}$/.test(m)))].slice(0, 8);
  if (!list.length) throw Object.assign(new Error('Chọn ít nhất một model'), { status: 400, code: 'no_models' });
  const n = Math.min(Math.max(Math.round(+turns) || 15, 1), SCRIPT.length), mt = Math.min(Math.max(Math.round(+maxTokens) || 150, 20), 1024);
  const nc = numCtx ? Math.min(Math.max(Math.round(+numCtx) || 0, 512), 32768) : undefined, nt = numThread ? Math.min(Math.max(Math.round(+numThread) || 0, 1), 64) : undefined;
  stopFlag = false;
  const cpus = os.cpus();
  Object.assign(job, { status: 'running', startedAt: Date.now(), finishedAt: null, models: list, turns: n, maxTokens: mt, numCtx: nc ?? null, numThread: nt ?? null, current: null, results: Object.fromEntries(list.map((m) => [m, { status: 'wait', turns: [], summary: null, warmupMs: null, processor: null }])), error: null,
    env: { cpu: cpus[0]?.model?.trim(), cores: cpus.length, ramGb: +(os.totalmem() / 1073741824).toFixed(1) } });
  (async () => {
    try {
      for (const model of list) {
        if (stopFlag) break;
        const R = job.results[model]; R.status = 'run';
        try {
          // làm nóng: nạp model vào bộ nhớ, không tính vào số đo các lượt
          const w0 = Date.now(); await llm.chatWith('ollama', [{ role: 'user', content: 'ok' }], { maxTokens: 1, think: false, model, numCtx: nc, numThread: nt }); R.warmupMs = Date.now() - w0;
          R.processor = (await llm.localPs())?.processor || null;
        } catch (e) { R.status = 'error'; R.error = String(e.message || e); R.summary = summarize([]); continue; }
        const history = [{ role: 'system', content: SYSTEM }];
        for (let i = 0; i < n; i++) {
          if (stopFlag) break;
          job.current = { model, turn: i + 1 };
          history.push({ role: 'user', content: SCRIPT[i] });
          const t0 = Date.now(); let ttfb = null;
          try {
            const r = await llm.chatWith('ollama', history, { maxTokens: mt, think, model, numCtx: nc, numThread: nt, temperature: 0.3, onDelta: () => { if (ttfb == null) ttfb = Date.now() - t0; } });
            const total = Date.now() - t0, ct = r.usage?.completion_tokens || 0, pt = r.usage?.prompt_tokens || 0;
            const dec = r.timing?.decodeMs || (ttfb != null ? Math.max(1, total - ttfb) : 0);
            R.turns.push({ i: i + 1, say: SCRIPT[i], reply: r.text, totalMs: total, ttfbMs: ttfb ?? total, promptTokens: pt, completionTokens: ct, tps: ct && dec ? +(ct / (dec / 1000)).toFixed(1) : null });
            history.push({ role: 'assistant', content: r.text || '...' });
          } catch (e) {
            R.turns.push({ i: i + 1, say: SCRIPT[i], error: String(e.message || e), totalMs: Date.now() - t0 });
            history.pop();
          }
          R.summary = summarize(R.turns);
        }
        R.summary = summarize(R.turns); R.status = stopFlag ? 'stopped' : 'done';
      }
      job.status = stopFlag ? 'stopped' : 'done';
    } catch (e) { job.status = 'error'; job.error = String(e.message || e); }
    job.current = null; job.finishedAt = Date.now();
  })();
}
