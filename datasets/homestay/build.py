"""Dựng dữ liệu học PhoBERT từ bộ ngành homestay.

    python3 datasets/homestay/build.py [--tenant herevt] [--out data.jsonl]

- Câu có {phong} được nhân ra với vài tên phòng (room_names trong labels.json), để model không học thuộc tên phòng của một khách.
- Câu có "tenant" chỉ lấy khi đúng --tenant (câu riêng của một doanh nghiệp, vd tên bãi biển Vũng Tàu).
- Ra JSONL {"text","label"} đúng khuôn classifier/train.py --data. Dùng --score-map datasets/homestay/score-map.json khi chấm trên gold-227.
"""
import argparse, json, os, random
HERE = os.path.dirname(os.path.abspath(__file__))
ap = argparse.ArgumentParser()
ap.add_argument('--tenant'); ap.add_argument('--out', default=os.path.join(HERE, 'out', 'train.jsonl')); ap.add_argument('--per', type=int, default=3)
a = ap.parse_args()
L = json.load(open(os.path.join(HERE, 'labels.json'), encoding='utf-8'))
rows = [json.loads(l) for l in open(os.path.join(HERE, 'intents.jsonl'), encoding='utf-8') if l.strip()]
bad = [r for r in rows if r['label'] not in L['labels']]
assert not bad, f'nhãn lạ: {bad[:3]}'
rnd = random.Random(7); out = []
for r in rows:
    if r.get('tenant') and r['tenant'] != a.tenant: continue
    if '{phong}' in r['text']:
        for name in rnd.sample(L['room_names'], a.per): out.append((r['text'].replace('{phong}', name), r['label']))
    else: out.append((r['text'], r['label']))
os.makedirs(os.path.dirname(a.out), exist_ok=True)
with open(a.out, 'w', encoding='utf-8') as f:
    for t, y in out: f.write(json.dumps({'text': t, 'label': y}, ensure_ascii=False) + '\n')
json.dump({k: v['gold'] for k, v in L['labels'].items() if v['gold'] != k}, open(os.path.join(HERE, 'score-map.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
print(f'{len(out)} câu → {a.out}')
