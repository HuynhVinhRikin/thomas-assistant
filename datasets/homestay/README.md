# Bộ dữ liệu ngành homestay

Dữ liệu dùng chung cho mọi homestay (không riêng Here VT), để khi nhân rộng sang doanh nghiệp mới vẫn có sẵn: câu mẫu cho PhoBERT, luật lõi ngành, và bộ test.

| File | Là gì |
|---|---|
| `intents.jsonl` | Câu khách + nhãn ý định. `{phong}` = tên phòng bất kỳ; `tenant` = câu riêng của một doanh nghiệp; `why` = lỗi đã gặp |
| `labels.json` | Danh sách nhãn, mô tả, ý định tương ứng trong `nlu.ts`, nhãn gộp khi chấm gold-227, tên phòng mẫu |
| `rules.md` | Nhật ký luật vá trong code: lớp lỗi, chỗ vá, nhãn PhoBERT, khi nào gỡ |
| `build.py` | Dựng file học cho `classifier/train.py` (nhân `{phong}` ra nhiều tên phòng) |

Bộ test hội thoại của Here: `pet-project/here-home-stay/qa/qa-tesc.md`. Bộ chấm 227 câu khách thật: `pet-project/here-home-stay/scenario-runs/performance/intent-gold-227.json` (không commit vì là câu khách thật, chỉ dùng để chấm, không học).

## Quy trình mỗi lần sửa lỗi hoặc thêm luật

1. Phân loại lớp lỗi (1 intent, 2 rút thông tin, 3 luồng, 4 dữ liệu, 5 kịch bản, 6 đầu ra).
2. Sửa ở đúng lớp, thêm test hồi quy trong `pet-project/here-home-stay/tests/`.
3. Thêm câu vào `intents.jsonl`: câu khách gốc + 2–3 cách nói khác, có `why`. Tên phòng thay bằng `{phong}`. Không chép tên, SĐT hay câu nguyên văn của khách thật.
4. Nếu vá bằng regex hay luật mới: thêm một dòng vào `rules.md`.
5. Thêm case vào `qa/qa-tesc.md` nếu là lỗi khách thấy được.

## Train PhoBERT

```bash
python3 datasets/homestay/build.py --tenant herevt
HF_HUB_OFFLINE=1 .venv/bin/python classifier/train.py --id homestay-intent \
  --base classifier-out/base-phobert-base --epochs 8 \
  --data datasets/homestay/out/train.jsonl --score-map datasets/homestay/score-map.json \
  --gold pet-project/here-home-stay/scenario-runs/performance/intent-gold-227.json
```
Môi trường: Python 3.14 (3.15 chưa có onnxruntime), `.venv` ở gốc repo. Chỉ tải bộ mới lên Platform khi điểm bộ chấm cao hơn bộ đang chạy.

## Doanh nghiệp mới cùng ngành

Dùng nguyên `intents.jsonl` (bỏ câu có `tenant` khác), thêm tên phòng của khách vào `room_names`, rồi train. Câu riêng của khách mới (tên bãi, địa danh) thêm với `tenant` của họ.
