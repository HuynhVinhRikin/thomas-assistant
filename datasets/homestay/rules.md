# Nhật ký luật ngành homestay

Mỗi luật vá trong code (chủ yếu `pet-project/here-home-stay/src/chat.ts`) ghi một dòng: lớp lỗi, chỗ vá, nhãn PhoBERT tương ứng, và khi nào gỡ được.
Lớp: 1 intent · 2 code rút thông tin · 3 code luồng · 4 dữ liệu · 5 kịch bản · 6 lớp đầu ra AI.
Luật lớp 1 là vá tạm: khi PhoBERT đạt ngưỡng trên nhãn đó (≥ 85% ở bộ chấm) thì gỡ regex, để model quyết định.
Luật lớp 2, 3, 6 là lõi ngành: giữ trong code, mang sang mọi homestay.

| Mã | Ngày | Lớp | Lỗi gặp | Chỗ vá | Nhãn PhoBERT | Gỡ khi |
|---|---|---|---|---|---|---|
| L-AVAIL-YN | 2027-01-02 | 1 | "có phòng … không em" bị hiểu là muốn đặt | `AVAIL_Q`, `AVAIL_YN` | phong_trong | PhoBERT phong_trong ≥ 85% |
| L-DETAIL | 2027-01-02 | 1 | "Xem chi tiết" chuyển sang đặt phòng | `DETAIL_Q` | xem_chi_tiet | PhoBERT xem_chi_tiet ≥ 85% |
| L-PICK | 2027-01-02 | 1 | Gõ tên phòng sau danh sách bị liệt kê lại | `pickRoomOnly` | chon_phong | PhoBERT có ngữ cảnh lượt trước |
| L-FOCUS | 2027-01-02 | 3 | Xem chi tiết rồi "đặt phòng này / chọn phòng nà" hỏi lại phòng, rơi xuống AI | `focusRoom`, `pickFocus` | chon_phong | Giữ (nhớ ngữ cảnh là code luồng) |
| L-MULTI | 2027-01-02 | 1+3 | "đặt 2 phòng", "lấy thêm Bãi Dứa" lặp tóm tắt | `roomsWanted`, `moreRooms`, `NUM_ROOMS` | them_phong | Regex số phòng giữ (lớp 2); ý "thêm phòng" chuyển PhoBERT |
| L-NEARBY | 2027-01-02 | 1 | Hỏi quán cafe, ăn uống, bãi biển ra bảng giá / danh sách phòng | `NEARBY_Q` | hoi_xung_quanh | PhoBERT hoi_xung_quanh ≥ 85% |
| L-PRICE-DROP | 2027-01-02 | 1 | AI nhỏ đoán câu lạ thành hỏi giá | `nlu.ts` CUES hoi_gia drop | hoi_gia | Khi bỏ qwen NLU |
| L-DECLINE | 2027-01-02 | 1 | "không cần đâu bạn" trả lời đậu xe; "Không" trơn đẩy cho AI | `intent.ts` DECLINE | huy_don / khac | PhoBERT huy_don ≥ 85% |
| L-DRYER | 2027-01-02 | 1 | "máy sấy tóc" hiểu thành giặt sấy | `text.ts`, `facts.ts` | tien_nghi | Giữ (từ đồng nghĩa là dữ liệu ngành) |
| L-DATE-RANGE | 2027-01-02 | 2 | "08–10/01" đọc sai | `extractDates` | — | Giữ |
| L-MOT | 2027-01-02 | 2 | "mốt a về" không hiểu | `relativeDates` | — | Giữ |
| L-ONE-DAY | 2027-01-02 | 2 | "thứ 7 này có phòng không" (một ngày) rơi xuống AI | `availAnswer` tra tạm 1 đêm | — | Giữ |
| L-FULL-ROOM | 2027-01-02 | 3 | Phòng đã kín vẫn mời đồng ý đặt | `busyPicked` | — | Giữ |
| L-PICKED-NOCARDS | 2027-01-02 | 3 | Đã chọn phòng vẫn chèn thẻ các phòng khác | nhánh `picked.length` | — | Giữ |
| L-WHOLE | 2027-01-02 | 3 | Nguyên căn quá 10 khách bị xóa số khách | `stepBooking` whole | — | Giữ |
| L-AMENITY-UNKNOWN | 2027-01-02 | 4 | "wifi mạnh không" ra bảng tiện nghi chung | `dataAnswer` kw | tien_nghi | Giữ; chủ nhà điền wifi thì tự trả lời |
| G-CONTACT | 2027-01-02 | 6 | AI tự xin tên + SĐT khi chưa đồng ý | `guardReply` | — | Giữ (chốt chặn lõi) |
| L-SLANG | 2027-01-02 | 2 | "phog", "2 ng", "hai người", "cso", "ve sin", "vs", "dt", "lun", "sg" không hiểu | `util.ts` normalize → SLANG | — | Giữ (chuẩn hóa là lõi ngành; thêm từ khi gặp) |
| L-WEEKEND-PRICE | 2027-01-02 | 1 | Hỏi giá cuối tuần ra giá thường hoặc tra lịch cuối tuần này | `WEEKEND_PRICE_Q` | hoi_gia | PhoBERT hoi_gia ≥ 85% (phần chọn giá cuối tuần giữ) |
| L-NEG | 2027-01-02 | 1 | "đừng đặt phòng", "hỏi trước thôi", "báo giá thôi" vẫn mở đặt phòng | `BOOK_NEG` | huy_don / phong_trong | Giữ phủ định trong code (an toàn) |
| L-BOOK-BARE | 2027-01-02 | 1 | "a đặt nha e" rơi xuống AI | `BOOK_BARE` | dat_phong | PhoBERT dat_phong ≥ 85% |
| L-TOPICS | 2027-01-02 | 3 | Nhiều ý trong câu không dấu phẩy chỉ trả lời một ý | `TOPICS` + tách dấu phẩy | — | Giữ (ghép câu trả lời là code luồng) |
| L-CAPACITY-LONG | 2027-01-02 | 3 | "11 người thuê nguyên căn" câu dài bị tách ý sai hoặc xuống AI | cổng tầng dữ liệu `capacity` | — | Giữ |
| L-DETAIL-SAO | 2027-01-02 | 1 | "bãi dứa sao e" ra bảng giá mọi phòng | nhánh DETAIL | xem_chi_tiet | PhoBERT xem_chi_tiet ≥ 85% |
