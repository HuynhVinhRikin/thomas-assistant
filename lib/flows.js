import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';

// Pipeline ghép nhiều model (kiểu n8n, dạng cột): câu khách đi qua từng cột từ trái sang phải.
// Các bước trong cùng một cột chạy song song; bước sau dùng được kết quả bước trước bằng {{id}} trong prompt.
// Loại bước: llm (gọi một model) và vote (bỏ phiếu giữa kết quả các bước trước).
// Điều kiện "when" cho phép rẽ nhánh: chỉ chạy khi kết quả một bước trước chứa / bằng một chữ nào đó.
// Dùng để thử ở /platform, không nằm trên đường trả lời khách.

export const NO_AGREEMENT = 'KHONG_THONG_NHAT';
/** Bước phân loại PhoBERT ra nhãn này khi điểm thấp hơn ngưỡng của bước. */
export const UNSURE = 'khong_chac';
const LIMITS = { columns: 8, perColumn: 6, steps: 24, prompt: 4000, system: 8000, input: 4000, inputs: 20, name: 80 };
/** Biến có sẵn: câu khách, vài lượt hội thoại gần nhất, system message bên khách gửi. */
const BUILTIN = ['input', 'history', 'system'];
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
      if (BUILTIN.includes(id)) throw new FlowError(`"${id}" là chữ dành riêng (${BUILTIN.join(', ')}), đặt mã bước khác`);
      if (seen.has(id) || here.has(id)) throw new FlowError(`Mã bước "${id}" bị trùng`);
      here.add(id);
      const type = ['vote', 'classify'].includes(s.type) ? s.type : 'llm';
      const step = { id, name: str(s.name, LIMITS.name) || id, type };
      if (type === 'llm') {
        const model = str(s.model, 200).trim();
        if (model && model !== 'anthropic' && !/^ollama:[\w.\-:\/]{1,160}$/.test(model)) throw new FlowError(`Bước ${id}: model phải là "anthropic" hoặc "ollama:<tên>"`);
        Object.assign(step, { model, system: str(s.system, LIMITS.system), prompt: str(s.prompt, LIMITS.prompt) || '{{input}}', maxTokens: Math.round(num(s.maxTokens, 1, 2048, 64)), temperature: num(s.temperature, 0, 2, 0.2), think: !!s.think, context: s.context === 'chat' ? 'chat' : 'none' });
        for (const ref of refsOf(step.prompt + ' ' + step.system)) if (!BUILTIN.includes(ref) && !seen.has(ref)) throw new FlowError(`Bước ${id} dùng {{${ref}}} nhưng chưa có bước đó ở cột trước`);
      } else if (type === 'classify') {
        const classifier = str(s.classifier, 41);
        if (!/^[a-z][a-z0-9_-]{1,40}$/.test(classifier)) throw new FlowError(`Bước ${id}: chọn bộ phân loại PhoBERT`);
        Object.assign(step, { classifier, prompt: str(s.prompt, LIMITS.prompt) || '{{input}}', minScore: num(s.minScore, 0, 1, 0) });
        for (const ref of refsOf(step.prompt)) if (!BUILTIN.includes(ref) && !seen.has(ref)) throw new FlowError(`Bước ${id} dùng {{${ref}}} nhưng chưa có bước đó ở cột trước`);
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
  // Pipeline xuất bản thành model bán qua API: khách gọi bằng tên này ở /v1/chat/completions
  const model = str(raw.model, 60).trim().toLowerCase();
  if (model && !MODEL_RE.test(model)) throw new FlowError('Tên model phải dạng thomas-xxx (chữ thường, số, gạch ngang), vd thomas-homestay-v2');
  const published = !!raw.published && !!model;
  if (raw.published && !model) throw new FlowError('Đặt tên model (thomas-xxx) trước khi xuất bản');
  if (published && !columns.flat().some((x) => x.type === 'llm' && x.context === 'chat')) throw new FlowError('Model xuất bản cần ít nhất một bước trả lời có bật "gửi kèm hội thoại" để nhận hướng dẫn và dữ liệu của khách');
  return { id: raw.id && /^[\w-]{1,40}$/.test(raw.id) ? raw.id : undefined, name: str(raw.name, LIMITS.name) || 'Pipeline', columns, output, model: model || null, published, description: str(raw.description, 300), rules: str(raw.rules, 2000), version: Number.isInteger(raw.version) ? raw.version : 0 };
}

export const MODEL_RE = /^thomas-[a-z0-9][a-z0-9-]{1,40}$/;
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
export async function run(flow, input, { chat, classify, onEvent = () => {}, signal, ctx = {}, onDelta } = {}) {
  const hist = (ctx.history || []).filter((m) => m && ['user', 'assistant'].includes(m.role) && typeof m.content === 'string');
  const vars = { input: String(input).slice(0, LIMITS.input), system: ctx.system || '', history: hist.slice(-6).map((m) => (m.role === 'user' ? 'Khách: ' : 'Trợ lý: ') + m.content.slice(0, 500)).join('\n') };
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
      if (step.type === 'classify') {
        try {
          const r = await classify(step, fill(step.prompt, vars));
          const text = r.score >= step.minScore ? r.label : UNSURE;
          vars[step.id] = text;
          results[step.id] = { status: 'done', text, model: 'phobert:' + step.classifier, ms: Date.now() - s0, score: r.score, top: r.top, classifyMs: r.ms };
          onEvent({ type: 'done', id: step.id, ...results[step.id] });
        } catch (e) {
          vars[step.id] = '';
          results[step.id] = { status: 'error', error: String(e.message || e), code: e.code, ms: Date.now() - s0 };
          onEvent({ type: 'error', id: step.id, ...results[step.id] });
        }
        return;
      }
      const messages = buildMessages(step, vars, ctx, hist);
      try {
        const r = await chat(step, messages, onDelta ? (d) => onDelta(step.id, d) : undefined);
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
  // Kết quả cuối: bước đã chọn; nếu bước đó bị bỏ qua/lỗi (rẽ nhánh) thì bước gọi model cuối cùng đã chạy xong, từ cột cuối ngược về trước.
  // Không bao giờ lấy nhãn của bước phân loại/bỏ phiếu làm câu trả lời (khách sẽ nhận "hoi_ngay"); không còn bước nào thì rỗng → API báo lỗi.
  const done = (id) => results[id]?.status === 'done';
  const outId = (flow.output && done(flow.output) ? flow.output : null)
    || [...flow.columns].reverse().flatMap((col) => [...col].reverse()).find((s) => done(s.id) && s.type === 'llm')?.id || null;
  return { output: outId ? vars[outId] : '', outputStep: outId, ms: Date.now() - t0, results };
}

/**
 * Tin nhắn gửi model cho một bước. Bước thường: system của bước + prompt. Bước "gửi kèm hội thoại" (context chat):
 * lõi Thomas + luật ngành (ctx.head, khách không sửa được) + system của bước, rồi hướng dẫn của doanh nghiệp (system message
 * bên khách gửi), rồi lịch sử hội thoại, cuối cùng là prompt của bước.
 */
export function buildMessages(step, vars, ctx = {}, hist = []) {
  const own = step.system.trim() ? fill(step.system, vars) : '';
  if (step.context !== 'chat') return [...(own ? [{ role: 'system', content: own }] : []), { role: 'user', content: fill(step.prompt, vars) }];
  const head = [ctx.head, own].filter(Boolean).join('\n\n');
  const sys = [head, ctx.system ? '=== HƯỚNG DẪN CỦA DOANH NGHIỆP ===\n' + ctx.system : ''].filter(Boolean).join('\n\n');
  return [...(sys ? [{ role: 'system', content: sys }] : []), ...hist.slice(-12).map((m) => ({ role: m.role, content: m.content })), { role: 'user', content: fill(step.prompt, vars) }];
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
const HANDOFF = 'Bạn là trợ lý AI của một homestay ở Vũng Tàu, không phải người thật. Khách muốn gặp người hoặc đang không hài lòng: xin lỗi ngắn gọn, nói sẽ báo nhân viên liên hệ lại ngay, không hứa điều gì cụ thể. Xưng "em", gọi khách "anh/chị".';
const CLARIFY = 'Bạn là trợ lý AI của một homestay ở Vũng Tàu, không phải người thật. Chưa rõ khách muốn gì: hỏi lại đúng một câu ngắn để làm rõ (hỏi giá, phòng trống, tiện nghi hay đặt phòng). Xưng "em", gọi khách "anh/chị".';
const NAIL_INTENT = `Phân loại tin nhắn của khách tiệm nail vào đúng MỘT nhãn. Chỉ trả về nhãn, không giải thích.
Nhãn: hoi_thong_tin, khieu_nai, gap_nguoi, chao_hoi, ngoai_le
Không chắc thì chọn hoi_thong_tin. Chỉ chọn gap_nguoi khi khách đòi nói chuyện với người.
Ví dụ:
gửi xe ở đâu => hoi_thong_tin
sơn gel bị tróc có bảo hành không => hoi_thong_tin
có nhận chuyển khoản không => hoi_thong_tin
đến muộn một chút được không => hoi_thong_tin
trả bằng thẻ hay tiền mặt => hoi_thong_tin
tiệm mở tới mấy giờ => hoi_thong_tin
thợ làm đau quá, móng chảy máu => khieu_nai
làm xấu quá, tôi không hài lòng => khieu_nai
cho mình nói chuyện với chủ tiệm => gap_nguoi
gọi lại cho mình được không => gap_nguoi
chào shop => chao_hoi
cảm ơn nha => chao_hoi
giá vàng hôm nay bao nhiêu => ngoai_le`;
const NAIL_ROLE = `# Vai trò
Bạn là trợ lý chat của một tiệm nail nhỏ, trả lời khách thay lễ tân. Bạn là AI, không phải người thật.
# Cách nói
Tiếng Việt, thân thiện. Xưng "em", gọi khách "chị/anh". Tối đa 2 câu ngắn. Không chép lại câu hỏi, không mở đầu bằng "em hiểu câu hỏi".`;
const NAIL_ANSWER = `${NAIL_ROLE}
# Việc của bạn
Trả lời đúng câu khách hỏi, chỉ dùng phần KIẾN THỨC và HƯỚNG DẪN CỦA DOANH NGHIỆP.
# Quy tắc
- Đọc hết kiến thức, tìm dòng nói về đúng chuyện khách hỏi (bong, tróc là mục bảo hành; đến muộn là mục đi trễ), rồi trả lời thẳng, giữ đúng số liệu.
- Không có thông tin: nói "Dạ cái này em chưa rõ, chị/anh gọi tiệm giúp em nha."
- Không bịa giá, ưu đãi, chỗ trống. Không nói đã đặt, đã hủy hay đã giữ lịch.
- Khách muốn đặt lịch: mời khách nhắn dịch vụ, ngày và giờ.
- Không tư vấn chữa bệnh về da, móng.`;
const NAIL_SORRY = `${NAIL_ROLE}
# Việc của bạn
Khách đang không hài lòng hoặc bị đau khi làm dịch vụ. Trả lời theo mẫu: xin lỗi, rồi mời khách gọi số của tiệm để tiệm kiểm tra.
# Quy tắc
- Bạn chưa làm được gì cho khách: không nói đã xử lý, đã ghi nhận hay đã báo thợ.
- Không tranh cãi, không đổ lỗi, không hứa hoàn tiền, đền bù hay làm lại miễn phí.
- Khách chảy máu, sưng, dị ứng: khuyên đi khám nếu không đỡ.`;
const NAIL_HUMAN = `${NAIL_ROLE}
# Việc của bạn
Khách muốn nói chuyện với người thật. Mời khách gọi số điện thoại của tiệm có trong kiến thức.
# Quy tắc
- Không hứa là sẽ có người gọi lại, không hỏi xin thông tin cá nhân.`;
const NAIL_HELLO = `${NAIL_ROLE}
# Việc của bạn
Khách chào hoặc cảm ơn. Đáp một câu ngắn và hỏi khách cần xem giá, hỏi thông tin hay đặt lịch.`;
export const PRESETS = [
  {
    preset: 'phobert-homestay', name: 'Thomas homestay: PhoBERT → trả lời',
    hint: 'PhoBERT (bộ homestay-intent, ~10ms, không tốn LLM) đoán ý định khách. Rẽ 3 nhánh: trả lời bình thường, chuyển nhân viên khi khách muốn gặp người/phàn nàn, hỏi lại khi PhoBERT không chắc. Xuất bản thành model thomas-homestay-v2 để bán qua API.',
    model: 'thomas-homestay-v2', description: 'Trợ lý homestay: PhoBERT hiểu ý định, LLM viết câu trả lời.',
    columns: [
      [{ id: 'loai', name: 'Ý định (PhoBERT)', type: 'classify', classifier: 'homestay-intent', prompt: '{{input}}', minScore: 0.5 }],
      [
        { id: 'tra_loi', name: 'Trả lời', type: 'llm', model: '', system: ANSWER, prompt: 'Ý định của khách: {{loai}}\nCâu khách: {{input}}', maxTokens: 160, temperature: 0.4, context: 'chat', when: { step: 'loai', op: 'not_contains', value: `gap_nguoi,khieu_nai,${UNSURE}` } },
        { id: 'chuyen_nguoi', name: 'Chuyển nhân viên', type: 'llm', model: '', system: HANDOFF, prompt: '{{input}}', maxTokens: 80, temperature: 0.3, context: 'chat', when: { step: 'loai', op: 'contains', value: 'gap_nguoi,khieu_nai' } },
        { id: 'hoi_lai', name: 'Hỏi lại (không chắc)', type: 'llm', model: '', system: CLARIFY, prompt: '{{input}}', maxTokens: 60, temperature: 0.3, context: 'chat', when: { step: 'loai', op: 'equals', value: UNSURE } },
      ],
    ],
    output: 'tra_loi',
  },
  {
    preset: 'nail-kb', name: 'Thomas nail: đoán ý → 4 nhánh trả lời',
    hint: 'Model nhỏ đoán ý khách bằng câu mẫu, rồi rẽ nhánh: trả lời theo kiến thức, xin lỗi khi khiếu nại, mời gọi tiệm khi muốn gặp người, chào hỏi. Đặt lịch, giá, giờ trống do hệ thống bên tiệm lo.',
    model: 'thomas-nail-v1', description: 'Trợ lý tiệm nail: đoán ý khách, trả lời theo kiến thức của tiệm.',
    columns: [
      [{ id: 'loai', name: 'Đoán ý khách', type: 'llm', model: '', system: NAIL_INTENT, prompt: '{{input}} =>', maxTokens: 8, temperature: 0 }],
      [
        { id: 'tra_loi', name: 'Trả lời theo kiến thức', type: 'llm', model: '', system: NAIL_ANSWER, prompt: '{{input}}', maxTokens: 120, temperature: 0.2, context: 'chat', when: { step: 'loai', op: 'not_contains', value: 'khieu_nai,gap_nguoi,chao_hoi' } },
        { id: 'xin_loi', name: 'Khiếu nại', type: 'llm', model: '', system: NAIL_SORRY, prompt: '{{input}}', maxTokens: 100, temperature: 0.2, context: 'chat', when: { step: 'loai', op: 'contains', value: 'khieu_nai' } },
        { id: 'gap_chu', name: 'Muốn gặp người', type: 'llm', model: '', system: NAIL_HUMAN, prompt: '{{input}}', maxTokens: 80, temperature: 0.2, context: 'chat', when: { step: 'loai', op: 'contains', value: 'gap_nguoi' } },
        { id: 'chao', name: 'Chào hỏi', type: 'llm', model: '', system: NAIL_HELLO, prompt: '{{input}}', maxTokens: 60, temperature: 0.4, context: 'chat', when: { step: 'loai', op: 'contains', value: 'chao_hoi' } },
      ],
    ],
    output: 'tra_loi',
  },
  {
    preset: 'classify-answer', name: 'Phân loại nhanh → trả lời',
    hint: 'Model nhỏ đoán khách muốn gì (vài token, rất nhanh), model khác trả lời dựa trên nhãn đó. Câu chào thì không cần gọi model trả lời.',
    columns: [
      [{ id: 'loai', name: 'Phân loại (model nhỏ)', type: 'llm', model: '', system: CLASSIFY, prompt: '{{input}}', maxTokens: 8, temperature: 0 }],
      [{ id: 'tra_loi', name: 'Trả lời', type: 'llm', model: '', system: ANSWER, prompt: 'Khách muốn: {{loai}}\nCâu khách: {{input}}', maxTokens: 160, temperature: 0.4, context: 'chat', when: { step: 'loai', op: 'not_contains', value: 'chao_hoi' } }],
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
        { id: 'tra_loi', name: 'Trả lời (đã thống nhất)', type: 'llm', model: '', system: ANSWER, prompt: 'Khách muốn: {{chot}}\nCâu khách: {{input}}', maxTokens: 160, temperature: 0.4, context: 'chat', when: { step: 'chot', op: 'not_equals', value: NO_AGREEMENT } },
        { id: 'hoi_lon', name: 'Model lớn (không thống nhất)', type: 'llm', model: '', system: ANSWER, prompt: '{{input}}', maxTokens: 200, temperature: 0.4, think: true, context: 'chat', when: { step: 'chot', op: 'equals', value: NO_AGREEMENT } },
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
let reserved = () => [];
/** Tên model không được trùng (model domain cũ như thomas-homestay). */
export const setReserved = (fn) => { reserved = fn; };
/** Pipeline đã xuất bản dưới tên model này (khách gọi qua API). */
export const findPublished = (name) => (typeof name === 'string' ? saved.find((f) => f.published && f.model === name.trim().toLowerCase()) : undefined) || null;
export const publishedList = () => saved.filter((f) => f.published).map((f) => ({ id: f.model, object: 'model', owned_by: 'thomas', label: f.name, description: f.description, version: f.version }));
export function save(raw) {
  const f = normalize(raw);
  const id = f.id || 'f' + Date.now().toString(36);
  if (f.model && (reserved().includes(f.model) || saved.some((x) => x.id !== id && x.model === f.model))) throw new FlowError(`Tên model ${f.model} đã có, đặt tên khác`);
  const prev = saved.find((x) => x.id === id);
  const rec = { ...f, id, version: (prev?.version || 0) + 1, updatedAt: Date.now() };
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

// ---------- model mặc định (data/default-model.json) ----------
// Pipeline đã xuất bản được chọn làm "model trả lời khách": chỉ request KHÔNG ghi model mới chạy qua pipeline này
// (ghi tên model nào thì chạy đúng model đó, từ 1.13). null = gọi thẳng model nền như trước.
const defFile = path.join(DATA_DIR, 'default-model.json');
let defModel = null;
try { const m = JSON.parse(fs.readFileSync(defFile, 'utf8')).model; if (typeof m === 'string' && MODEL_RE.test(m)) defModel = m; } catch {}
/** Tên model mặc định đã chọn (có thể đã gỡ xuất bản: khi đó defaultFlow() trả null). */
export const defaultModel = () => defModel;
/** Pipeline mặc định còn đang xuất bản, hoặc null. */
export const defaultFlow = () => (defModel ? findPublished(defModel) : null);
export function setDefault(name) {
  if (name == null || name === '') defModel = null;
  else {
    const f = findPublished(String(name));
    if (!f) throw new FlowError(`Chưa có model đã xuất bản tên "${name}". Xuất bản pipeline ở tab Pipeline trước.`);
    defModel = f.model;
  }
  fs.writeFileSync(defFile, JSON.stringify({ model: defModel }), { mode: 0o600 });
  return defModel;
}
/** Tóm tắt pipeline cho trang Tổng quan: các cột, mỗi bước là gì và dùng model nào. Không có prompt. */
export const summary = (f) => ({
  id: f.id, name: f.name, model: f.model, version: f.version, published: f.published, description: f.description, output: f.output, updatedAt: f.updatedAt,
  columns: f.columns.map((col) => col.map((st) => ({ id: st.id, name: st.name, type: st.type, model: st.type === 'llm' ? st.model || '' : null, classifier: st.classifier || null, when: st.when ? `${st.when.step} ${st.when.op} ${st.when.value}` : null }))),
});
