import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { config, DATA_DIR } from './config.js';

// Bộ phân loại PhoBERT đã fine-tune, mỗi model Thomas một bộ (bộ file fine-tune riêng).
// File nằm ở data/classifiers/<mã>/ (model.onnx int8, tokenizer/, labels.json, meta.json); service classifier/server.py chạy chúng.
// Platform lo cài (giải nén file .tgz do classifier/train.py tạo), xóa, và gọi phân loại.

const run = promisify(execFile);
export const DIR = path.join(DATA_DIR, 'classifiers');
export const ID_RE = /^[a-z][a-z0-9_-]{1,40}$/;
export const MAX_UPLOAD = 400 * 2 ** 20;

export class ClassifierError extends Error {
  constructor(message, status = 400, code = 'invalid_classifier') { super(message); this.status = status; this.code = code; }
}

const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };
const dirSize = (d) => { let n = 0; for (const e of fs.readdirSync(d, { withFileTypes: true })) n += e.isDirectory() ? dirSize(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).size; return n; };

async function svc(p, body, timeout = 15000, signal) {
  let r;
  try {
    r = await fetch(config.classifierUrl + p, { method: body ? 'POST' : 'GET', headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.any([AbortSignal.timeout(timeout), ...(signal ? [signal] : [])]) });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ClassifierError('Service PhoBERT chưa chạy trên server (thomas-classifier). Cài bằng: deploy-on-server.sh classifier', 503, 'classifier_down');
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new ClassifierError(j.error || `classifier ${r.status}`, r.status === 404 ? 404 : 502, r.status === 404 ? 'classifier_not_found' : 'classifier_error');
  return j;
}

/** Bộ phân loại có trên ổ đĩa (đọc thẳng thư mục, không cần service chạy) kèm trạng thái service. */
export async function list() {
  const items = fs.existsSync(DIR) ? fs.readdirSync(DIR).filter((n) => ID_RE.test(n) && fs.existsSync(path.join(DIR, n, 'model.onnx'))).map((id) => ({
    id, labels: readJson(path.join(DIR, id, 'labels.json'), []), meta: readJson(path.join(DIR, id, 'meta.json'), {}), sizeMB: +(dirSize(path.join(DIR, id)) / 2 ** 20).toFixed(1),
  })) : [];
  let service = { ok: false };
  try { const h = await svc('/health', null, 3000); service = { ok: true, version: h.version, threads: h.threads, loaded: (h.classifiers || []).filter((c) => c.loaded).map((c) => c.id) }; } catch (e) { service = { ok: false, error: e.message }; }
  return { service, classifiers: items };
}

export const labelsOf = (id) => (ID_RE.test(id) ? readJson(path.join(DIR, id, 'labels.json'), null) : null);

/** Phân loại một câu: {label, score, top:[{label,score}], ms}. */
export const classify = (id, text, signal) => svc('/classify', { id, text }, 15000, signal);

/** Cài bộ phân loại từ file .tgz (đã lưu tạm ở tgzPath). Ghi đè bộ cùng mã, nạp lại trong service. */
export async function install(id, tgzPath) {
  if (!ID_RE.test(id)) throw new ClassifierError('Mã bộ phân loại: chữ thường, số, - _, bắt đầu bằng chữ (vd homestay-intent)');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clf-'));
  try {
    const { stdout } = await run('tar', ['-tzf', tgzPath], { maxBuffer: 4 * 2 ** 20 });
    const names = stdout.split('\n').filter(Boolean);
    if (names.some((n) => n.startsWith('/') || n.split('/').includes('..'))) throw new ClassifierError('File nén có đường dẫn không an toàn');
    await run('tar', ['-xzf', tgzPath, '-C', tmp, '--no-same-owner']);
    const root = fs.existsSync(path.join(tmp, 'model.onnx')) ? tmp : path.join(tmp, fs.readdirSync(tmp)[0] || '');
    for (const f of ['model.onnx', 'labels.json', 'tokenizer']) if (!fs.existsSync(path.join(root, f))) throw new ClassifierError(`File nén thiếu ${f}. Dùng file .tgz do classifier/train.py tạo.`);
    const labels = readJson(path.join(root, 'labels.json'), null);
    if (!Array.isArray(labels) || !labels.length || !labels.every((l) => typeof l === 'string')) throw new ClassifierError('labels.json phải là danh sách nhãn');
    fs.mkdirSync(DIR, { recursive: true });
    const dst = path.join(DIR, id), old = dst + '.old';
    fs.rmSync(old, { recursive: true, force: true });
    if (fs.existsSync(dst)) fs.renameSync(dst, old);
    fs.cpSync(root, dst, { recursive: true });
    fs.rmSync(old, { recursive: true, force: true });
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  await svc('/reload', { id }, 5000).catch(() => {}); // service chưa chạy thì lần gọi đầu tự nạp
  return (await list()).classifiers.find((c) => c.id === id);
}

export async function remove(id) {
  if (!ID_RE.test(id) || !fs.existsSync(path.join(DIR, id))) throw new ClassifierError('Không có bộ phân loại này', 404, 'classifier_not_found');
  fs.rmSync(path.join(DIR, id), { recursive: true, force: true });
  await svc('/reload', { id }, 5000).catch(() => {});
  return { deleted: id };
}
