"""Thomas classifier: chạy các bộ phân loại PhoBERT đã fine-tune (ONNX nén int8) cho Platform.

Mỗi bộ phân loại là một thư mục trong CLASSIFIER_DIR (mặc định data/classifiers của Platform):
    <mã>/model.onnx      model đã fine-tune, nén int8
    <mã>/tokenizer/      bộ tách token PhoBERT (save_pretrained)
    <mã>/labels.json     danh sách nhãn theo thứ tự đầu ra
    <mã>/meta.json       thông tin lúc train: model gốc, dữ liệu, điểm trên bộ chấm
Chỉ nghe ở 127.0.0.1. Platform gọi:
    GET  /health                      → danh sách bộ phân loại
    POST /classify {id, text}         → {label, score, top, ms}
    POST /reload   {id?}              → nạp lại sau khi Platform cài bộ mới
Nạp lười: bộ nào được gọi lần đầu mới nạp vào RAM, rồi giữ lại.
"""
import json, os, re, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np
import onnxruntime as ort
from pyvi import ViTokenizer
from transformers import AutoTokenizer

VERSION = '1.0.0'
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIR = os.environ.get('CLASSIFIER_DIR') or os.path.join(ROOT, 'data', 'classifiers')
PORT = int(os.environ.get('CLASSIFIER_PORT', '3100'))
HOST = os.environ.get('CLASSIFIER_HOST', '127.0.0.1')
THREADS = int(os.environ.get('CLASSIFIER_THREADS', '1'))  # máy chủ 2 nhân: chừa CPU cho Ollama
MAX_LEN = 64
ID_RE = re.compile(r'^[a-z][a-z0-9_-]{1,40}$')

_cache, _lock = {}, threading.Lock()


def _read(path, default=None):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def listing():
    out = []
    if os.path.isdir(DIR):
        for name in sorted(os.listdir(DIR)):
            d = os.path.join(DIR, name)
            if ID_RE.match(name) and os.path.isfile(os.path.join(d, 'model.onnx')):
                out.append({'id': name, 'labels': _read(os.path.join(d, 'labels.json'), []), 'meta': _read(os.path.join(d, 'meta.json'), {}), 'loaded': name in _cache})
    return out


def load(cid):
    if not ID_RE.match(cid or ''):
        raise KeyError('mã bộ phân loại không hợp lệ')
    with _lock:
        if cid in _cache:
            return _cache[cid]
        d = os.path.join(DIR, cid)
        if not os.path.isfile(os.path.join(d, 'model.onnx')):
            raise KeyError(f'không có bộ phân loại {cid}')
        so = ort.SessionOptions()
        so.intra_op_num_threads = THREADS
        so.inter_op_num_threads = 1
        t0 = time.time()
        sess = ort.InferenceSession(os.path.join(d, 'model.onnx'), so, providers=['CPUExecutionProvider'])
        tok = AutoTokenizer.from_pretrained(os.path.join(d, 'tokenizer'))
        labels = _read(os.path.join(d, 'labels.json'), [])
        names = [i.name for i in sess.get_inputs()]
        _cache[cid] = (sess, tok, labels, names)
        print(f'nạp {cid}: {time.time() - t0:.1f}s, {len(labels)} nhãn', flush=True)
        return _cache[cid]


def classify(cid, text):
    sess, tok, labels, names = load(cid)
    t0 = time.perf_counter()
    enc = tok(ViTokenizer.tokenize(text[:500]), truncation=True, max_length=MAX_LEN, return_tensors='np')
    feed = {n: enc[n].astype(np.int64) for n in names if n in enc}
    logits = sess.run(None, feed)[0][0]
    p = np.exp(logits - logits.max()); p = p / p.sum()
    order = np.argsort(-p)
    top = [{'label': labels[i], 'score': round(float(p[i]), 4)} for i in order[:3]]
    return {'label': top[0]['label'], 'score': top[0]['score'], 'top': top, 'ms': round((time.perf_counter() - t0) * 1000, 1)}


class H(BaseHTTPRequestHandler):
    def _send(self, code, obj):
        b = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header('content-type', 'application/json; charset=utf-8')
        self.send_header('content-length', str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def _body(self):
        n = int(self.headers.get('content-length') or 0)
        if n > 64 * 1024:
            raise ValueError('body quá lớn')
        return json.loads(self.rfile.read(n) or b'{}')

    def do_GET(self):
        if self.path == '/health':
            return self._send(200, {'ok': True, 'version': VERSION, 'dir': DIR, 'threads': THREADS, 'classifiers': listing()})
        self._send(404, {'error': 'not_found'})

    def do_POST(self):
        try:
            b = self._body()
            if self.path == '/classify':
                text = str(b.get('text') or '').strip()
                if not text:
                    return self._send(400, {'error': 'text rỗng'})
                return self._send(200, classify(str(b.get('id') or ''), text))
            if self.path == '/reload':
                with _lock:
                    if b.get('id'):
                        _cache.pop(str(b['id']), None)
                    else:
                        _cache.clear()
                return self._send(200, {'ok': True, 'classifiers': listing()})
            self._send(404, {'error': 'not_found'})
        except KeyError as e:
            self._send(404, {'error': str(e).strip("'")})
        except Exception as e:  # noqa: BLE001 - trả lỗi cho Platform thay vì sập tiến trình
            self._send(500, {'error': str(e)})

    def log_message(self, *a):  # im lặng, Platform đã ghi số đo
        pass


if __name__ == '__main__':
    os.makedirs(DIR, exist_ok=True)
    print(f'Thomas classifier {VERSION} → http://{HOST}:{PORT} · thư mục {DIR}', flush=True)
    ThreadingHTTPServer((HOST, PORT), H).serve_forever()
