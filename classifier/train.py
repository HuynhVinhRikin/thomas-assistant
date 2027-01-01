"""Train một bộ phân loại PhoBERT cho một model Thomas, chạy trên máy có GPU/Apple chip (không chạy trên VPS).

    python classifier/train.py --id homestay-intent \
        --data data.jsonl            # mỗi dòng {"text": "...", "label": "..."}
        --gold intent-gold-227.json  # bộ chấm cố định, KHÔNG dùng để học
        --base vinai/phobert-base    # MIT. Tránh phobert-base-v2 (AGPL) khi bán API

Ra: <out>/<id>/ (model.onnx int8, tokenizer/, labels.json, meta.json) và <out>/<id>.tgz để tải lên Platform
(tab Monitor → Bộ phân loại PhoBERT). vinai/phobert-base là repo có kiểm soát trên HuggingFace: đăng nhập,
đồng ý điều khoản ở trang model, rồi đặt biến môi trường HF_TOKEN trước khi chạy.
"""
import argparse, json, os, random, shutil, tarfile, time
from collections import Counter

import numpy as np
import torch
from pyvi import ViTokenizer
from transformers import AutoModelForSequenceClassification, AutoTokenizer

ap = argparse.ArgumentParser()
ap.add_argument('--id', required=True, help='mã bộ phân loại, vd homestay-intent')
ap.add_argument('--data', required=True, help='JSONL {"text","label"}')
ap.add_argument('--gold', help='bộ chấm: JSON [{"text","gold"}]')
ap.add_argument('--base', default='vinai/phobert-base')
ap.add_argument('--epochs', type=int, default=6)
ap.add_argument('--lr', type=float, default=3e-5)
ap.add_argument('--batch', type=int, default=16)
ap.add_argument('--out', default='classifier-out')
ap.add_argument('--seed', type=int, default=0)
ap.add_argument('--score-map', help='JSON {nhãn_mới: nhãn_cũ}: gộp nhãn mới về nhãn của bộ chấm khi tính điểm (bộ chấm gán theo bộ nhãn cũ)')
a = ap.parse_args()
assert a.id.replace('-', '').replace('_', '').isalnum() and a.id[0].isalpha() and a.id == a.id.lower(), 'id: chữ thường, số, - _'

random.seed(a.seed); torch.manual_seed(a.seed)
dev = 'cuda' if torch.cuda.is_available() else 'mps' if torch.backends.mps.is_available() else 'cpu'
seg = lambda t: ViTokenizer.tokenize(t)
data = [json.loads(l) for l in open(a.data, encoding='utf-8') if l.strip()]
data = [(d['text'].strip(), d['label'].strip()) for d in data if d.get('text') and d.get('label')]
gold = [(g['text'], g['gold']) for g in json.load(open(a.gold, encoding='utf-8'))] if a.gold else []
gold_texts = {t for t, _ in gold}
leak = [t for t, _ in data if t in gold_texts]
if leak:
    print(f'⚠ bỏ {len(leak)} câu có trong bộ chấm khỏi dữ liệu học (để điểm là điểm thật)')
    data = [(t, y) for t, y in data if t not in gold_texts]
labels = sorted({y for _, y in data})
print(f'{len(data)} câu học, {len(labels)} nhãn: {dict(Counter(y for _, y in data))} · thiết bị {dev} · model gốc {a.base}')

tok = AutoTokenizer.from_pretrained(a.base)
model = AutoModelForSequenceClassification.from_pretrained(a.base, num_labels=len(labels), id2label=dict(enumerate(labels)), label2id={l: i for i, l in enumerate(labels)}).to(dev)
opt = torch.optim.AdamW(model.parameters(), lr=a.lr, weight_decay=0.01)
t0 = time.time()
model.train()
for ep in range(a.epochs):
    random.shuffle(data); tot = 0
    for b in range(0, len(data), a.batch):
        batch = data[b:b + a.batch]
        enc = tok([seg(t) for t, _ in batch], padding=True, truncation=True, max_length=64, return_tensors='pt').to(dev)
        loss = model(**enc, labels=torch.tensor([labels.index(y) for _, y in batch]).to(dev)).loss
        opt.zero_grad(); loss.backward(); opt.step(); tot += loss.item() * len(batch)
    print(f'  vòng {ep + 1}/{a.epochs}: loss {tot / len(data):.3f}')
model.eval(); model.to('cpu')
train_s = time.time() - t0


def predict_torch(texts):
    out = []
    with torch.no_grad():
        for b in range(0, len(texts), 32):
            enc = tok([seg(t) for t in texts[b:b + 32]], padding=True, truncation=True, max_length=64, return_tensors='pt')
            out += [labels[i] for i in model(**enc).logits.argmax(1).tolist()]
    return out


smap = {k: v for k, v in json.load(open(a.score_map, encoding='utf-8')).items() if not k.startswith('_')} if a.score_map else {}
scored = set(labels) | set(smap.values())
ev = {'scoreMap': smap} if smap else {}
if gold:
    known = [(t, g) for t, g in gold if g in scored]
    pred = [smap.get(p, p) for p in predict_torch([t for t, _ in known])]
    ev = {'gold_n': len(known), 'gold_skipped_unknown_label': len(gold) - len(known), 'acc_all': round(sum(p == g for p, (_, g) in zip(pred, known)) / max(1, len(known)), 4)}
    nk = [(p, g) for p, (_, g) in zip(pred, known) if g != 'khac']
    if nk: ev['acc_intent'] = round(sum(p == g for p, g in nk) / len(nk), 4)
    ev['confusions'] = Counter(f'{g}→{p}' for p, (_, g) in zip(pred, known) if p != g).most_common(10)
    print(f'bộ chấm: đúng {ev["acc_all"]:.0%} ({ev["gold_n"]} câu)' + (f', câu có ý định {ev["acc_intent"]:.0%}' if 'acc_intent' in ev else ''))

# ---------- xuất ONNX, nén int8 ----------
dst = os.path.join(a.out, a.id); shutil.rmtree(dst, ignore_errors=True); os.makedirs(dst)
raw = os.path.join(dst, 'model-fp32.onnx')
dummy = tok([seg('xin chào em')], return_tensors='pt')
torch.onnx.export(model, (dummy['input_ids'], dummy['attention_mask']), raw, input_names=['input_ids', 'attention_mask'], output_names=['logits'],
                  dynamic_axes={'input_ids': {0: 'b', 1: 's'}, 'attention_mask': {0: 'b', 1: 's'}, 'logits': {0: 'b'}}, opset_version=17)
from onnxruntime.quantization import QuantType, quantize_dynamic  # noqa: E402
# nén theo từng kênh, chỉ các phép nhân ma trận (giữ bảng embedding nguyên bản): khớp bản gốc tốt hơn nhiều so với nén cả model
quantize_dynamic(raw, os.path.join(dst, 'model.onnx'), weight_type=QuantType.QInt8, per_channel=True, op_types_to_quantize=['MatMul'])
os.remove(raw)
tok.save_pretrained(os.path.join(dst, 'tokenizer'))
json.dump(labels, open(os.path.join(dst, 'labels.json'), 'w'), ensure_ascii=False)

# kiểm bản nén: so với bản gốc trên bộ chấm, đo tốc độ 1 câu
import onnxruntime as ort  # noqa: E402
so = ort.SessionOptions(); so.intra_op_num_threads = 1
sess = ort.InferenceSession(os.path.join(dst, 'model.onnx'), so, providers=['CPUExecutionProvider'])
def predict_onnx(t):
    e = tok(seg(t), truncation=True, max_length=64, return_tensors='np')
    return labels[int(sess.run(None, {'input_ids': e['input_ids'].astype(np.int64), 'attention_mask': e['attention_mask'].astype(np.int64)})[0][0].argmax())]
probe = [t for t, _ in (gold or data)][:200]
ts = []
agree = 0
ref = predict_torch(probe)
for t, r in zip(probe, ref):
    s = time.perf_counter(); p = predict_onnx(t); ts.append((time.perf_counter() - s) * 1000); agree += p == r
ts.sort()
if gold:
    known = [(t, g) for t, g in gold if g in scored]
    pq = [smap.get(p, p) for p in (predict_onnx(t) for t, _ in known)]
    ev['acc_all_int8'] = round(sum(p == g for p, (_, g) in zip(pq, known)) / max(1, len(known)), 4)
size_mb = round(os.path.getsize(os.path.join(dst, 'model.onnx')) / 2 ** 20, 1)
meta = {'id': a.id, 'base': a.base, 'labels': labels, 'trainedAt': time.strftime('%Y-%m-%dT%H:%M:%S'), 'trainSeconds': round(train_s), 'device': dev,
        'data': {'n': len(data), 'perLabel': dict(Counter(y for _, y in data)), 'file': os.path.basename(a.data)}, 'eval': ev,
        'int8': {'agreeWithFp32': round(agree / max(1, len(probe)), 4), 'msP50_1thread': round(ts[len(ts) // 2], 1), 'sizeMB': size_mb},
        'params': {'epochs': a.epochs, 'lr': a.lr, 'batch': a.batch, 'seed': a.seed}}
json.dump(meta, open(os.path.join(dst, 'meta.json'), 'w'), ensure_ascii=False, indent=1)
with tarfile.open(dst + '.tgz', 'w:gz') as tf:
    for n in os.listdir(dst): tf.add(os.path.join(dst, n), arcname=n)
print(f'xong: {dst}.tgz · {size_mb} MB · bản nén khớp bản gốc {meta["int8"]["agreeWithFp32"]:.0%} · {meta["int8"]["msP50_1thread"]} ms/câu (1 luồng)'
      + (f' · bộ chấm bản nén {ev["acc_all_int8"]:.0%}' if 'acc_all_int8' in ev else ''))
