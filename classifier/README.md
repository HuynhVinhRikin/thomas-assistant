# Bộ phân loại PhoBERT cho model Thomas

Mỗi model Thomas bán qua API (pipeline đã xuất bản, vd `thomas-homestay-v2`) có thể có bộ phân loại riêng: PhoBERT đã fine-tune cho ngành đó. Bộ phân loại chạy trong bước "Phân loại PhoBERT" của Pipeline, thường là bước đầu để đoán khách muốn gì (vài chục ms), rồi mới gọi model chat khi cần.

## Giấy phép model gốc

| Model gốc | Giấy phép | Dùng khi bán API |
|---|---|---|
| `vinai/phobert-base`, `vinai/phobert-large` | MIT | Được. Repo có kiểm soát trên HuggingFace: đăng nhập, bấm đồng ý ở trang model, đặt `HF_TOKEN` trước khi train |
| `vinai/phobert-base-v2` và model xây trên nó (vd `bkai-foundation-models/vietnamese-bi-encoder`) | AGPL-3.0 | Tránh. Chỉ dùng để thử trên máy |

Monitor gắn nhãn ⚠ AGPL cho bộ train từ model v2.

## Train (trên Mac chip Apple hoặc máy có GPU, không chạy trên VPS)

```bash
python3 -m venv .venv && .venv/bin/pip install -r classifier/requirements-train.txt
export HF_TOKEN=...   # token HuggingFace của anh, không lưu vào repo
.venv/bin/python classifier/train.py --id homestay-intent \
  --data homestay.jsonl \
  --gold pet-project/here-home-stay/scenario-runs/performance/intent-gold-227.json
```

- `--data`: mỗi dòng `{"text": "...", "label": "..."}`. Nên có nhãn `khac` cho câu chào, cảm ơn, trả lời số người/ngày.
- `--gold`: bộ chấm cố định `[{"text","gold"}]`. Câu trong bộ chấm bị loại khỏi dữ liệu học để điểm là điểm thật.
- Ra `classifier-out/homestay-intent.tgz` (ONNX nén int8, khoảng 130 MB) kèm `meta.json`: điểm trên bộ chấm, số câu học, tốc độ một câu.

## Cài lên server

1. Một lần: `bash thomas-new/deploy/deploy-on-server.sh classifier` (tạo venv, cài onnxruntime + pyvi, tạo service `thomas-classifier` ở 127.0.0.1:3100, giới hạn 900 MB RAM, 1 luồng CPU).
2. Mỗi bộ mới: `/platform` → Monitor → Bộ phân loại PhoBERT → nhập mã, chọn file `.tgz`, Tải lên. Thử một câu ngay tại đó.
3. Tab Pipeline: thêm bước loại "Phân loại PhoBERT", chọn bộ, đặt ngưỡng chắc. Dưới ngưỡng thì bước ra `khong_chac`, dùng điều kiện để rẽ sang model lớn.

Deploy platform sau này tự khởi động lại `thomas-classifier` nếu đã cài. File bộ phân loại nằm ở `data/classifiers/` nên deploy không đụng tới.
