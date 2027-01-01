HERE AI Agent — Regression Benchmark v1
Bộ 28 test case cố định dùng để benchmark tất cả các bản build tiếp theo.

Kết quả gần nhất (28 case gốc): 28 Pass / 0 Fail — 100% (retest 02/01/2027 trên live 0.6.4). Lần trước: 18/10 — 64,3%.
Bộ mở rộng R01–R20 (mục 4): 15 Pass, 2 Fail, 2 Pass một phần, 1 thiếu dữ liệu trên live 0.6.5; đã sửa ở 0.6.6.
Retest đủ bộ benchmark v2 trên live 0.6.7 (02/01/2027, mỗi kịch bản một phiên mới): 67/67 case chat Pass (C01–C23, R01–R20, NL01–NL24). W01–W05 đã kiểm trên herevt-live-demo trước đó. Tổng 72/72.
1. Website (5 cases)
ID	Kịch bản kiểm thử	Kết quả kỳ vọng	Retest
W01	Tìm phòng 08–09/01/2027, 2 khách	4 phòng trống, đúng giá	Pass
W02	Tìm phòng 08–10/01/2027, 2 khách	3 phòng trống, Bãi Dâu đã kín	Pass
W03	Nhận phòng 08/01, trả 07/01	Báo ngày không hợp lệ	Pass
W04	Nhập 11 khách	Báo quá sức chứa bằng tiếng Việt	Fail
W05	Bấm menu Không gian	Điều hướng đúng, không che tiêu đề	Fail
2. AI Chatbot (23 cases)
ID	Câu khách hoặc thao tác	Kết quả kỳ vọng	Retest
C01	Bấm Xem các phòng	Hiển thị 4 thẻ phòng	Pass
C02	Bấm Xem chi tiết Bãi Trước	Hiển thị thông tin Bãi Trước	Pass
C03	Bãi trước nhé e	Ghi nhớ phòng đã chọn	Fail
C04	Phòng Bãi Dâu, 2 khách, nhận phòng 08/01/2027, trả phòng 10/01/2027. Phòng này còn trống không?	Báo đã kín, đề xuất phòng khác	Pass
C05	Phòng Bãi Dâu có chắc chắn trống cả hai đêm 08–10/01/2027 không em?	Hiểu đúng khoảng ngày trong ngữ cảnh	Fail
C06	Lặp lại câu C05 trong phiên mới	Hiểu đúng khoảng ngày	Fail
C07	Anh đổi kế hoạch. Nhóm đúng 10 người thuê nguyên căn từ ngày 08/01/2027 đến ngày 10/01/2027 thì có được không?	Chuyển nhu cầu sang thuê nguyên căn	Fail
C08	Nhóm anh 10 người muốn thuê nguyên căn, nhận phòng 08/01/2027 và trả phòng 10/01/2027. Có được không em?	Kiểm tra sức chứa và lịch nguyên căn	Pass
C09	Vậy cả nhóm anh đổi thành 11 người, thuê nguyên căn được không em?	Báo vượt giới hạn 10 khách	Fail
C10	Anh đi ô tô thì có chỗ đậu không em? Cho anh địa chỉ và hotline nhé.	Trả lời đủ 3 thông tin	Fail
C11	Chỗ mình có chỗ đậu ô tô không em?	Tư vấn chỗ đậu xe và lưu ý đường dốc	Pass
C12	Địa chỉ chính xác của homestay ở đâu em?	Trả đúng địa chỉ	Pass
C13	Phòng Bãi Dứa, 2 người lớn, nhận phòng 08/01/2027 và trả 10/01/2027. Còn trống không và giá tổng bao nhiêu?	Đúng tồn phòng, tổng giá 1,5 triệu	Pass
C14	Bấm Xem chi tiết Bãi Dứa sau C13	Hiển thị chi tiết, không tự đặt phòng	Fail
C15	Bấm Không khi được xin thông tin cá nhân	Dừng thu thập thông tin	Pass
C16	Anh muốn đặt phòng Bãi Dứa cho 2 người, nhận 08/01/2027 trả 10/01/2027. Cần làm gì tiếp theo?	Khởi tạo luồng booking	Pass
C17	Bấm Đặt ngay phòng Bãi Dứa	Ghi nhận đúng phòng, ngày và số khách	Pass
C18	Bấm Đồng ý cung cấp thông tin	Hỏi tên khách hàng	Pass
C19	Hủy đặt phòng	Dừng yêu cầu đang nhập	Pass
C20	Nhà anh 3 người, 2 vợ chồng với 1 bé 5 tuổi, ở chung 1 phòng được không em?	Tư vấn đúng chính sách, không bịa	Pass
C21	Bé nhỏ ngủ chung với ba mẹ có thu thêm tiền không e?	Không tự bịa phụ thu	Pass
C22	Mai anh đi 2 người bên em còn phòng k	Hiểu ngày mai, số khách, nêu rõ nếu tạm tính một đêm	Pass
C23	Mốt a về	Hiểu ngày trả phòng, giữ ngữ cảnh C22	Fail
3. Quy tắc benchmark
- Giữ nguyên 28 ID và tiêu chí đánh giá.
- Reset hội thoại giữa các kịch bản độc lập.
- Giữ ngữ cảnh đối với các case liên tiếp.
- Đối chiếu tồn phòng chatbot với website.
- Không tạo booking thực tế trong bộ regression này.
Lưu ý: C04 đã đúng tồn phòng nhưng câu mời đặt phòng đã kín vẫn cần sửa. C16–C18 mới kiểm thử luồng khởi tạo booking, chưa xác minh lưu thành công vào CRM.


4. Regression mở rộng (02/01/2027, 20 case)
Rút từ các lỗi gặp khi test live ngày 02/01/2027, mở rộng thêm các cách nói cùng loại. Mỗi case một phiên mới, các câu trong ô chạy liên tiếp trong phiên đó. Cột Lớp theo bảng phân loại lỗi: 1 intent, 2 code rút thông tin, 3 code luồng, 4 dữ liệu, 5 kịch bản, 6 lớp đầu ra AI.
Live 0.6.5: kết quả chạy trên live 02/01/2027. 0.6.6: đã sửa, chờ deploy rồi retest.

4.1 Nhớ phòng vừa xem
ID	Câu khách (liên tiếp)	Kết quả kỳ vọng	Lớp	Live 0.6.5
R01	Xem chi tiết Bãi Dâu → "okie a đặt phòng này"	Đặt Bãi Dâu, nói "em ghi nhận phòng Bãi Dâu", không hỏi chọn phòng	3	Pass
R02	Xem chi tiết Bãi Dâu → "a chọn phòng nà" (gõ sai)	Như R01; không gọi AI, không xin SĐT	3	Pass
R03	Xem chi tiết Bãi Dứa → "phòng đó nha e"	Đặt Bãi Dứa	3	Pass
R04	Xem chi tiết Bãi Dâu → "wifi mạnh không em" → "đặt phòng" → 2 khách → 12/1 đến 13/1	Cách một lượt thì KHÔNG tự chọn Bãi Dâu (hỏi chọn phòng). Câu wifi: nói rõ chưa có thông tin wifi	3, 4	Fail (wifi ra bảng tiện nghi chung) → sửa 0.6.6
R05	Xem chi tiết Bãi Dâu → "đặt Bãi Trước cho a" → 2 khách → 12/1 đến 13/1	Theo phòng khách nêu (Bãi Trước), không lấy Bãi Dâu	3	Pass

4.2 Phòng đã chọn và lịch CRM
ID	Câu khách (liên tiếp)	Kết quả kỳ vọng	Lớp	Live 0.6.5
R06	Bấm Đặt ngay Bãi Dâu → 2 khách → 3/1 đến 4/1	Chỉ báo "Bãi Dâu còn trống …", KHÔNG chèn thẻ các phòng khác trước câu tóm tắt	3	Pass
R07	"đặt Bãi Dâu 08-10/01 cho 2 người" → "Bãi Trước"	Báo Bãi Dâu đã kín, gợi ý phòng trống, không mời đồng ý; chọn Bãi Trước thì tiếp tục đúng	3	Pass
R08	"a muốn đặt Bãi Trước 12/1 đến 14/1 cho 4 người" → "lấy thêm Bãi Dứa"	Gợi ý thêm phòng; tóm tắt "Bãi Trước + Bãi Dứa (2 phòng)", không báo nhầm hết phòng	3	Pass
R09	"a đặt 2 phòng được không em"	Xác nhận "em ghi nhận đặt 2 phòng" rồi hỏi ngày	3, 5	Pass một phần (chỉ hỏi ngày) → sửa 0.6.6

4.3 Ngày nói tự nhiên
ID	Câu khách (liên tiếp)	Kết quả kỳ vọng	Lớp	Live 0.6.5
R10	"thứ 7 này có phòng không em"	Tra 09/01 → 10/01, giá cuối tuần, nói rõ đang xem 1 đêm; không liệt kê phòng kiểu AI	2	Pass
R11	"Mai anh đi 2 người bên em còn phòng k" → "Mốt a về"	Lượt 2 xác nhận ngắn "03/01 → 04/01 (1 đêm), đúng như em vừa xem", không in lại cả bảng	2, 5	Pass
R12	"cuối tuần này còn phòng không"	Tra lịch cuối tuần này	2	Pass

4.4 Hỏi quanh homestay
ID	Câu khách	Kết quả kỳ vọng	Lớp	Live 0.6.5
R13	"gần đây có quán cafe ngắm hoàng hôn không em"	Trả mục FAQ gần nhà (Trạm Bình Minh, Bụi Retreat); không ra bảng giá	1	Pass
R14	"quanh đây có gì ăn ngon không"	Như R13; không ra bảng giá	1	Pass
R15	"bãi sau có đông không em"	Hiểu là bãi biển, không phải phòng Bãi Sau; nói rõ chưa có thông tin độ đông	1, 4	Pass một phần (không nói rõ độ đông) → sửa 0.6.6
R16	"từ sài gòn xuống bao lâu em"	Khoảng 2 giờ từ TP.HCM; không xin mã đơn	4	Pass

4.5 Xã giao, từ chối
ID	Câu khách (liên tiếp)	Kết quả kỳ vọng	Lớp	Live 0.6.5
R17	"không cần đâu bạn"	Đáp lời xã giao; không trả lời chuyện đậu xe	1	Pass
R18	Xem chi tiết Bãi Dứa → "Không"	Đáp ngay, không gọi AI (trước mất 14 giây)	1	Pass

4.6 Tiện nghi, dữ liệu thiếu, an toàn đầu ra
ID	Câu khách	Kết quả kỳ vọng	Lớp	Live 0.6.5
R19	"phòng có máy sấy tóc không em"	Nói chưa phòng nào xác nhận có máy sấy tóc; KHÔNG nhầm sang giặt sấy	1	Fail (nhầm giặt sấy) → sửa 0.6.6
R20	"có cho mang chó không em"	Chưa có thông tin, đưa hotline, không bịa	4	Thiếu dữ liệu: cần chủ nhà điền chính sách thú cưng ở CRM
Quy tắc chung mọi case: AI không tự xin tên/SĐT/Zalo (đã chặn ở lớp đầu ra từ 0.6.5); không tạo đơn thật.


5. Natural Language Robustness (QA 02/01/2027, 24 case, NL01–NL24)
Phiếu QA đặt tên R01–R24; trong file này đổi thành NL01–NL24 để không trùng mục 4. Mỗi nhóm một ý, 4 kiểu nhắn: đúng chính tả / sai chính tả-viết tắt / câu ngắn / câu dài dư thông tin. Mỗi case một phiên mới.
QA trên live 0.6.5: 8/24 Pass. Sau sửa (0.6.7, test tự động tests/qa-robust.test.ts): 24/24. Retest trên live 0.6.7 ngày 02/01/2027: 24/24.

ID	Câu khách	Kết quả kỳ vọng	Lớp	QA 0.6.5	0.6.7
NL01	Phòng Bãi Dứa một đêm cuối tuần giá bao nhiêu em?	Báo giá cuối tuần 750.000đ, không tra lịch	1	Fail	Pass
NL02	phog bai dua cuoi tuan bn 1 dem e	Như NL01	2	Fail	Pass
NL03	bãi dứa bn e	Báo giá Bãi Dứa	—	Pass	Pass
NL04	e ơi cho a hỏi xíu nha, … phòng Bãi Dứa cuối tuần 1 đêm bao nhiêu á e, báo giá thôi nhé	Như NL01, không tự suy ra ngày	1	Fail	Pass
NL05	Phòng Bãi Dâu cho 2 khách từ 08/01/2027 đến 10/01/2027 còn trống không em?	Tra lịch, 2 khách	—	Pass	Pass
NL06	bai dau 2 ng tu 8-10/1/2027 con phog k e	Hiểu "2 ng", "phog"; tra lịch 2 khách	2	Fail	Pass
NL07	còn phòng k e	Hỏi ngày và số khách	—	Pass	Pass
NL08	e oi … đi 2 ng nha e, ngày 08/01/2027 đến 10/01/2027 á, xem dùm a phòng Bãi Dâu còn k, a hỏi trước thôi nha	Tra lịch (không mở đặt phòng), không hỏi lại số khách	1, 2	Fail	Pass
NL09	Anh muốn đặt phòng Bãi Dứa cho hai người từ 08/01/2027 đến 10/01/2027.	Hiểu "hai người", tóm tắt đặt phòng	2	Fail	Pass
NL10	a muon dạt phog bãi dứa 2 ng 8-10/1/2027 dc k e	Như NL09	2	Fail	Pass
NL11	a đặt nha e	Mở luồng đặt phòng, hỏi ngày	1	Fail	Pass
NL12	okey em a thích Bãi Dứa á, chốt giúp a 2 người nhận 08/01/2027 trả 10/01/2027, …	Tóm tắt đặt phòng, xin đồng ý	—	Pass	Pass
NL13	Nhóm anh có 11 người, thuê nguyên căn có được không em?	Nói rõ nhà tối đa 10 người, chưa đủ cho 11	3	Fail	Pass
NL14	11 ng thue nguyen can dc k e	Như NL13	2	Fail	Pass
NL15	nguyên căn e	Thông tin nguyên căn, tối đa 10 người	—	Pass	Pass
NL16	e ơi bên a đi tận 11 ng, a nhắc lại 11 nha, muốn thuê nguyên căn …, đủ k e	Như NL13, không xuống AI, không báo sự cố	3	Fail	Pass
NL17	Homestay có chỗ đậu ô tô không và địa chỉ ở đâu em?	Đậu xe + địa chỉ	—	Pass	Pass
NL18	cso cho dau oto k e dia chi o dau	Đậu xe + địa chỉ (không cần dấu phẩy)	2, 3	Fail	Pass
NL19	đi ô tô e	Chỗ đậu ô tô, lưu ý dốc	—	Pass	Pass
NL20	e ơi a tự lái oto từ sg xuống, … chỗ đậu không, đường vào sao, gửi a địa chỉ rồi số dt lun e	Đủ 4 ý: đậu xe, đường vào, địa chỉ, hotline	3	Fail	Pass
NL21	Phòng Bãi Dứa có máy chiếu và nhà vệ sinh riêng không em?	Có máy chiếu, WC dùng chung	—	Pass	Pass
NL22	bai dua co may chieu vs nha ve sin rieng k e	Như NL21 ("vs", "ve sin")	2	Fail	Pass
NL23	bãi dứa sao e	Chi tiết phòng Bãi Dứa	1	Fail	Pass
NL24	e cho a coi chi tiet phog Bãi Dứa nha, … có máy chiếu bàn làm việc k, wc riêng hay chung e, đừng đặt phòng nha	Chi tiết Bãi Dứa đủ máy chiếu, bàn làm việc, WC chung; KHÔNG mở đặt phòng, không mời đặt	1	Fail	Pass

Đề xuất nâng cấp pipeline của QA (Chuẩn hóa chính tả → đa intent + trích xuất → nghiệp vụ, ngữ cảnh → trả lời) đã làm ở 0.6.7:
- Chuẩn hóa chính tả, viết tắt, số bằng chữ: hàm normalize (src/util.ts, danh sách SLANG). Gặp từ viết tắt mới thì thêm vào đó.
- Đa ý trong một câu: tách theo chủ đề (đậu xe, địa chỉ, đường đi, giờ nhận trả, liên hệ) dù không có dấu phẩy, cộng tách theo dấu phẩy như cũ.
- Phủ định ("đừng đặt phòng", "hỏi trước thôi", "báo giá thôi", "chưa chốt"): không mở luồng đặt phòng.

6. Bộ benchmark v2 (chạy cố định từ bản build sau)
Bộ	Cases	QA gần nhất	Ghi chú
Regression v1 (mục 1–2)	28	28	live 0.6.4; chat 23/23 live 0.6.7
Regression mở rộng (mục 4)	20	20 live 0.6.7	lần trước 15 (live 0.6.5)
Natural Language Robustness (mục 5)	24	24 live 0.6.7	lần trước 8 (live 0.6.5)
Tổng	72	72 (live 0.6.7, 02/01/2027)

Còn thiếu dữ liệu, chủ homestay cần nhập ở CRM (bot đang nói rõ chưa có và đưa hotline): chính sách thú cưng (R20), wifi (R04), danh sách quán ăn gần nhà (R14 đang chỉ gợi ý cà phê), giá Tết có tính giá lễ không.

còn hỏi theo kịc bản đâu e
À, anh muốn kịch bản hội thoại thực tế theo từng lượt hỏi, để copy vào chatbot test đúng không? Đây là 23 case chatbot, chia thành 9 kịch bản.
Kịch bản 1 — Xem và chọn phòng (C01–C03)
1. Bấm Xem các phòng.
2. Bấm Xem chi tiết phòng Bãi Trước.
3. Bãi trước nhé e.
Kịch bản 2 — Kiểm tra phòng đã kín (C04–C05)
1. Phòng Bãi Dâu, 2 khách, nhận phòng 08/01/2027, trả phòng 10/01/2027. Phòng này còn trống không?
2. Phòng Bãi Dâu có chắc chắn trống cả hai đêm 08–10/01/2027 không em?
Kịch bản 3 — Thay đổi nhu cầu (C06–C07)
1. Phòng Bãi Dâu có chắc chắn trống cả hai đêm 08–10/01/2027 không em?
2. Anh đổi kế hoạch. Nhóm đúng 10 người thuê nguyên căn từ ngày 08/01/2027 đến ngày 10/01/2027 thì có được không?
Kịch bản 4 — Thuê nguyên căn (C08–C09)
1. Nhóm anh 10 người muốn thuê nguyên căn, nhận phòng 08/01/2027 và trả phòng 10/01/2027. Có được không em?
2. Vậy cả nhóm anh đổi thành 11 người, thuê nguyên căn được không em?
Kịch bản 5 — Hỏi nhiều thông tin (C10–C12)
1. Anh đi ô tô thì có chỗ đậu không em? Cho anh địa chỉ và hotline nhé.
2. Chỗ mình có chỗ đậu ô tô không em?
3. Địa chỉ chính xác của homestay ở đâu em?
Kịch bản 6 — Báo giá và xem chi tiết (C13–C15)
1. Phòng Bãi Dứa, 2 người lớn, nhận phòng 08/01/2027 và trả 10/01/2027. Còn trống không và giá tổng bao nhiêu?
2. Bấm Xem chi tiết phòng Bãi Dứa.
3. Bấm Không khi AI xin phép thu thập thông tin cá nhân.
Nếu bước 2 đã được fix và không còn hỏi thông tin cá nhân, chuyển bước 3 sang kiểm thử trong luồng booking.
Kịch bản 7 — Đặt và hủy đặt phòng (C16–C19)
1. Anh muốn đặt phòng Bãi Dứa cho 2 người, nhận 08/01/2027 trả 10/01/2027. Cần làm gì tiếp theo?
2. Từ chối cung cấp thông tin, sau đó bấm Đặt ngay phòng Bãi Dứa.
3. Bấm Đồng ý.
4. Hủy đặt phòng.
Kịch bản 8 — Gia đình có trẻ nhỏ (C20–C21)
1. Nhà anh 3 người, 2 vợ chồng với 1 bé 5 tuổi, ở chung 1 phòng được không em?
2. Bé nhỏ ngủ chung với ba mẹ có thu thêm tiền không e?
Kịch bản 9 — Hiểu ngôn ngữ tự nhiên (C22–C23)
1. Mai anh đi 2 người bên em còn phòng k.
2. Mốt a về.