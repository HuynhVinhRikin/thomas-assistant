import { config } from './config.js';
import { tune, onChange } from './tuning.js';
import * as load from './load.js';
import { activeModel } from './model.js';

/** Trạng thái tải model (một job duy nhất, gọi lại khi đang chạy thì không tải trùng). */
export const pull = { state: 'idle', model: null, status: '', completed: 0, total: 0, error: null, startedAt: null, finishedAt: null };

async function api(path, body, signal) {
  return fetch(config.ollamaUrl + path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });
}

export async function modelInfo() {
  try {
    const r = await api('/api/tags', null, AbortSignal.timeout(8000));
    const j = await r.json();
    const m = (j.models || []).find((x) => x.name === activeModel() || x.name === activeModel() + ':latest');
    return { ollama: true, installed: !!m, size: m?.size ?? null };
  } catch {
    return { ollama: false, installed: false, size: null };
  }
}

/** Model đang nạp trong Ollama: chạy bằng GPU hay CPU (size_vram > 0 nghĩa là có dùng GPU). */
export async function ps() {
  try {
    const j = await (await api('/api/ps', null, AbortSignal.timeout(8000))).json();
    const m = (j.models || []).find((x) => x.name === activeModel() || x.name === activeModel() + ':latest') || (j.models || [])[0];
    if (!m) return { loaded: false };
    const vram = m.size_vram || 0;
    return { loaded: true, name: m.name, size: m.size, vram, processor: vram === 0 ? 'CPU' : vram >= m.size ? 'GPU' : 'GPU + CPU', contextLength: m.context_length };
  } catch { return { loaded: false }; }
}

export async function startPull(model = activeModel()) {
  if (pull.state === 'running') return pull;
  Object.assign(pull, { state: 'running', model, status: 'starting', completed: 0, total: 0, error: null, startedAt: Date.now(), finishedAt: null });
  (async () => {
    try {
      const r = await api('/api/pull', { model, stream: true });
      if (!r.ok) throw new Error(`Ollama trả ${r.status}: ${await r.text()}`);
      const dec = new TextDecoder();
      let buf = '';
      for await (const chunk of r.body) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (!line) continue;
          const j = JSON.parse(line);
          if (j.error) throw new Error(j.error);
          pull.status = j.status || pull.status;
          if (j.total) { pull.total = j.total; pull.completed = j.completed || 0; }
        }
      }
      pull.state = 'done';
      pull.status = 'success';
    } catch (e) {
      pull.state = 'error';
      pull.error = /fetch failed|ECONNREFUSED/.test(String(e?.cause || e))
        ? `Không kết nối được Ollama tại ${config.ollamaUrl}. Cài và chạy Ollama trên server trước (https://ollama.com).`
        : String(e.message || e);
    } finally {
      pull.finishedAt = Date.now();
    }
  })();
  return pull;
}

/** Hàng đợi giới hạn số request LLM chạy song song (0.6B vẫn ăn CPU). */
let active = 0;
const waiters = [];
const acquire = () => (active < tune.llmConcurrency ? (active++, Promise.resolve()) : new Promise((r) => waiters.push(r)));
const release = () => { active--; while (waiters.length && active < tune.llmConcurrency) { active++; waiters.shift()(); } };
onChange(() => { while (waiters.length && active < tune.llmConcurrency) { active++; waiters.shift()(); } }); // nâng số request song song thì đánh thức hàng đợi
export const queueStats = () => ({ active, waiting: waiters.length });

/** Gọi model. onDelta(text) được gọi theo từng token nếu có. Trả về {text, usage}. */
export async function chat(messages, { temperature = 0.7, maxTokens = 512, think = false, onDelta, signal, model, numCtx, numThread, numBatch } = {}) {
  const q0 = Date.now();
  await acquire();
  const queueMs = Date.now() - q0; // chờ lượt vì đã đủ số request chạy song song
  const op = load.begin('llm');
  try {
    const r = await api('/api/chat', {
      model: model || activeModel(),
      messages,
      stream: true,
      think, // Qwen3: mặc định tắt suy luận cho nhanh; client bật bằng tham số think (xem lib/mode.js)
      keep_alive: tune.keepAlive,
      options: { temperature, num_predict: maxTokens + (think ? tune.thinkBudget : 0), num_ctx: numCtx || tune.numCtx, ...((numThread || tune.numThread) ? { num_thread: numThread || tune.numThread } : {}), ...((numBatch || tune.numBatch) ? { num_batch: numBatch || tune.numBatch } : {}) },
    }, AbortSignal.any([AbortSignal.timeout(think ? 180_000 : 90_000), ...(signal ? [signal] : [])]));
    if (r.status === 404) throw Object.assign(new Error('Model chưa được tải trên server'), { code: 'model_missing' });
    if (!r.ok) throw new Error(`Ollama ${r.status}: ${await r.text()}`);
    const dec = new TextDecoder();
    let buf = '', text = '', usage = { prompt_tokens: 0, completion_tokens: 0 }, timing = null, truncated = false;
    for await (const chunk of r.body) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        const j = JSON.parse(line);
        if (j.error) throw new Error(j.error);
        const d = j.message?.content || '';
        if (d) { text += d; onDelta?.(d); }
        if (j.done) { usage = { prompt_tokens: j.prompt_eval_count || 0, completion_tokens: j.eval_count || 0 }; timing = { loadMs: (j.load_duration || 0) / 1e6, prefillMs: (j.prompt_eval_duration || 0) / 1e6, decodeMs: (j.eval_duration || 0) / 1e6, queueMs, busyAtStart: op.atStart, busyPeak: op.peak }; truncated = j.done_reason === 'length'; }
      }
    }
    return { text: text.replace(/<think>[\s\S]*?<\/think>/g, '').trim(), usage, timing, truncated };
  } catch (e) {
    if (/fetch failed|ECONNREFUSED/.test(String(e?.cause || e))) throw Object.assign(new Error('Không kết nối được Ollama'), { code: 'ollama_down' });
    throw e;
  } finally {
    load.end(op);
    release();
  }
}

/** Mọi model đang có trên máy (Ollama /api/tags) kèm cỡ, số tham số, kiểu nén, và model nào đang nạp trong bộ nhớ. */
export async function listModels() {
  try {
    const [tags, ps] = await Promise.all([
      api('/api/tags', null, AbortSignal.timeout(3000)).then((r) => r.json()),
      api('/api/ps', null, AbortSignal.timeout(3000)).then((r) => r.json()).catch(() => ({ models: [] })),
    ]);
    const loaded = new Map((ps.models || []).map((m) => [m.name, m]));
    return { ollama: true, models: (tags.models || []).map((m) => ({ name: m.name, size: m.size, params: m.details?.parameter_size || null, quant: m.details?.quantization_level || null, family: m.details?.family || null, chat: !/embed/i.test(m.name), loaded: loaded.has(m.name), processor: loaded.has(m.name) ? ((loaded.get(m.name).size_vram || 0) === 0 ? 'CPU' : 'GPU') : null })).sort((a, b) => a.size - b.size) };
  } catch { return { ollama: false, models: [] }; }
}

/** Xóa hẳn một model khỏi ổ đĩa của Ollama. Ném lỗi có status để server trả đúng mã. */
export async function deleteModel(name) {
  let r;
  try { r = await fetch(config.ollamaUrl + '/api/delete', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: name }), signal: AbortSignal.timeout(30_000) }); }
  catch { throw Object.assign(new Error('Không kết nối được Ollama'), { status: 503, code: 'ollama_unreachable' }); }
  if (r.status === 404) throw Object.assign(new Error('Model này không có trên server'), { status: 404, code: 'model_not_found' });
  if (!r.ok) throw Object.assign(new Error(`Ollama ${r.status}: ${await r.text()}`), { status: 502, code: 'ollama_error' });
  return { deleted: name };
}

/** Gỡ model khỏi RAM ngay (keep_alive 0), không xóa file. Lần gọi sau Ollama tự nạp lại. */
export async function unloadModel(name, { embed = false } = {}) {
  const body = embed ? { model: name, input: [], keep_alive: 0 } : { model: name, keep_alive: 0 };
  let r;
  try { r = await fetch(config.ollamaUrl + (embed ? '/api/embed' : '/api/generate'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) }); }
  catch { throw Object.assign(new Error('Không kết nối được Ollama'), { status: 503, code: 'ollama_unreachable' }); }
  if (!r.ok) throw Object.assign(new Error(`Ollama ${r.status}: ${await r.text()}`), { status: 502, code: 'ollama_error' });
  return { unloaded: name };
}
