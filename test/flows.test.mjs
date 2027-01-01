import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'flows-unit-'));
const F = await import('../lib/flows.js');

// ---------- bộ máy pipeline (không cần Ollama) ----------
const fake = (answers, delay = 30) => {
  const calls = [];
  return { calls, chat: async (step, messages) => { calls.push({ id: step.id, at: Date.now(), messages }); await new Promise((r) => setTimeout(r, delay)); const a = answers[step.id]; return { text: typeof a === 'function' ? a(messages) : a ?? '', usage: { prompt_tokens: 10, completion_tokens: 2 }, timing: { decodeMs: 100, queueMs: 0 } }; } };
};
const step = (id, o = {}) => ({ id, type: 'llm', prompt: '{{input}}', ...o });

test('FLOW-01 cột chạy song song, cột sau đợi cột trước và nhận kết quả qua {{id}}', async () => {
  const flow = F.normalize({ columns: [[step('a'), step('b')], [step('c', { prompt: 'A={{a}} B={{b}} Q={{input}}' })]] });
  const f = fake({ a: 'dat_phong', b: 'hoi_gia', c: (m) => m.at(-1).content });
  const r = await F.run(flow, 'cho a đặt phòng', { chat: f.chat });
  const at = Object.fromEntries(f.calls.map((c) => [c.id, c.at]));
  assert.ok(Math.abs(at.a - at.b) < 20, 'a và b cùng chạy');
  assert.ok(at.c - at.a >= 25, 'c chạy sau khi cột 1 xong');
  assert.equal(r.output, 'A=dat_phong B=hoi_gia Q=cho a đặt phòng');
  assert.equal(r.outputStep, 'c');
  assert.equal(r.results.a.decodeTps, 20);
});

test('FLOW-02 điều kiện rẽ nhánh: không phân biệt dấu, hoa thường; nhiều chữ cách bằng dấu phẩy; bước bị bỏ qua ra rỗng', async () => {
  const flow = F.normalize({ columns: [
    [step('loai')],
    [step('tra_loi', { when: { step: 'loai', op: 'not_contains', value: 'chao_hoi, tạm biệt' } }), step('chao', { when: { step: 'loai', op: 'equals', value: 'CHAO_HOI' } })],
  ] });
  const r1 = await F.run(flow, 'chào e', { chat: fake({ loai: ' Chao_hoi.', tra_loi: 'x', chao: 'Dạ em chào anh' }).chat });
  assert.equal(r1.results.tra_loi.status, 'skipped'); assert.equal(r1.results.chao.status, 'done'); assert.equal(r1.output, 'Dạ em chào anh');
  const r2 = await F.run(flow, 'giá?', { chat: fake({ loai: 'hoi_gia', tra_loi: 'Dạ giá…', chao: 'x' }).chat });
  assert.equal(r2.results.chao.status, 'skipped'); assert.equal(r2.output, 'Dạ giá…');
});

test('FLOW-03 bỏ phiếu: quá nửa giống nhau thì lấy; hòa hoặc lỗi thì KHONG_THONG_NHAT để rẽ sang model lớn', async () => {
  assert.deepEqual(F.vote(['dat_phong', 'Dat_phong.', 'hoi_gia']).text, 'dat_phong');
  assert.equal(F.vote(['a', 'b']).text, F.NO_AGREEMENT);
  assert.equal(F.vote(['a', '', 'a']).agreed, true, 'bước lỗi (rỗng) không tính phiếu');
  const flow = F.normalize(F.PRESETS.find((p) => p.preset === 'vote-3'));
  const r = await F.run(flow, 'phòng bãi dứa bao nhiêu', { chat: fake({ p1: 'hoi_gia', p2: 'dat_phong', p3: 'huy_don', tra_loi: 'x', hoi_lon: 'Dạ model lớn trả lời' }).chat });
  assert.equal(r.results.chot.text, F.NO_AGREEMENT);
  assert.equal(r.results.tra_loi.status, 'skipped');
  assert.equal(r.output, 'Dạ model lớn trả lời');
});

test('FLOW-04 một bước lỗi không làm hỏng cả pipeline; lỗi hiện trên bước đó', async () => {
  const flow = F.normalize({ columns: [[step('a'), step('b')], [step('c', { prompt: '{{a}}|{{b}}' })]] });
  const chat = async (s, m) => { if (s.id === 'a') throw new Error('Model chưa được tải'); return { text: m.at(-1).content }; };
  const r = await F.run(flow, 'x', { chat });
  assert.equal(r.results.a.status, 'error'); assert.match(r.results.a.error, /chưa được tải/);
  assert.equal(r.output, '|x', 'bước lỗi ra rỗng, bước còn lại vẫn chạy');
});

test('FLOW-05 kiểm tra pipeline: báo rõ mã trùng, tham chiếu bước chưa có, bước cùng cột, bỏ phiếu thiếu', () => {
  const bad = (f, re) => assert.throws(() => F.normalize(f), (e) => e instanceof F.FlowError && re.test(e.message));
  bad({ columns: [] }, /ít nhất một cột/);
  bad({ columns: [[step('a'), step('a')]] }, /trùng/);
  bad({ columns: [[step('a'), step('b', { prompt: '{{a}}' })]] }, /chưa có bước đó ở cột trước/);
  bad({ columns: [[step('a')], [{ id: 'v', type: 'vote', from: ['a'] }]] }, /ít nhất 2/);
  bad({ columns: [[step('A b')]] }, /không hợp lệ/);
  bad({ columns: [[step('a', { model: 'gpt-4' })]] }, /anthropic/);
  for (const p of F.PRESETS) assert.ok(F.normalize(p).columns.length >= 2, 'mẫu có sẵn hợp lệ: ' + p.name);
  assert.throws(() => F.checkInputs(Array(21).fill('x')), /20/);
});

// ---------- qua server thật, Ollama giả ----------
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ADMIN = 'adm_flow_token';
const seen = { chat: [], deleted: [], unloaded: [] };
const models = [{ name: 'qwen3:0.6b', size: 5e8, details: {} }, { name: 'gemma3:270m', size: 3e8, details: {} }, { name: 'qwen3-embedding:0.6b', size: 6e8, details: {} }];
const mock = http.createServer(async (req, res) => {
  const parts = []; for await (const c of req) parts.push(c);
  const body = parts.length ? JSON.parse(Buffer.concat(parts).toString()) : {};
  if (req.url === '/api/tags') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ models })); }
  if (req.url === '/api/ps') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ models: [{ name: 'gemma3:270m', size: 3e8, size_vram: 0 }] })); }
  if (req.url === '/api/delete') { seen.deleted.push(body.model); const i = models.findIndex((m) => m.name === body.model); if (i < 0) { res.writeHead(404); return res.end('{}'); } models.splice(i, 1); res.writeHead(200); return res.end(); }
  if (req.url === '/api/generate' || req.url === '/api/embed') { seen.unloaded.push([req.url, body.model, body.keep_alive]); res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{}'); }
  if (req.url === '/api/chat') {
    seen.chat.push(body);
    if (!models.some((m) => m.name === body.model)) { res.writeHead(404); return res.end('{"error":"model not found"}'); }
    const text = /GIA450/.test(body.messages.at(-1)?.content || '') ? 'Dạ phòng giá 450k/đêm ạ' : body.model === 'gemma3:270m' || /^Phân loại/.test(body.messages[0]?.content || '') ? 'dat_phong' : 'Dạ em kiểm tra phòng cho anh ạ';
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    res.write(JSON.stringify({ message: { content: text } }) + '\n');
    return res.end(JSON.stringify({ done: true, prompt_eval_count: 40, eval_count: 5, prompt_eval_duration: 2e8, eval_duration: 5e8, load_duration: 1e6 }) + '\n');
  }
  res.writeHead(404); res.end('{}');
});
// service PhoBERT giả: câu có chữ "giá" → hoi_gia (chắc), còn lại → khac (không chắc)
const clfSeen = [];
const clfMock = http.createServer(async (req, res) => {
  const parts = []; for await (const c of req) parts.push(c);
  const b = parts.length ? JSON.parse(Buffer.concat(parts).toString()) : {};
  res.setHeader('content-type', 'application/json');
  if (req.url === '/health') return res.end(JSON.stringify({ ok: true, version: 'test', threads: 1, classifiers: [] }));
  if (req.url === '/reload') { clfSeen.push(['reload', b.id]); return res.end('{"ok":true}'); }
  if (req.url === '/classify') {
    clfSeen.push(['classify', b.id, b.text]);
    if (b.id === 'khong-co') { res.statusCode = 404; return res.end(JSON.stringify({ error: 'không có bộ phân loại khong-co' })); }
    const hit = /giá/.test(b.text);
    return res.end(JSON.stringify({ label: hit ? 'hoi_gia' : 'khac', score: hit ? 0.93 : 0.41, top: [{ label: hit ? 'hoi_gia' : 'khac', score: hit ? 0.93 : 0.41 }], ms: 12 }));
  }
  res.statusCode = 404; res.end('{}');
});
let proc, base, dataDir;
const call = async (method, p, body) => { const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ADMIN }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, json: await r.json().catch(() => ({})) }; };
before(async () => {
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  await new Promise((r) => clfMock.listen(0, '127.0.0.1', r));
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'thomas-flows-'));
  const port = 30000 + Math.floor(Math.random() * 20000);
  base = `http://127.0.0.1:${port}`;
  proc = spawn('node', ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, ADMIN_TOKEN: ADMIN, OLLAMA_URL: `http://127.0.0.1:${mock.address().port}`, MODEL: 'qwen3:0.6b', LLM_BACKEND: 'ollama', ANTHROPIC_API_KEY: '', CLASSIFIER_URL: `http://127.0.0.1:${clfMock.address().port}` }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(base + '/api/health')).ok) return; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  throw new Error('server không lên');
});
after(async () => {
  if (proc && proc.exitCode === null) { const done = new Promise((r) => proc.once('exit', r)); proc.kill(); await done; }
  mock.close(); clfMock.close();
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
});

test('FLOW-06 chạy pipeline qua API: mỗi bước gọi đúng model, trả sự kiện từng bước, Monitor ghi key "pipeline"', async () => {
  const flow = { name: 'thử', columns: [[{ id: 'loai', type: 'llm', model: 'ollama:gemma3:270m', system: 'Phân loại', prompt: '{{input}}', maxTokens: 8 }], [{ id: 'tra_loi', type: 'llm', model: '', prompt: 'Khách muốn {{loai}}: {{input}}', when: { step: 'loai', op: 'contains', value: 'dat_phong' } }]] };
  const r = await fetch(base + '/api/admin/flows/run', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ADMIN }, body: JSON.stringify({ flow, inputs: ['cho a đặt phòng tối mai'] }) });
  assert.equal(r.status, 200);
  const ev = (await r.text()).split('\n\n').filter(Boolean).map((l) => JSON.parse(l.replace(/^data: /, '')));
  const done = ev.filter((e) => e.type === 'done');
  assert.deepEqual(done.map((e) => e.id), ['loai', 'tra_loi']);
  assert.equal(done[0].model, 'ollama:gemma3:270m'); assert.equal(done[1].model, 'ollama:qwen3:0.6b', 'bỏ trống = model đang trả lời khách');
  assert.equal(done[0].decodeTps, 10); assert.equal(done[0].prefillMs, 200);
  assert.equal(seen.chat.at(-1).messages.at(-1).content, 'Khách muốn dat_phong: cho a đặt phòng tối mai');
  assert.equal(ev.find((e) => e.type === 'result').output, 'Dạ em kiểm tra phòng cho anh ạ');
  const ex = await (await fetch(base + '/api/admin/export?range=1h&key=pipeline', { headers: { authorization: 'Bearer ' + ADMIN } })).json();
  assert.deepEqual(ex.requests.filter((x) => x.stage === 'step').map((x) => x.step), ['loai', 'tra_loi'], 'mỗi bước một dòng step');
  assert.equal((await call('GET', '/api/admin/monitor?range=1h&key=pipeline')).json.total.requests, 0, 'chạy thử không tính là request của khách');
});

test('FLOW-07 model chưa tải: báo lỗi trên bước đó, chỉ chỗ tải; Anthropic không có key thì chặn trước', async () => {
  const r = await fetch(base + '/api/admin/flows/run', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ADMIN }, body: JSON.stringify({ flow: { columns: [[{ id: 'a', type: 'llm', model: 'ollama:khong-co:1b' }]] }, input: 'x' }) });
  const err = (await r.text()).split('\n\n').filter(Boolean).map((l) => JSON.parse(l.slice(6))).find((e) => e.type === 'error');
  assert.match(err.error, /khong-co:1b chưa có trên server/);
  const a = await call('POST', '/api/admin/flows/run', { flow: { columns: [[{ id: 'a', type: 'llm', model: 'anthropic' }]] }, input: 'x' });
  assert.equal(a.status, 400); assert.equal(a.json.error.code, 'anthropic_no_key');
  assert.equal((await call('POST', '/api/admin/flows/run', { flow: { columns: [[{ id: 'a', type: 'llm', prompt: '{{zz}}' }]] }, input: 'x' })).status, 400);
});

test('FLOW-08 lưu, sửa, xóa pipeline; cần admin', async () => {
  assert.equal((await fetch(base + '/api/admin/flows')).status, 401);
  const s = await call('PUT', '/api/admin/flows', { name: 'Của anh', columns: [[{ id: 'a', type: 'llm' }]] });
  assert.equal(s.status, 200); assert.ok(s.json.id);
  const u = await call('PUT', '/api/admin/flows', { ...s.json, name: 'Đổi tên' });
  assert.equal(u.json.id, s.json.id);
  const l = await call('GET', '/api/admin/flows');
  assert.deepEqual(l.json.flows.map((f) => f.name), ['Đổi tên']); assert.ok(l.json.presets.length >= 2);
  assert.equal((await call('DELETE', '/api/admin/flows/' + s.json.id)).status, 200);
  assert.equal((await call('GET', '/api/admin/flows')).json.flows.length, 0);
});

test('FLOW-09 Monitor quản lý model: liệt kê kèm RAM; không xóa model đang trả lời khách và model vector; xóa, gỡ RAM được model khác', async () => {
  const l = await call('GET', '/api/admin/models');
  assert.equal(l.status, 200); assert.ok(l.json.mem.totalGb > 0); assert.equal(l.json.embedModel, 'qwen3-embedding:0.6b');
  assert.ok(l.json.models.find((m) => m.name === 'gemma3:270m').loaded);
  assert.equal((await call('POST', '/api/admin/models/delete', { model: 'qwen3:0.6b' })).json.error.code, 'model_in_use');
  assert.equal((await call('POST', '/api/admin/models/delete', { model: 'qwen3-embedding:0.6b' })).json.error.code, 'model_in_use');
  assert.equal((await call('POST', '/api/admin/models/delete', { model: 'a b; rm' })).status, 400);
  assert.equal((await call('POST', '/api/admin/models/unload', { model: 'gemma3:270m' })).status, 200);
  assert.deepEqual(seen.unloaded.at(-1), ['/api/generate', 'gemma3:270m', 0]);
  await call('POST', '/api/admin/models/unload', { model: 'qwen3-embedding:0.6b' });
  assert.equal(seen.unloaded.at(-1)[0], '/api/embed', 'model vector gỡ qua /api/embed');
  assert.equal((await call('POST', '/api/admin/models/delete', { model: 'gemma3:270m' })).status, 200);
  assert.deepEqual(seen.deleted, ['gemma3:270m']);
  assert.equal((await call('POST', '/api/admin/models/delete', { model: 'gemma3:270m' })).status, 404);
});

test('FLOW-10 pipeline xuất bản thành model: khách gọi bằng tên qua API, nhận lõi Thomas + hướng dẫn + lịch sử, không lộ model nền; Monitor đếm theo model và từng bước', async () => {
  const bad = await call('PUT', '/api/admin/flows', { name: 'x', model: 'thomas-homestay', published: true, columns: [[{ id: 'a', type: 'llm', context: 'chat' }]] });
  assert.equal(bad.status, 400); assert.match(bad.json.error.message, /đã có/);
  const noCtx = await call('PUT', '/api/admin/flows', { name: 'x', model: 'thomas-x-v1', published: true, columns: [[{ id: 'a', type: 'llm' }]] });
  assert.match(noCtx.json.error.message, /gửi kèm hội thoại/);
  const saved = await call('PUT', '/api/admin/flows', {
    name: 'Homestay v2', model: 'thomas-test-v2', published: true, description: 'Thử', rules: 'Không đoán giá.', output: 'tra_loi',
    columns: [[{ id: 'loai', type: 'llm', model: 'ollama:qwen3:0.6b', system: 'Phân loại', maxTokens: 8 }], [{ id: 'tra_loi', type: 'llm', model: '', context: 'chat', prompt: '{{input}} (ý định: {{loai}})' }]],
  });
  assert.equal(saved.status, 200); assert.equal(saved.json.version, 1);
  const key = (await call('POST', '/api/admin/keys', { name: 'khach-mua' })).json.key;
  const kid = (await call('GET', '/api/admin/keys')).json.keys.find((x) => x.name === 'khach-mua').id;
  const auth = { 'content-type': 'application/json', authorization: 'Bearer ' + key };
  const models = await (await fetch(base + '/v1/models', { headers: auth })).json();
  assert.ok(models.data.some((m) => m.id === 'thomas-test-v2' && m.version === 1));
  const messages = [{ role: 'system', content: 'Xưng em, gọi anh/chị.' }, { role: 'user', content: 'chào' }, { role: 'assistant', content: 'Dạ em chào anh' }, { role: 'user', content: 'cho a đặt phòng' }];
  const r = await fetch(base + '/v1/chat/completions', { method: 'POST', headers: auth, body: JSON.stringify({ model: 'thomas-test-v2', messages }) });
  assert.equal(r.status, 200);
  const txt = await r.text(), j = JSON.parse(txt);
  assert.equal(j.model, 'thomas-test-v2'); assert.equal(j.choices[0].message.content, 'Dạ em kiểm tra phòng cho anh ạ');
  assert.deepEqual(Object.keys(j.thomas.steps), ['loai', 'tra_loi']); assert.equal(j.usage.prompt_tokens, 80);
  assert.doesNotMatch(txt, /gemma|qwen|ollama/i, 'không lộ model nền cho khách');
  assert.equal(seen.chat.at(-2).model, 'qwen3:0.6b');
  const sent = seen.chat.at(-1).messages;
  assert.match(sent[0].content, /QUY TẮC CỦA THOMAS[\s\S]*không phải người thật[\s\S]*Không đoán giá\.[\s\S]*HƯỚNG DẪN CỦA DOANH NGHIỆP ===\nXưng em/);
  assert.deepEqual(sent.slice(1, 3).map((m) => m.role + ':' + m.content), ['user:chào', 'assistant:Dạ em chào anh']);
  assert.equal(sent.at(-1).content, 'cho a đặt phòng (ý định: dat_phong)');
  // stream: chữ của bước kết quả chảy ra, kết thúc bằng [DONE]
  const sr = await fetch(base + '/v1/chat/completions', { method: 'POST', headers: auth, body: JSON.stringify({ model: 'thomas-test-v2', messages, stream: true }) });
  const body = await sr.text();
  assert.match(body, /"content":"Dạ em kiểm tra phòng cho anh ạ"/); assert.match(body, /\[DONE\]/); assert.doesNotMatch(body, /dat_phong"/, 'không stream chữ của bước phân loại');
  const mon = (await call('GET', '/api/admin/monitor?range=1h&key=' + kid)).json;
  assert.equal(mon.total.requests, 2, 'mỗi lượt khách gọi là 1 request, các bước không tính thêm');
  const m = mon.models.find((x) => x.model === 'thomas-test-v2');
  assert.equal(m.requests, 2); assert.deepEqual(m.steps.map((x) => [x.step, x.runs]).sort(), [['loai', 2], ['tra_loi', 2]]);
  assert.deepEqual(m.steps.find((x) => x.step === 'loai').models, ['ollama:qwen3:0.6b']);
  // gỡ xuất bản: tên thomas-… không còn thì báo 404 như model không có
  await call('PUT', '/api/admin/flows', { ...saved.json, published: false });
  const gone = await fetch(base + '/v1/chat/completions', { method: 'POST', headers: auth, body: JSON.stringify({ model: 'thomas-test-v2', messages }) });
  assert.equal(gone.status, 404);
});

test('FLOW-11 bước phân loại PhoBERT trong bộ máy: ra nhãn, dưới ngưỡng thì khong_chac để rẽ nhánh', async () => {
  const flow = F.normalize({ columns: [[{ id: 'loai', type: 'classify', classifier: 'homestay-intent', minScore: 0.6 }], [step('lon', { when: { step: 'loai', op: 'equals', value: F.UNSURE } })]] });
  const classify = async (s, text) => ({ label: /giá/.test(text) ? 'hoi_gia' : 'dat_phong', score: /giá/.test(text) ? 0.9 : 0.3, top: [], ms: 5 });
  const a = await F.run(flow, 'giá phòng', { chat: fake({ lon: 'model lớn' }).chat, classify });
  assert.equal(a.results.loai.text, 'hoi_gia'); assert.equal(a.results.loai.model, 'phobert:homestay-intent'); assert.equal(a.results.lon.status, 'skipped');
  const b = await F.run(flow, 'ê e', { chat: fake({ lon: 'model lớn' }).chat, classify });
  assert.equal(b.results.loai.text, F.UNSURE); assert.equal(b.output, 'model lớn');
  assert.throws(() => F.normalize({ columns: [[{ id: 'x', type: 'classify' }]] }), /chọn bộ phân loại/);
});

test('FLOW-14 mẫu mặc định Thomas homestay (PhoBERT): trả lời / chuyển nhân viên / hỏi lại, mỗi câu chỉ gọi một LLM', async () => {
  const p = F.PRESETS[0];
  assert.equal(p.preset, 'phobert-homestay');
  const flow = F.normalize(p);
  const answers = { tra_loi: 'trả lời', chuyen_nguoi: 'báo nhân viên', hoi_lai: 'hỏi lại' };
  const classify = async (s, text) => ({ label: text.includes('quản lý') ? 'gap_nguoi' : 'hoi_gia', score: text.includes('ê') ? 0.2 : 0.9, top: [], ms: 5 });
  for (const [text, out] of [['giá phòng', 'trả lời'], ['cho gặp quản lý', 'báo nhân viên'], ['ê', 'hỏi lại']]) {
    const f = fake(answers, 1);
    const r = await F.run(flow, text, { chat: f.chat, classify });
    assert.equal(r.output, out, text);
    assert.equal(f.calls.length, 1, 'chỉ một nhánh LLM chạy: ' + text);
  }
});

test('FLOW-15 mọi nhánh trả lời bị bỏ qua: không trả nhãn PhoBERT cho khách, ra rỗng để API báo lỗi', async () => {
  const flow = F.normalize({ columns: [[{ id: 'loai', type: 'classify', classifier: 'homestay-intent' }], [step('tl', { when: { step: 'loai', op: 'equals', value: 'hoi_gia' } })]], output: 'tl' });
  const r = await F.run(flow, 'ngày mai', { chat: fake({ tl: 'x' }, 1).chat, classify: async () => ({ label: 'hoi_ngay', score: 0.9, top: [], ms: 1 }) });
  assert.equal(r.output, '');
  assert.equal(r.outputStep, null);
});

const makeTgz = async (files) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'tgz-'));
  for (const [n, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, n)), { recursive: true }); fs.writeFileSync(path.join(d, n), c); }
  const out = d + '.tgz';
  await new Promise((r, j) => spawn('tar', ['-czf', out, '-C', d, '.']).on('exit', (c) => (c ? j(new Error('tar')) : r())));
  return fs.readFileSync(out);
};
const upload = (id, buf) => fetch(base + '/api/admin/classifiers/' + id, { method: 'PUT', headers: { authorization: 'Bearer ' + ADMIN }, body: buf });

test('FLOW-12 bộ phân loại PhoBERT qua Platform: tải .tgz lên, thử câu, chạy trong pipeline và model bán, không xóa được khi đang bán', async () => {
  const good = await makeTgz({ 'model.onnx': 'x', 'labels.json': JSON.stringify(['hoi_gia', 'khac']), 'tokenizer/vocab.txt': 'a', 'meta.json': JSON.stringify({ base: 'vinai/phobert-base', eval: { acc_all: 0.8, gold_n: 227 } }) });
  const up = await upload('homestay-intent', good);
  assert.equal(up.status, 200); assert.deepEqual((await up.json()).labels, ['hoi_gia', 'khac']);
  assert.deepEqual(clfSeen.at(-1), ['reload', 'homestay-intent'], 'báo service nạp lại');
  const bad = await upload('hong', await makeTgz({ 'model.onnx': 'x' }));
  assert.equal(bad.status, 400); assert.match((await bad.json()).error.message, /thiếu labels.json/);
  assert.equal((await upload('Sai Ma', good)).status, 404, 'mã sai dạng không khớp đường dẫn');
  const l = await call('GET', '/api/admin/classifiers');
  assert.equal(l.json.service.ok, true); assert.equal(l.json.classifiers[0].meta.eval.acc_all, 0.8);
  const t = await call('POST', '/api/admin/classifiers/homestay-intent/test', { text: 'giá phòng bao nhiêu' });
  assert.equal(t.json.label, 'hoi_gia');
  // model bán dùng bước PhoBERT: phân loại rồi mới trả lời
  const noInstalled = await call('PUT', '/api/admin/flows', { name: 'y', model: 'thomas-clf-x', published: true, columns: [[{ id: 'loai', type: 'classify', classifier: 'chua-cai' }], [{ id: 'tl', type: 'llm', context: 'chat' }]] });
  assert.equal(noInstalled.status, 400); assert.match(noInstalled.json.error.message, /chưa cài/);
  const f = await call('PUT', '/api/admin/flows', { name: 'PhoBERT homestay', model: 'thomas-clf-v1', published: true, output: 'tl', columns: [[{ id: 'loai', type: 'classify', classifier: 'homestay-intent', minScore: 0.6 }], [{ id: 'tl', type: 'llm', context: 'chat', prompt: '{{input}} [{{loai}}]' }]] });
  assert.equal(f.status, 200);
  const key = (await call('POST', '/api/admin/keys', { name: 'khach-clf' })).json.key;
  const r = await (await fetch(base + '/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key }, body: JSON.stringify({ model: 'thomas-clf-v1', messages: [{ role: 'user', content: 'giá phòng bao nhiêu' }] }) })).json();
  assert.equal(r.thomas.steps.loai.status, 'done'); assert.equal(seen.chat.at(-1).messages.at(-1).content, 'giá phòng bao nhiêu [hoi_gia]');
  await fetch(base + '/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key }, body: JSON.stringify({ model: 'thomas-clf-v1', messages: [{ role: 'user', content: 'ê e' }] }) });
  assert.equal(seen.chat.at(-1).messages.at(-1).content, 'ê e [khong_chac]', 'điểm 0.41 < ngưỡng 0.6');
  const kid = (await call('GET', '/api/admin/keys')).json.keys.find((x) => x.name === 'khach-clf').id;
  const m = (await call('GET', '/api/admin/monitor?range=1h&key=' + kid)).json.models.find((x) => x.model === 'thomas-clf-v1');
  assert.deepEqual(m.steps.find((x) => x.step === 'loai').models, ['phobert:homestay-intent']);
  assert.equal((await call('DELETE', '/api/admin/classifiers/homestay-intent')).status, 409, 'đang dùng trong model bán');
  await call('PUT', '/api/admin/flows', { ...f.json, published: false });
  assert.equal((await call('DELETE', '/api/admin/classifiers/homestay-intent')).status, 200);
  assert.equal((await call('GET', '/api/admin/classifiers')).json.classifiers.length, 0);
});

test('FLOW-13 rẽ nhánh: bước kết quả cuối bị bỏ qua thì lấy bước đã chạy của nhánh kia, không báo lỗi', async () => {
  const flow = F.normalize({ output: 'tl', columns: [[step('loai')], [step('tl', { when: { step: 'loai', op: 'not_equals', value: 'khac' } }), step('chao', { when: { step: 'loai', op: 'equals', value: 'khac' } })]] });
  const r = await F.run(flow, 'chào em', { chat: fake({ loai: 'khac', tl: 'x', chao: 'Dạ em chào anh' }).chat });
  assert.equal(r.outputStep, 'chao'); assert.equal(r.output, 'Dạ em chào anh');
  const r2 = await F.run(flow, 'giá?', { chat: fake({ loai: 'hoi_gia', tl: 'Dạ giá…', chao: 'x' }).chat });
  assert.equal(r2.outputStep, 'tl');
});

test('FLOW-16 chuẩn tích hợp: model gán theo key chỉ áp cho lời gọi trả lời khách (x-thomas-purpose: nlu đi thẳng model nền); GET /v1/model cho khách biết model, người quản lý, các bước', async () => {
  const f = await call('PUT', '/api/admin/flows', { name: 'Dong bo', model: 'thomas-sync-v1', published: true, output: 'tl',
    columns: [[{ id: 'loai', type: 'llm', model: 'ollama:qwen3:0.6b', maxTokens: 8 }], [{ id: 'tl', type: 'llm', context: 'chat', prompt: '{{input}} ({{loai}})' }]] });
  assert.equal(f.status, 200);
  const key = (await call('POST', '/api/admin/keys', { name: 'khach-sync' })).json.key;
  const kid = (await call('GET', '/api/admin/keys')).json.keys.find((x) => x.name === 'khach-sync').id;
  const auth = { 'content-type': 'application/json', authorization: 'Bearer ' + key };
  assert.equal((await fetch(base + '/v1/model')).status, 401);
  let info = await (await fetch(base + '/v1/model', { headers: auth })).json();
  assert.equal(info.assigned, null); assert.ok(info.options.some((o) => o.model === 'thomas-sync-v1'));
  assert.equal((await call('PUT', `/api/admin/keys/${kid}/model`, { model: 'thomas-sync-v1' })).status, 200);
  const res = await fetch(base + '/v1/model', { headers: auth }); const txt = await res.text(); info = JSON.parse(txt);
  assert.equal(info.reply.model, 'thomas-sync-v1'); assert.equal(info.reply.managedBy, 'key'); assert.equal(info.assignedLive, true);
  assert.deepEqual(info.reply.steps.map((s) => s.id + ':' + s.type), ['loai:llm', 'tl:llm']);
  assert.doesNotMatch(txt, /qwen|ollama|gemma/i, 'không lộ model nền');
  const messages = [{ role: 'system', content: 'Trả JSON' }, { role: 'user', content: 'giá phòng?' }];
  const reply = await (await fetch(base + '/v1/chat/completions', { method: 'POST', headers: auth, body: JSON.stringify({ model: 'qwen3:0.6b', messages }) })).json();
  assert.equal(reply.model, 'thomas-sync-v1', 'không ghi mục đích: coi là trả lời khách, chạy model gán theo key');
  const nlu = await (await fetch(base + '/v1/chat/completions', { method: 'POST', headers: { ...auth, 'x-thomas-purpose': 'nlu' }, body: JSON.stringify({ model: 'qwen3:0.6b', messages }) })).json();
  assert.notEqual(nlu.model, 'thomas-sync-v1', 'lời gọi phụ không bị ép qua pipeline');
  assert.equal(nlu.thomas?.steps, undefined);
  await call('PUT', `/api/admin/keys/${kid}/model`, { model: null });
  await call('PUT', '/api/admin/flows', { ...f.json, published: false });
});

test('FLOW-17 chọn model tường minh: ghi tên model thường thì chạy đúng model đó, chỉ request không ghi model mới vào model mặc định; lọc số tiền ghi Monitor, chế độ chặn thì thay câu', async () => {
  const f = await call('PUT', '/api/admin/flows', { name: 'Gia', model: 'thomas-gia-v1', published: true, output: 'tl',
    columns: [[{ id: 'tl', type: 'llm', context: 'chat', prompt: 'GIA450 {{input}}' }]] });
  assert.equal(f.status, 200);
  assert.equal((await call('PUT', '/api/admin/default-model', { model: 'thomas-gia-v1' })).status, 200);
  const key = (await call('POST', '/api/admin/keys', { name: 'khach-gia' })).json.key;
  const kid = (await call('GET', '/api/admin/keys')).json.keys.find((x) => x.name === 'khach-gia').id;
  const auth = { 'content-type': 'application/json', authorization: 'Bearer ' + key };
  const ask = async (body, h = {}) => (await fetch(base + '/v1/chat/completions', { method: 'POST', headers: { ...auth, ...h }, body: JSON.stringify(body) })).json();
  const msgs = [{ role: 'system', content: 'Phòng 550.000đ/đêm.' }, { role: 'user', content: 'giá bao nhiêu' }];
  assert.notEqual((await ask({ model: 'qwen3:0.6b', messages: msgs })).model, 'thomas-gia-v1', 'ghi model nền thì chạy model nền');
  const def = await ask({ messages: msgs });
  assert.equal(def.model, 'thomas-gia-v1', 'không ghi model thì vào model mặc định');
  assert.equal(def.thomas.money_guard.flagged, 1, 'mock trả 450k, dữ liệu chỉ có 550k');
  assert.match(def.choices[0].message.content, /450/, 'chế độ cảnh báo vẫn gửi nguyên câu');
  assert.equal((await call('PUT', '/api/admin/money-guard', { mode: 'block' })).json.mode, 'block');
  const blocked = await ask({ messages: msgs });
  assert.match(blocked.choices[0].message.content, /chưa có thông tin xác nhận/);
  const ok = await ask({ messages: [{ role: 'system', content: 'Phòng 450k/đêm.' }, { role: 'user', content: 'giá bao nhiêu' }] });
  assert.match(ok.choices[0].message.content, /450/, 'số có trong dữ liệu thì cho qua');
  const det = (await call('GET', `/api/admin/tenants/${kid}/summary?range=1h`)).json;
  assert.equal(det.totals.moneyFlagged, 2); assert.equal(det.totals.moneyBlocked, 1);
  assert.equal((await call('PUT', '/api/admin/money-guard', { mode: 'x' })).status, 400);
  await call('PUT', '/api/admin/money-guard', { mode: 'warn' });
  await call('PUT', '/api/admin/default-model', { model: null });
  await call('PUT', '/api/admin/flows', { ...f.json, published: false });
});
