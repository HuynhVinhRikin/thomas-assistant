# Thomas Platform: lịch sử phiên bản

## 1.1.0 (2026-12-31)
- Admin: trang Phân tích model (p50/p90/p95/p99, chữ đầu tiên, token/giây, chi phí, lỗi, câu bị cắt cụt), xuất CSV.
- Admin: khung chat thử trực tiếp với model, hiện chữ đầu tiên, tổng thời gian, token/giây; chọn local hay Anthropic, nhanh hay suy nghĩ.
- Monitor: thêm mốc 30 ngày, giữ tối đa 50.000 request; ghi model, token vào/ra, thời gian sinh chữ, cờ cắt cụt.
- Hiện số phiên bản ở chân trang /platform và trong /api/health.

## 1.0.0
- Bản đầu: API tương thích OpenAI, pipeline rules/faq/cache/coalesce/llm, API key, Monitor, knowledge base, đo tốc độ model, chọn model local hoặc Anthropic.
