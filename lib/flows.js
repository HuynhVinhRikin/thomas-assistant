import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';

// Pipeline ghép nhiều model (kiểu n8n, dạng cột): câu khách đi qua từng cột từ trái sang phải.
// Các bước trong cùng một cột chạy song song; bước sau dùng được kết quả bước trước bằng {{id}} trong prompt.
// Loại bước: llm (gọi một model) và vote (bỏ phiếu giữa kết quả các bước trước).
// Điều kiện "when" cho phép rẽ nhánh: chỉ chạy khi kết quả một bước trước chứa / bằng một chữ nào đó.
// Dùng để thử ở /platform, không nằm trên đường trả lời khách.

export const NO_AGREEMENT = 'KHONG_THONG_NHAT';
const LIMITS = { columns: 8, perColumn: 6, steps: 24, prompt: 4000, system: 8000, input: 4000, inputs: 20, name: 80 };
const OPS = ['always', 'contains', 'not_contains', 'equals', 'not_equals'];

export class FlowError extends Error {
  constructor(message) { super(message); this.status = 400; this.code = 'invalid_flow'; }
}

/** So chữ không phân biệt hoa thường, dấu, khoảng trắng thừa và dấu câu ở hai đầu. */
export const fold = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'd').toLowerCase().replace(/\s+/g, ' ').trim().replace(/^[\s"'`.,:;!?()[\]{}*-]+|[\s"'`.,:;!?()[\]{}*-]+$/g, '');

const num = (v, lo, hi, def) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def; };
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

/** Kiểm tra và chuẩn hóa một pipeline. Ném FlowError với câu dễ hiểu khi sai. */
export function normalize(raw) {
  if (!raw || typeof raw !== 'object') throw new FlowError('Pipeline trống');
  const cols = Array.isArray(raw.columns) ? raw.columns : [];
  if (!cols.length) throw new FlowError('Pipeline cần ít nhất một cột');
  if (cols.length > LIMITS.columns) throw new FlowError(`Tối đa ${LIMITS.columns} cột`);
  const seen = new Map(); // id → số thứ tự cột
  let total = 0;
  const columns = cols.map((col, ci) => {
    const steps = Array.isArray(col) ? col : [];
    if (!steps.length) throw new FlowError(`Cột ${ci + 1} chưa có bước nào`);
    if (steps.length > LIMITS.perColumn) throw new FlowError(`Mỗi cột tối đa ${LIMITS.perColumn} bước`);
    total += steps.length;
    if (total > LIMITS.steps) throw new FlowError(`Tối đa ${LIMITS.steps} bước`);
    const here = new Set(); // mã bước trong cột này (chưa vào seen vì bước cùng cột không dùng kết quả của nhau)
    const out = steps.map((s) => {
      const id = String(s?.id ?? '');
      if (!/^[a-z][a-z0-9_]{0,23}$/.test(id)) throw new FlowError(`Mã bước "${id}" không hợp lệ (chữ thường, số, gạch dưới, bắt đầu bằng chữ)`);
      if (id === 'input') throw new FlowError('"input" là chữ dành cho câu khách, đặt mã bước khác');
      if (seen.has(id) || here.has(id)) throw new FlowError(`Mã bước "${id}" bị trùng`);
      here.add(id);
      const type = s.type === 'vote' ? 'vote' : 'llm';
      const step = { id, name: str(s.name, LIMITS.name) || id, type };
      if (type === 'llm') {
        const model = str(s.model, 200).trim();
        if (model && model !== 'anthropic' && !/^ollama:[\w.\-:\/]{1,160}$/.test(model)) throw new FlowError(`Bước ${id}: model phải là "anthropic" hoặc "ollama:<tên>"`);
        Object.assign(step, { model, system: str(s.system, LIMITS.system), prompt: str(s.prompt, LIMITS.prompt) || '{{input}}', maxTokens: Math.round(num(s.maxTokens, 1, 2048, 64)), temperature: num(s.temperature, 0, 2, 0.2), think: !!s.think });
        for (const ref of refsOf(step.prompt + ' ' + step.system)) if (ref !== 'input' && !seen.has(ref)) throw new FlowError(`Bước ${id} dùng {{${ref}}} nhưng chưa có bước đó ở cột trước`);
      } else {
        const from = (Array.isArray(s.from) ? s.from : []).map(String);
        if (from.length < 2) throw new FlowError(`Bước bỏ phiếu ${id} cần ít nhất 2 bước để so`);
        for (const f of from) if (!seen.has(f)) throw new FlowError(`Bước bỏ phiếu ${id} lấy kết quả "${f}" nhưng chưa có bước đó ở cột trước`);
        step.from = [...new Set(from)];
      }
      const w = s.when;
      if (w && w.op && w.op !== 'always') {
        if (!OPS.includes(w.op)) throw new FlowError(`Bước ${id}: điều kiện không hợp lệ`);
        if (!seen.has(String(w.step))) throw new FlowError(`Bước ${id}: điều kiện dựa vào "${w.step}" nhưng chưa có bước đó ở cột trước`);
        step.when = { step: String(w.step), op: w.op, value: str(w.value, 200) };
      } else step.when = null;
      return step;
    });
    for (const s of out) seen.set(s.id, ci);
    return out;
  });
  const output = raw.output && seen.has(String(raw.output)) ? String(raw.output) : null;
  return { id: raw.id && /^[\w-]{1,40}$/.test(raw.id) ? raw.id : undefined, name: str(raw.name, LIMITS.name) || 'Pipeline', columns, output };
}

const refsOf = (t) => [...String(t).matchAll(/\{\{\s*([a-z][a-z0-9_]*)\s*\}\}/g)].map((m) => m[1]);
export const fill = (t, vars) => String(t).replace(/\{\{\s*([a-z][a-z0-9_]*)\s*\}\}/g, (_, k) => vars[k] ?? '');

/** Điều kiện chạy bước. value có thể liệt kê nhiều chữ cách nhau bằng dấu phẩy (khớp một chữ là được). */
export function passes(when, vars) {
  if (!when) return true;
  const got = fold(vars[when.step]);
  const alts = String(when.value).split(',').map(fold).filter(Boolean);
  const any = (f) => (alts.length ? alts.some(f) : f(''));
  switch (when.op) {
    case 'contains': return any((a) => got.includes(a));
    case 'not_contains': return !any((a) => got.includes(a));
    case 'equals': return any((a) => got === a);
    case 'not_equals': return !any((a) => got === a);
    default: return true;
  }
}

/** Bỏ phiếu: so dòng đầu của mỗi kết quả (bỏ dấu, hoa thường). Quá nửa giống nhau thì lấy, không thì KHONG_THONG_NHAT. */
export function vote(texts) {
  const valid = texts.filter((t) => typeof t === 'string' && t.trim());
  const groups = new Map();
  for (const t of valid) { const k = fold(t.split('\n')[0]); if (!k) continue; const g = groups.get(k) || { text: t.split('\n')[0].trim(), n: 0 }; g.n++; groups.set(k, g); }
  const ranked = [...groups.values()].sort((a, b) => b.n - a.n);
  const top = ranked[0];
  const agreed = !!top && top.n * 2 > valid.length;
  return { text: agreed ? top.text : NO_AGREEMENT, agreed, votes: ranked.map((g) => ({ text: g.text, n: g.n })), of: valid.length };
}

/**
 * Chạy pipeline cho một câu. chat(step, messages) → {text, usage, timing, truncated, model}.
 * onEvent({type: start|done|skip|error, id, ...}) để giao diện vẽ kết quả ngay trên từng bước.
 */
export async function run(flow, input, { chat, onEvent = () => {}, signal } = {}) {
  const vars = { input: String(input).slice(0, LIMITS.input) };
  const results = {};
  const t0 = Date.now();
  for (const col of flow.columns) {
    await Promise.all(col.map(async (step) => {
      if (signal?.aborted) return;
      if (!passes(step.when, vars)) {
        vars[step.id] = '';
        results[step.id] = { status: 'skipped' };
        return onEvent({ type: 'skip', id: step.id });
      }
      const s0 = Date.now();
      onEvent({ type: 'start', id: step.id });
      if (step.type === 'vote') {
        const v = vote(step.from.map((f) => vars[f]));
        vars[step.id] = v.text;
        results[step.id] = { status: 'done', text: v.text, ms: Date.now() - s0, vote: v };
        return onEvent({ type: 'done', id: step.id, ...results[step.id] });
      }
      const messages = [...(step.system.trim() ? [{ role: 'system', content: fill(step.system, vars) }] : []), { role: 'user', content: fill(step.prompt, vars) }];
      try {
        const r = await chat(step, messages);
        const ms = Date.now() - s0, pt = r.usage?.prompt_tokens || 0, ct = r.usage?.completion_tokens || 0, t = r.timing || {};
        vars[step.id] = r.text;
        results[step.id] = {
          status: 'done', text: r.text, model: r.model, ms, promptTokens: pt, completionTokens: ct, truncated: !!r.truncated,
          queueMs: t.queueMs == null ? null : Math.round(t.queueMs), prefillMs: t.prefillMs ? Math.round(t.prefillMs) : null, decodeMs: t.decodeMs ? Math.round(t.decodeMs) : null,
          decodeTps: ct && t.decodeMs ? Math.round((ct / (t.decodeMs / 1000)) * 10) / 10 : null, busyPeak: t.busyPeak ?? null,
        };
        onEvent({ type: 'done', id: step.id, ...results[step.id] });
      } catch (e) {
        vars[step.id] = '';
        results[step.id] = { status: 'error', error: String(e.message || e), code: e.code, ms: Date.now() - s0 };
        onEvent({ type: 'error', id: step.id, ...results[step.id] });
      }
    }));
  }
  const last = flow.columns.at(-1);
  const outId = flow.output || [...last].reverse().find((s) => results[s.id]?.status === 'done')?.id || null;
  return { output: outId ? vars[outId] : '', outputStep: outId, ms: Date.now() - t0, results };
}

export const checkInputs = (inputs) => {
  const list = (Array.isArray(inputs) ? inputs : [inputs]).map((x) => String(x ?? '').trim()).filter(Boolean);
  if (!list.length) throw new FlowError('Nhập ít nhất một câu thử');
  if (list.length > LIMITS.inputs) throw new FlowError(`Tối đa ${LIMITS.inputs} câu một lần chạy`);
  return list.map((x) => x.slice(0, LIMITS.input));
};

// ---------- mẫu có sẵn ----------
const CLASSIFY = 'Phân loại câu của khách homestay vào đúng MỘT nhãn: dat_phong, hoi_gia, hoi_phong_trong, huy_don, chao_hoi, khac.\nChỉ trả về nhãn, không giải thích.';
const ANSWER = 'Bạn là trợ lý AI của một homestay ở Vũng Tàu, không phải người thật. Trả lời ngắn gọn bằng tiếng Việt, xưng "em", gọi khách "anh/chị". Không đoán giá hay phòng trống.';
export const PRESETS = [
  {
    preset: 'classify-answer', name: 'Phân loại nhanh → trả lời',
    hint: 'Model nhỏ đoán khách muốn gì (vài token, rất nhanh), model khác trả lời dựa trên nhãn đó. Câu chào thì không cần gọi model trả lời.',
    columns: [
      [{ id: 'loai', name: 'Phân loại (model nhỏ)', type: 'llm', model: '', system: CLASSIFY, prompt: '{{input}}', maxTokens: 8, temperature: 0 }],
      [{ id: 'tra_loi', name: 'Trả lời', type: 'llm', model: '', system: ANSWER, prompt: 'Khách muốn: {{loai}}\nCâu khách: {{input}}', maxTokens: 160, temperature: 0.4, when: { step: 'loai', op: 'not_contains', value: 'chao_hoi' } }],
    ],
    output: 'tra_loi',
  },
  {
    preset: 'vote-3', name: '3 model bỏ phiếu → trả lời',
    hint: 'Ba model nhỏ cùng phân loại song song, lấy nhãn được quá nửa. Không thống nhất thì hỏi model lớn (nên chọn model thông minh hơn cho bước đó).',
    columns: [
      [
        { id: 'p1', name: 'Phân loại A', type: 'llm', model: '', system: CLASSIFY, prompt: '{{input}}', maxTokens: 8, temperature: 0 },
        { id: 'p2', name: 'Phân loại B', type: 'llm', model: '', system: CLASSIFY, prompt: '{{input}}', maxTokens: 8, temperature: 0 },
        { id: 'p3', name: 'Phân loại C', type: 'llm', model: '', system: CLASSIFY, prompt: '{{input}}', maxTokens: 8, temperature: 0 },
      ],
      [{ id: 'chot', name: 'Bỏ phiếu', type: 'vote', from: ['p1', 'p2', 'p3'] }],
      [
        { id: 'tra_loi', name: 'Trả lời (đã thống nhất)', type: 'llm', model: '', system: ANSWER, prompt: 'Khách muốn: {{chot}}\nCâu khách: {{input}}', maxTokens: 160, temperature: 0.4, when: { step: 'chot', op: 'not_equals', value: NO_AGREEMENT } },
        { id: 'hoi_lon', name: 'Model lớn (không thống nhất)', type: 'llm', model: '', system: ANSWER, prompt: '{{input}}', maxTokens: 200, temperature: 0.4, think: true, when: { step: 'chot', op: 'equals', value: NO_AGREEMENT } },
      ],
    ],
  },
];

// ---------- lưu pipeline (data/flows.json) ----------
const file = path.join(DATA_DIR, 'flows.json');
let saved = [];
try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); if (Array.isArray(j)) saved = j; } catch {}
const persist = () => fs.writeFileSync(file, JSON.stringify(saved, null, 1), { mode: 0o600 });

export const list = () => saved.map((f) => ({ ...f }));
export function save(raw) {
  const f = normalize(raw);
  const id = f.id || 'f' + Date.now().toString(36);
  const rec = { ...f, id, updatedAt: Date.now() };
  const i = saved.findIndex((x) => x.id === id);
  if (i >= 0) saved[i] = rec; else { if (saved.length >= 50) throw new FlowError('Tối đa 50 pipeline, xóa bớt trước'); saved.push(rec); }
  persist();
  return rec;
}
export function remove(id) {
  const n = saved.length;
  saved = saved.filter((x) => x.id !== id);
  if (saved.length !== n) persist();
  return saved.length !== n;
}
