# Homestay chat agent: lịch sử phiên bản

## 0.6.7
Bộ Natural Language Robustness của QA (24 case, qa/qa-tesc.md mục 5): live 0.6.5 được 8/24, sau sửa 24/24 (tests/qa-robust.test.ts).
- Chuẩn hóa chữ chat ngay trong normalize: "phog", "2 ng", "hai người", "cso", "ve sin", "vs riêng", "dt", "lun", "sg", "dc"…
- Hỏi giá cuối tuần (kể cả câu dài, "bn", "báo giá thôi"): trả giá cuối tuần, không tự tra lịch cuối tuần này.
- "còn k", "hỏi trước thôi", "báo giá thôi", "chưa chốt", "đừng đặt phòng": tra lịch / trả lời, không mở luồng đặt phòng.
- "a đặt nha e" mở luồng đặt phòng (trước rơi xuống AI).
- Nhiều ý trong một câu không cần dấu phẩy (đậu xe, địa chỉ, đường vào, giờ nhận trả, số liên hệ): trả lời đủ từng ý.
- "11 người thuê nguyên căn" câu dài: nói rõ tối đa 10 người, không xuống AI báo sự cố.
- "bãi dứa sao e": xem chi tiết phòng; chi tiết phòng kèm đủ tiện nghi khi khách hỏi thêm.

## 0.6.6
Bộ regression mở rộng R01–R20 (qa/qa-tesc.md mục 4), chạy trên live 0.6.5: 15 pass, sửa các case chưa đạt:
- R19 "máy sấy tóc" không còn bị hiểu là giặt sấy.
- R04 hỏi đúng một tiện nghi chưa có dữ liệu ("wifi mạnh không"): nói thẳng chưa có thông tin wifi, không đưa bảng tiện nghi chung.
- R09 "a đặt 2 phòng được không em": xác nhận "em ghi nhận đặt 2 phòng" rồi mới hỏi ngày.
- R15 "bãi sau có đông không": nói rõ chưa có thông tin bãi biển đông hay vắng.

## 0.6.5
- Xem chi tiết Bãi Dâu rồi "a chọn phòng nà" / "lấy phòng này" / "phòng đó nha e": đặt đúng phòng vừa xem, nói rõ "em ghi nhận phòng Bãi Dâu" (ảnh admin: câu này rơi xuống AI 6,8 giây, AI còn xin tên + SĐT).
- Chặn ở lớp đầu ra: AI tự xin tên/SĐT/Zalo thì không gửi câu đó (chỉ luồng đặt phòng được hỏi, sau khi khách đồng ý).
- Đã chọn phòng (vd Bãi Dâu) mà phòng còn trống: chỉ báo "Bãi Dâu còn trống …", không chèn thẻ các phòng khác kèm nút "Đặt ngay" trước câu tóm tắt (ảnh chụp widget).
- "Mốt a về" trúng đúng ngày em vừa tạm tính: xác nhận ngắn, không in lại cả bảng phòng trống.

## 0.6.4
- Xem chi tiết một phòng rồi nhắn "okie a đặt phòng này" / "đặt luôn": đặt đúng phòng vừa xem, không hỏi lại "chọn phòng nào" (ảnh chụp Bãi Dâu). Chỉ áp dụng cho lượt ngay sau; khách nêu phòng khác hoặc nguyên căn thì theo lời khách.
- Test lần 2 trên live (có CRM): phòng khách chọn đã kín thì nói rõ "Bãi Dâu đã kín …", gợi ý phòng còn trống và hỏi đổi phòng, không mời đồng ý đặt phòng kín nữa.
- Đặt nhiều phòng: tra lịch theo từng phòng, không báo nhầm "chưa thấy phòng nào trống phù hợp 4 khách".
- "thứ 7 này có phòng không em" (một ngày): tra tạm 1 đêm và nói rõ đang xem 1 đêm, không để AI liệt kê danh sách phòng.
- Hỏi quanh homestay ("gần đây có quán cafe…", "quanh đây có gì ăn ngon", "bãi sau có đông không"): trả mục FAQ gần nhà (Trạm Bình Minh, Bụi Retreat…), trước AI đoán thành hỏi giá/hỏi phòng. Câu dài cũng đi tầng dữ liệu.
- AI đoán "hỏi giá" cho câu không có chữ nào về tiền thì bỏ ý đó (không ra bảng giá vô cớ).
- "không cần đâu bạn": đáp lời xã giao, trước bị hiểu "đâu" là "đậu xe".
- Benchmark QA 28 case (chạy lại trên live 0.6.3): chọn phòng thì nói rõ "em ghi nhận phòng Bãi Trước" (C03); "Không" trơn ngoài luồng đặt đáp ngay, không gọi AI mất 14 giây (C15).
- scripts/qa-local.ts không vào bản build (server không có tests/).

## 0.6.3
Đặt nhiều phòng trong một lần (ảnh chụp: "a đặt 2 phòng đc k e" ở bước đồng ý, bot chỉ lặp lại tóm tắt):
- "đặt 2 phòng" (kể cả ở bước đồng ý) → hỏi thêm phòng nào, nút gợi ý chỉ có phòng chưa chọn (trước ghi cứng 4 tên phòng).
- "lấy thêm Bãi Dứa" là thêm phòng (trước bị thay phòng cũ); "đổi qua Bãi Dứa" vẫn là đổi; "Bãi Trước với Bãi Dứa" chọn luôn hai phòng.
- Tóm tắt ghi "Bãi Trước + Bãi Dứa (2 phòng)"; sức chứa tính cộng các phòng đã chọn. Đặt xong mỗi phòng một đơn, khách chia đều, phòng nào không đặt được thì báo riêng.
- Ngay từ đầu số khách vượt phòng đã chọn ("Bãi Trước cho 4 người"): giữ số khách, gợi ý lấy thêm phòng hoặc thuê nguyên căn, thay vì xóa số khách và hỏi lại "đi mấy khách" (vòng lặp gặp khi test đoàn 5 người). Đang có số khách hợp lệ mà khách hỏi tăng thêm thì vẫn giữ số cũ như trước.

## 0.6.2
Sửa 10 case fail trong phiếu test QA (02/01/2027):
- **Ngày:** đọc được khoảng ngày chung tháng "08–10/01/2027", "8-10/1", "từ 8 đến 10/1" (trước chỉ lấy được 10/01, còn "08-10" bị đọc thành ngày 8 tháng 10); hiểu "Mốt a về", "tới mốt" là ngày kia. "Mai anh đi 2 người. Mốt a về" tra lịch luôn, không rơi xuống AI chào lại (C05, C06, C23).
- **Hỏi phòng trống:** "có trống … không", "có phòng … không em" là hỏi lịch, trả phòng trống luôn thay vì mở luồng đặt và hỏi số khách.
- **Chọn phòng:** nhắn mỗi tên phòng ("Bãi Trước nhé e") sau khi xem danh sách = chọn phòng, hỏi ngày; không liệt kê lại 4 phòng (C03).
- **Xem chi tiết tách khỏi đặt phòng:** nút "Xem chi tiết" trên thẻ phòng chỉ hiện chi tiết, không chọn phòng hay mở luồng đặt (C14).
- **Thuê nguyên căn:** "đổi kế hoạch, 10 người thuê nguyên căn" chuyển sang nguyên căn, bỏ phòng cũ, giữ ngày; "11 người được không" báo nguyên căn tối đa 10 (trước báo 8), giữ 10 khách thay vì hỏi lại; nhóm 9 người gợi ý nguyên căn (C07, C09).
- **Xin hotline kèm câu hỏi:** "Có chỗ đậu ô tô không? Cho anh địa chỉ và hotline" trả đủ đậu xe, địa chỉ, hotline (trước chỉ hotline) (C10).
- **Phòng đã kín:** không mời đặt phòng kín, thẻ phòng chỉ có phòng còn trống.
- **Gọn chữ:** danh sách phòng bỏ câu "chi tiết đang chờ xác nhận" lặp ở từng phòng, gom một câu cuối.
- **Website (here-vt-crm/site.html):** thông báo kiểm tra form bằng tiếng Việt (nhập 11 khách, ngày sai), thay thông báo tiếng Anh của trình duyệt (W04); bấm menu tới mục không bị header che tiêu đề (W05).
- `scripts/qa-local.ts`: chạy nhanh câu khách trên máy để tái hiện lỗi; `tests/qa-round2.test.ts`: test hồi quy cho các case trên.

## 0.6.1
Bổ sung kbase dần theo câu khách hỏi thật:
- **Trang "Chưa có dữ liệu"** (Trợ lý AI, cả trong CRM): gom câu khách đã hỏi mà bot phải trả lời "chưa có thông tin" trong 30 ngày, chia theo chủ đề (giờ nhận trả, thú cưng, cọc, hủy, phụ thu, trẻ em, sức chứa, khoảng cách ra biển, giảm giá, câu khác), kèm số lần hỏi, câu mẫu và chỗ điền. Mục FAQ điền và lưu ngay trên trang; mục chính sách / phòng có nút mở đúng trang CRM. Mục đã điền xuống cuối, đánh dấu "Đã điền".
- **Chính sách điền ở CRM (Chính sách & cài đặt) giờ vào thẳng kbase của chat**: thú cưng, trẻ em, cọc, đổi hủy, phụ thu; giờ nhận trả tách thành giờ nhận / giờ trả; đậu xe, nguyên căn, bếp, ăn sáng thành câu hỏi thường gặp. Đồng bộ lúc khởi động và mỗi lần lưu ở CRM. Mục CRM để trống không xóa dữ liệu đang có bên chat. Trước đây hai nơi tách rời: điền ở CRM mà bot vẫn nói "chưa có thông tin".
- Sửa hiểu sai: "bé cún", "con chó", "mang chó" là hỏi thú cưng (trước bị tính là trẻ em); "cách biển bao xa / đi bộ được không" trả lời vị trí và nói rõ chưa có khoảng cách (trước bị báo giá).

## 0.6.0
Đặt phòng xác nhận ngay, bỏ "Yêu cầu của khách":
- Đơn từ chat, CRM và MCP vào lịch ở trạng thái Đã xác nhận; đổi ngày, đổi phòng, đổi số khách vẫn giữ xác nhận.
- Chat chỉ báo thành công khi lịch đã giữ được phòng. Đặt thẳng cần chọn phòng và số điện thoại; thuê nguyên căn thì mời liên hệ chủ.
- Bỏ trang "Yêu cầu của khách" và công cụ `gui_yeu_cau_cho_here`: điều trợ lý chưa biết thì mời khách gọi/nhắn Here. Dữ liệu yêu cầu cũ vẫn nằm trong file CRM, không hiện nữa.
- Đơn "Chờ xác nhận" có từ trước giữ nguyên, chủ nhà bấm xác nhận.
- Sửa trang admin: lưu lần 2 trở đi không ăn thay đổi (màu, lời chào, phòng, chính sách…) nếu chưa tải lại trang. Chọn màu là khung xem trước đổi ngay.

## 0.5.1
Gọn chữ trong khung chat:
- So sánh phòng: mỗi phòng một đoạn ngắn, sức chứa giống nhau chỉ nói một lần.
- Giá theo ngày: gộp các phòng cùng giá, viết gọn (600k, 1tr).
- Bắt đầu đặt phòng: không còn nói "ghi nhận yêu cầu" trước khi khách đồng ý để lại liên hệ; câu hỏi đồng ý ngắn hơn.
- Dòng báo AI, khung đồng ý và chân trang ngắn hơn, xưng "anh/chị". Thẻ phòng ghi "N phòng".
- Số hotline trong tin nhắn bấm gọi được, không gãy giữa số, không lặp thêm nút "Gọi" cùng số.

## 0.5.0
Đồng bộ với Thomas Platform 1.12 (model trả lời khách là pipeline do Thomas quản lý):
- Mỗi lời gọi Platform ghi mục đích: "AI hiểu câu" gửi `x-thomas-purpose: nlu`, "AI viết câu trả lời" gửi `reply`. Gán pipeline (vd `thomas-homestay-v2`) cho API key ở Platform giờ chỉ áp cho câu trả lời khách; bước hiểu câu vẫn chạy model nền.
- Trang Chế độ AI: thẻ mới "Model Thomas" đọc từ Platform (`GET /v1/model`): câu trả lời cho khách đang chạy qua model nào, phiên bản, ai quản lý, các bước của pipeline (nhánh song song hiện "hoặc"). Thomas đã gán cho key thì khóa lựa chọn; chưa gán thì chọn từ danh sách model đã xuất bản thay cho ô gõ tên.
- Trang Luồng xử lý: nhóm "AI viết" hiện model và các bước pipeline đang chạy.
- Platform chưa nối hoặc bản cũ: admin vẫn chạy, hiện "chưa nối" và giữ ô gõ tên model như trước.

## 0.4.8
- Sửa không lưu được ở các trang Trợ lý AI mở trong CRM (Chế độ AI, Kịch bản, Luồng xử lý…): khi nhúng, thanh chứa nút "Lưu" và nút chọn khoảng thời gian bị ẩn chung với tiêu đề. Giờ chỉ ẩn tiêu đề, giữ các nút.

## 0.4.7
- Trang mới "Luồng xử lý" (admin → Trợ lý AI): các luật trả lời của chat xếp theo thứ tự chạy (8 nhóm: bảo vệ, chuyển chủ nhà, đặt phòng/CRM, đơn đã đặt, lọc nhanh, dữ liệu, AI hiểu câu, AI viết). Mỗi luật có mô tả khi nào chạy, trả lời gì, số lượt, % và thời gian (trung bình, 95%) theo 24 giờ / 7 / 30 ngày, câu khách gần đây luật đó đã trả lời, liên kết sang Kịch bản cho phần sửa được. Ô "Thử một câu" chạy đúng luồng thật trên cuộc chat tạm (không tính lượt, không tạo đơn, xóa ngay) và tô luật đã trả lời.
- Sửa hiểu ngày từ hội thoại thật: "ngày 5 anh trả" sau khi đã có ngày nhận là ngày trả (tra phòng luôn); chỉ kể số người khi đã có ngày nhận thì hỏi ngày trả, không hỏi lại "đi ngày nào"; ngày trả làm thành quá 30 đêm ("ngày 5/12") thì nói rõ hai ngày đang hiểu, không lẳng lặng đổi ngày nhận.
- Hết kẹt "Ngày trả phòng phải sau ngày nhận phòng": nói rõ ngày nhận đang giữ; khách nhắn "nhận phòng ngày …" thì sửa ngày nhận kể cả khi đang chờ ngày trả.
- Luật mới `draft_recap`: đang đặt hoặc vừa tra phòng mà khách hỏi "anh nhận phòng ngày nào?" thì đọc lại ngày nhận/trả/số khách đang giữ (trước đây bị hiểu là hỏi giờ nhận phòng).

## 0.4.6
- Sửa ý định AI đoán bằng chữ thật trong câu khách: model nhỏ hay nhầm "giá"↔"giờ", "WC"↔"giường". Câu có chữ rõ mà AI bỏ sót (giá, WC, giường, view, cọc) thì thêm vào; AI đoán WC/giường/giờ nhận trả mà câu không có chữ liên quan thì bỏ.

## 0.4.5
Từ test lại CONV-05 trên server 0.4.4:
- Khách tăng số người vượt sức chứa phòng đã chọn: giữ số khách cũ (không hỏi lại "đi mấy khách"), nói rõ phòng nào đủ chỗ, hoặc cần đặt mấy phòng / thuê nguyên căn, kèm hotline; không mở đầu "đã cập nhật" vì chưa đổi gì.

## 0.4.4
Từ test CONV-05 (khách đổi giữa chừng) trên server:
- "thêm 1 người nữa thành 3 người" là 3 khách (trước đây ra 1 khách); "thêm 1 người" cộng vào số đang có, "bớt 1 người" trừ; vượt sức chứa phòng thì báo.
- Ở bước xin đồng ý, câu có nội dung sửa (phòng, ngày, số khách, số đêm) là sửa yêu cầu, không còn bị hiểu là từ chối mơ hồ vì chữ "thôi" ("thôi lấy lại Bãi Dứa, 2 người như cũ, 1 đêm thôi").
- "1 đêm thôi", "tới 17" khi đã có ngày trả: đổi ngày trả theo ngày nhận.
- Đổi ngày/phòng/số khách: mở đầu "Dạ em đã cập nhật ạ." và tra lại lịch.
- `AI_UPSTREAM` (vd "Anthropic (Claude), máy chủ tại Mỹ"): Platform chuyển tiếp ra AI nước ngoài thì trang Chính sách bảo mật ghi rõ nội dung chat được gửi ra nước ngoài.

## 0.4.3
Test lại CONV-04 với cách nói khác:
- "cuối tuần / lễ cái nào rẻ hơn": so theo đúng loại giá khách hỏi (trước đây luôn so giá ngày thường).
- "để a tính lại rồi nhắn e sau", "cho a cân nhắc đã", "nhắn em sau" là hoãn; "tính lại giá giúp a" vẫn là nhờ tính giá.

## 0.4.2
Từ test CONV-04 (khách phân vân, so sánh) trên server (0.4.1), cả 3 lượt đầu sai, lượt 3 AI bịa giá:
- So sánh phòng ("phân vân giữa Bãi Dứa với Bãi Sau, khác nhau sao"): bảng từng mục từ trường dữ liệu (giá ngày thường/cuối tuần/lễ, sức chứa, nhà vệ sinh, hướng nhìn, tiện nghi), mục chưa xác nhận ghi rõ, nói phòng nào rẻ hơn. Nhớ cặp phòng đang so: "phòng nào rẻ hơn, cuối tuần thì sao" trả giá của đúng hai phòng đó.
- Khách nhắc chỗ khác ("bên kia có 450k thôi", Agoda, Traveloka…): câu soạn sẵn "anh/chị cứ so sánh thoải mái", giá thấp nhất bên mình theo dữ liệu, không giảm giá, không nói về chỗ kia.
- Kiểm tra trước khi gửi: câu AI viết có số tiền không có trong dữ liệu homestay thì không gửi (trước đây AI chép "450k" của chỗ khác thành giá Here).
- Câu cả câu đã khớp một luật trọn ý (so sánh, chê giá, thuộc tính phòng, gia đình, đoàn đông) thì không tách ý nữa.

## 0.4.1
Từ test CONV-03c trên server (0.4.0):
- "nhóm 9 người thuê nguyên căn 16/1 tới 17/1 nha" chỉ tư vấn + tra lịch cả nhà, chưa mở luồng đặt; "chốt/đặt/lấy/giữ nguyên căn" mới mở luồng đặt (dùng lại ngày, số khách).
- Đang đặt nguyên căn: báo lịch theo cả nhà (cả 4 phòng trống / còn mấy phòng), không còn báo nhầm "chưa thấy phòng nào trống phù hợp 9 khách".

## 0.4.0
- Nói thay vì gõ: nút micro trong khung chat, nhận giọng nói tiếng Việt của trình duyệt (Chrome, Edge, Safari kể cả iPhone; Firefox không hỗ trợ thì nút ẩn). Chữ hiện dần vào ô nhập, khách xem lại rồi tự bấm gửi; bấm lần nữa để dừng. Widget nhúng cấp quyền micro cho khung chat (`allow="microphone"`). Chính sách bảo mật ghi rõ giọng nói do dịch vụ của trình duyệt chuyển thành chữ, không lưu bản ghi âm.
- Từ test CONV-03b trên server (0.3.11): "chốt nguyên căn luôn" mở luồng đặt nguyên căn (dùng lại ngày, số khách đã nói; sức chứa theo cả nhà, tối đa 10), yêu cầu gửi chủ nhà ghi "Thuê nguyên căn, cần báo giá và giữ chỗ". "a hỏi bạn a đã rồi báo e sau" là hoãn: dừng luồng đặt, giữ thông tin chuyến đi (trước đây đưa bảng giá).
- Câu trả lời từ FAQ/tiện nghi sau "Dạ" không còn viết hoa chữ đầu ("Dạ Có…").

## 0.3.11
Từ test CONV-03 (nhóm bạn thuê nguyên căn) trên server (0.3.10), cả 2 lượt đầu rơi xuống AI và trả "chưa có thông tin":
- Hiểu "bao nguyên cái nhà", "thuê cả căn", "lấy trọn nhà" là thuê nguyên căn.
- Thuê nguyên căn kèm ngày ("cuối tuần sau"): trả mục nguyên căn + lịch trống của cả nhà (cả 4 phòng trống / còn mấy phòng), nhớ số khách và ngày.
- Câu nhiều ý chỉ thiếu 1 ý dạng "có X không" ngắn (vd "chỗ hát karaoke"): trả các ý có dữ liệu, nói rõ ý còn thiếu và đưa hotline, không đẩy cả câu sang AI. Ý thiếu là câu hỏi mở / điều kiện / dịch vụ thì vẫn để AI (giữ QA-13).
- Bỏ lời chào ("ê e", "hi e") khi tách ý; sau "Dạ" không viết hoa chữ đầu.

## 0.3.10
Từ test CONV-02b trên server (0.3.9):
- "thứ 7 tuần sau tới chủ nhật" hiểu đúng là thứ 7, chủ nhật của tuần sau (trước đây ra tuần này); thứ nói sau tính tiếp từ ngày nói trước.
- Tra lịch cho nhóm đông hơn sức chứa 1 phòng: gợi ý đặt mấy phòng và các phòng còn trống, không chỉ báo "chỉ nhận tối đa 2 khách".

## 0.3.9
Từ test trên server sau khi deploy 0.3.8:
- Khách chỉ kể số người ("nhà a 2 vợ chồng với 1 bé, tính đi Vũng Tàu"): code ghi nhận, báo cần mấy phòng nếu vượt sức chứa, hỏi ngày. Trước đây rơi xuống AI (30 giây, câu vô nghĩa).
- Hỏi lịch lần đầu hiểu thứ trong tuần ("thứ 7 này tới chủ nhật còn phòng không") và tra luôn; đã biết số khách thì không hỏi lại.

## 0.3.8
Theo dõi thông tin khách bot đang nhớ:
- Trang Hội thoại (CRM): khung "Thông tin khách bot đang nhớ" trên mỗi cuộc chat (số khách, ngày, phòng, tên, SĐT/email, đã đồng ý liên hệ chưa, bot đang hỏi bước nào); danh sách cuộc chat có dòng tóm tắt.
- Monitor (Platform): mỗi lượt gửi kèm tóm tắt thông tin khách; tên, SĐT chỉ ghi "có tên / có SĐT", không gửi giá trị.
- Trước mỗi lần gọi AI, code lấy thông tin khách của cuộc chat và đưa vào ngữ cảnh kèm "dùng lại, không hỏi lại"; không đưa số điện thoại cho AI.

## 0.3.7
- Thẻ phòng trong widget có ảnh phòng như landing (Bãi Trước, Bãi Sau, Bãi Dứa, Bãi Dâu): lấy từ CRM nhúng khi đồng bộ phòng, ảnh phục vụ ngay trên domain chat (/img/...). Phòng CRM ghi ảnh minh họa thì thẻ có nhãn "Ảnh minh họa". Ảnh chủ nhà nhập riêng (photos) vẫn được ưu tiên.

## 0.3.7
Từ test CONV-02 (gia đình có bé) và bug anh gửi từ admin:
- Bỏ câu "(chưa phải giá cuối cùng, chủ homestay sẽ xác nhận khi đặt)" ở bảng giá.
- Gia đình có bé: đếm cả bé ("2 vợ chồng với 1 bé" = 3 khách, "2 lớn 2 trẻ em" = 4); hỏi ở chung/phụ thu trả sức chứa + chính sách trẻ em từ dữ liệu, mục chưa có nói rõ. "bể bơi" không bị hiểu là "bé".
- Đoàn đông hơn sức chứa 1 phòng ("6 người đủ phòng k"): nói cần ít nhất mấy phòng, liệt kê phòng, nhắc thuê nguyên căn nếu có (trước đây ra danh sách rỗng).
- Ngày tương đối khi đang hỏi lịch: "mai thứ 2 tuần sau a trả", "thứ 7 này tới chủ nhật".
- Gõ bậy ("dábdklajsbnd"): hỏi lại, không đoán thành hỏi giá.
- Câu AI viết mà xưng "tôi/bạn" bị chặn, thay bằng câu chuyển chủ nhà (model nhỏ chép prompt, xưng sai vai).
- Hỏi diện tích/phòng rộng nhất: nói chưa có dữ liệu. Câu dài nhiều ý (rộng nhất + bồn tắm + tủ lạnh) tách ý trả đủ, câu "hỏi chủ homestay qua hotline" chỉ một lần; tên phòng ở ý trước áp cho ý sau.
- Hỏi ngày đi chỉ hỏi một lần, không lặp ở mỗi câu trả lời.

## 0.3.6
Thông tin chuyến đi luôn giữ, thông tin liên hệ chỉ giữ khi khách muốn:
- Ngày nhận, ngày trả, phòng, số khách khách đã nói được giữ cả khi dừng hay hủy luồng đặt; khách quay lại "đặt phòng đi" thì không hỏi lại.
- Tên, SĐT chỉ lưu khi khách tự đưa. Khách trả lời "không" ở bước xin để lại liên hệ thì quên luôn tên và SĐT (đúng như câu "em sẽ không lưu thông tin liên hệ").
- Khách bảo "xóa số của a đi", "đừng lưu số": bỏ tên, SĐT, không dùng lại; nói rõ yêu cầu đã gửi chủ nhà vẫn giữ số để liên hệ.
- Câu xác nhận khi khách để lại số nói rõ sẽ hỏi trước khi dùng.

## 0.3.5
Nhớ thông tin khách trong cuộc chat, không hỏi lần hai:
- Tên, SĐT/email, số khách khách đã cho được giữ suốt cuộc chat (draft.known), kể cả sau khi đặt xong một đơn, dừng hay hủy luồng đặt.
- SĐT khách tự nhắn ở bất kỳ lượt nào được nhớ; lúc đặt, lời xin đồng ý nói rõ "em dùng lại số … anh/chị đã cho" và sau khi đồng ý không hỏi lại. Vẫn luôn hỏi đồng ý trước khi dùng thông tin để đặt.
- Đặt đơn thứ hai cùng cuộc chat: chỉ cần "đồng ý", không khai lại tên, SĐT, số khách.
- Tra đơn, hủy đơn: dùng luôn SĐT đã biết.
- Sửa: đã có SĐT thì chữ "đồng ý" không còn bị lấy nhầm làm tên khách.

## 0.3.4
Sửa từ test hội thoại CONV-01e trên server (0.3.3):
- Ngày trả suy từ ngày nhận: "15/1, ở 2 đêm" → 17/1; sau khi đã nói ngày nhận, "tới 17", "2 đêm" là ngày trả (trước đây rơi xuống AI, trả lời vô nghĩa).
- "chốt Bãi Dứa luôn", "lấy Bãi Dứa" mở luồng đặt; câu vừa chốt vừa hỏi ("…mà cọc bao nhiêu") trả lời luôn ý hỏi.
- Khách đã chọn phòng rồi hỏi WC, ban công, tiện nghi mà không nói tên: trả lời đúng phòng đó, không liệt kê cả 4 phòng.
- Hiểu "chỗ ngồi làm việc" (bàn làm việc), "còn chỗ" (còn phòng), "2 đứa" (2 khách). Hỏi còn chỗ mà chưa có ngày thì hỏi ngày.

## 0.3.3
Sửa theo báo cáo retest 01/01/2027 (4 lỗi điều phối hội thoại):
- Hỏi lịch không mở luồng đặt: "a muốn ở Bãi Dứa tối 8/1, còn phòng ko?" chỉ hỏi thêm ngày trả rồi báo lịch trống, giữ phòng khách đã hỏi; "10/1" sau "8/1/2027" hiểu cùng năm.
- Nhớ số khách khách đã nói từ đầu ("anh đi 2 người…"), không hỏi lại khi tra lịch hay khi đặt.
- "chưa đồng ý nha, chỉ xem giá thôi", "chỉ tham khảo thôi": dừng xin tên/SĐT, quay về tư vấn, vẫn giữ ngày, phòng, số khách để đặt tiếp. Ngoài luồng đặt, "không đặt nữa" trả lời bằng câu có sẵn, không nhờ AI.
- Đang chờ đồng ý mà khách hỏi chen (giá, WC, cọc, so sánh): trả lời rồi nhắc nhẹ "nhắn em đồng ý khi muốn gửi", không đòi lại tên và số điện thoại.
- Hỏi có phòng mà chưa có ngày: hỏi ngày nhận/trả để kiểm tra lịch.

## 0.3.2
- Sửa từ test hội thoại CONV-01d trên server: AI hiểu ra ý "đặt phòng" thì mở luồng đặt (trước đây chỉ lặp lại giá, khách kẹt). Sau khi đã báo phòng trống, "thì Bãi Dứa đó e", "đặt luôn cho a đi e", "lấy phòng này" là chọn phòng và mở luồng đặt; câu hỏi ("Bãi Sau thì sao") thì không.
- "xem phim / chiếu phim / movie" hiểu là máy chiếu.

## 0.3.1
- Cách B (bật bằng `NLU_MODE=on`, mặc định tắt): câu luật không bắt được thì AI chỉ HIỂU ý, trả một dòng JSON (ý định, phòng, số khách, tiện nghi, câu giả định). Code đổi thành câu hỏi chuẩn và trả lời từng ý bằng luật dữ liệu: AI không tự viết số liệu nên không bịa. JSON hỏng hoặc AI lỗi thì chạy như cũ.
- Đang đặt phòng mà khách hỏi chen ("nếu đổi qua Bãi Sau thì tổng bn? wc riêng k?", "cọc nhiêu?"): trả lời đủ các ý (giá tính theo đúng ngày đã chọn), câu hỏi thử "nếu…/so sánh" không đổi phòng đang đặt.
- Bước hiểu gọi Platform bằng model thường (`NLU_MODEL`, trống = `LLM_MODEL`), không qua domain `thomas-*`, nên prompt ngắn, trả lời khoảng 20–40 chữ.

## 0.3.0
- Dữ liệu phòng dạng TRƯỜNG: nhà vệ sinh, hướng nhìn, giường, danh sách "chưa xác nhận", ghi chú cho bot. Đồng bộ từ CRM nhúng (trước đây chỉ lấy giá, sức chứa, tiện nghi, đoạn tóm tắt nên mất WC/view/giường).
- Câu hỏi thuộc tính phòng ("Bãi Dứa wc riêng hả", "phòng nào có máy chiếu", "phòng nào wc riêng", "does bai dua have a private bathroom") trả lời bằng cách đọc/lọc trên các trường đó, không dò chữ trong mô tả và không nhờ AI. Mục chủ nhà chưa xác nhận thì nói rõ "chưa được xác nhận" kèm hotline, không ngầm hiểu là không có. Sửa lỗi AI bịa "Bãi Dứa WC riêng" và lỗi tìm tiện nghi dính chữ đệm ("máy chiếu vậy e").
- Ngữ cảnh gửi AI ghi rõ nhà vệ sinh, hướng nhìn và mục CHƯA XÁC NHẬN của từng phòng.
- Thêm `scripts/qa-journeys.ts`: kịch bản dài nhiều lượt trong một cuộc chat.

## 0.2.9
- Bộ lọc lạc đề đổi cách làm: chỉ chặn chủ đề chắc chắn ngoài homestay (thời tiết, toán, code, chính trị, giá vàng, bóng đá, quán ăn…). Câu luật chưa hiểu mà không thuộc danh sách đó thì để AI trả lời, không còn từ chối nhầm "nấu mì được không", "dẫn mèo theo được không", "cho tôi nói chuyện với quản lý".
- Muốn gặp người ("nói chuyện với quản lý", "nối máy cho chủ", "talk to someone") và đang bực ("bực lắm rồi", "chán quá rồi") thì chuyển chủ nhà.
- Phàn nàn lúc đang ở ("wifi không vào được", "máy lạnh không mát", "nhiều muỗi", "mất điện", "bị tắc") thì xin lỗi và chuyển chủ nhà, không ra danh sách tiện nghi.
- "Để mai tính", "tuần sau tính tiếp", "để hỏi vợ/bạn đã" là hoãn: dừng luồng đặt, không còn bị hiểu là ngày nhận phòng.
- Hiểu ý đặt: "chốt phòng…", "lấy phòng…", "cần 1 phòng…"; dừng bằng tiếng Anh: "stop", "forget it"; hỏi phòng trống bằng tiếng Anh: "is there any room available".
- Bộ test biến thể có thêm đề kiểm tra số 2 (`--holdout2`, 49 câu) vì đề 1 đã dùng để sửa luật.

## 0.2.8
- Tách system prompt: chủ nhà nhập "Giọng điệu & xưng hô của AI" ở admin (tab Kịch bản; trống = xưng "em", gọi "anh/chị", tối đa 3 câu). Lõi quy tắc (là AI, không bịa, không xác nhận phòng/tiền...) do Thomas giữ: gọi Platform bằng thomas-homestay thì Platform ghép, gọi thẳng model khác thì chat tự ghép. Luật được gộp gọn: prompt ngắn hơn khoảng 17%.

## 0.2.7
- Mọi request gửi Thomas Platform (ý định, vector, model) gắn mã hội thoại và mã lượt; xong mỗi lượt gửi tóm tắt (câu khách, câu trả lời, tầng, thời gian) qua `POST /v1/turns` để xem ở tab "Khách hàng" của Platform. Không chờ, lỗi thì bỏ qua. Tắt bằng PLATFORM_TURN_LOG=off.

## 0.2.6
- Trần câu trả lời của AI mặc định 160 token (trước 400): đủ 2–3 câu, viết nhanh hơn vài giây trên CPU. Câu bị cắt vì chạm trần thì lùi về câu trọn gần nhất, khách không thấy câu cụt. Chỉnh bằng MAX_OUTPUT_TOKENS hoặc chế độ trả lời trong admin.

## 0.2.5
- "Chủ home là ai / chủ nhà tên gì / ai quản lý": trả bằng dữ liệu (chủ homestay trực tiếp quản lý, kèm số liên hệ), không để AI bịa; đang đặt phòng thì trả lời rồi hỏi tiếp bước đặt. Câu trả lời này đi trước cache nên câu AI bịa đã cache ("là người dùng của homestay") không còn hiện.

## 0.2.4
- Phòng trống theo lịch CRM hiện thành thẻ phòng (trượt ngang, nút Xem chi tiết / Đặt ngay), giá trên thẻ là tổng theo đúng số đêm; phòng kín hoặc không đủ chỗ vẫn báo bằng chữ. Áp dụng cả khi khách hỏi thẳng "còn phòng…" lẫn lúc đang đặt phòng.
- Sửa theo báo cáo UAT HERE-01…10: "hỏi phòng trống" chỉ xin ngày/số khách để tra, không mở luồng đặt; không hỏi lại thông tin đã có và nói đúng phòng khách hỏi; "trước khi đồng ý, …?" không bị tính là đồng ý (báo tổng tiền rồi hỏi lại); xem chi tiết phòng đủ tiện nghi; câu gộp nhiều ý trả đủ; gợi ý phòng theo tiện nghi (máy chiếu, bàn làm việc) kèm WC và giá; "chưa đặt, chỉ hỏi" không mở luồng đặt; đoàn vượt sức chứa nguyên căn thì báo tối đa và chuyển chủ nhà; số điện thoại giả bị từ chối.
- Bỏ "(bản DEMO)", "[SỐ MẪU, chưa xác nhận]" khỏi mọi câu khách thấy, kể cả dữ liệu cũ đã nạp trong CSDL (lọc khi đọc).

## 0.2.3
- Câu đệm: AI trả lời quá N giây mà chưa có chữ nào thì khung chat hiện một câu chờ theo ý định của khách (tìm đơn: "Dạ em vẫn đang tìm đơn…"), chấm "đang trả lời" vẫn chạy bên dưới. Câu đệm không lưu vào lịch sử, mỗi lượt tối đa một lần. Thời gian chờ: `fillerAfterMs` trong payload `/api/chat` (0 = tắt; widget: `data-filler-after="3"` hoặc `chat.html?filler=3`) > cấu hình theo key ở Platform > mặc định 5 giây. Stream gửi sự kiện `{filler}`.
- Gọi Platform bằng tên model theo domain `thomas-homestay` (biến THOMAS_MODEL, để trống thì gửi LLM_MODEL như cũ), cả lúc trả lời lẫn lúc phân loại ý định.

## 0.2.2
- Gọi Platform `POST /v1/intent` cho mỗi tin của khách, chạy song song (INTENT_MODE=shadow, mặc định): không chờ, không đổi câu trả lời, chỉ ghi ý định vào tin trả lời. Platform lỗi hoặc chậm (trần 1,5 giây) thì bỏ qua. INTENT_MODE=off để tắt.
- Admin > Hội thoại: mỗi câu trả lời hiện ý định Platform chấm; bảng "Ý định từ Platform so với bộ định tuyến" để thấy chỗ bộ định tuyến sót hoặc nhầm trước khi bật thật.

## 0.2.1
- Chat đọc lịch, đơn và phòng thẳng từ CRM nhúng (công cụ nội bộ, không cần điền địa chỉ CRM trong admin): chủ khoá phòng hoặc tạo đơn tay ở CRM thì chat báo phòng kín; trước đây chat chỉ tính theo đơn nhận qua chat và nói "chưa nối lịch thật".
- Tra đơn và hủy đơn qua chat cũng đi qua CRM nhúng.
- Chủ sửa phòng ở CRM (giá, sức chứa, tiện nghi, mô tả) thì chat đổi theo ngay, kể cả kiểm tra số khách khi đặt. Chưa có tạo hoặc xóa phòng: CRM vẫn cố định 4 phòng.
- Admin "Kiểm tra kết nối CRM" kiểm tra CRM nhúng khi có.
- Admin > Hội thoại: thanh "Hệ thống đang chậm ở đâu?" (trung bình 7 ngày, tách câu gọi AI và câu code tự trả lời) và thanh nhỏ dưới từng câu trả lời, chia theo chặng: code, CRM, tìm đoạn liên quan (embedding), model AI. Chỉ có số liệu từ các câu trả lời sau bản này.
- Sửa từ bộ test QA Here VT (`npm run qa`, 21 case): khách đổi ý giữa luồng đặt thì dừng, không đòi tên/SĐT; câu phủ định kép hoặc vừa từ chối vừa hỏi thì hỏi lại thay vì tự huỷ; hỏi giá, bếp, đậu xe giữa lúc đặt thì trả lời rồi hỏi tiếp; hiểu "nhiêu tiền", "bn", "bữa mốt"; giá thuê nguyên căn lấy từ FAQ; giá cuối tuần/lễ; view biển không khẳng định quá; mặc cả chuyển chủ nhà; câu gộp nhiều ý được tách và trả lời từng ý bằng dữ liệu.
- Stream: khách thấy chữ hiện dần khi AI đang viết (POST /api/chat?stream=1, SSE; chat.js tự dùng, lỗi thì quay về gửi thường). Câu cuối cùng thay bản đang hiện nếu bộ lọc chặn hoặc ghép thêm bước đặt phòng.
- Cache câu trả lời của AI (6 giờ, 300 câu): cùng câu hỏi, chưa có lịch sử, dữ liệu homestay/kịch bản không đổi thì trả ngay không gọi model. Admin hiện tầng "cache".
- Code tra dữ kiện trước (giá, sức chứa...), model chỉ diễn đạt lại tối đa 2 câu: ít token phải sinh, ít bịa số.
- Chat hiểu "cuối tuần này", "ngày mai", "ngày mốt" khi đặt phòng; trả lời "cuối tuần này là ngày nào" bằng ngày thật; sửa lỗi gõ telex dư phím dấu.

## Chưa phát hành
- Admin: nhóm "Trợ lý AI" nằm ngay trong giao diện CRM Here (Hội thoại, Kịch bản, Chế độ AI, Knowledge base, Giao diện chat, Câu hỏi thường gặp, Nhúng & tích hợp), không còn nhảy sang trang khác. /chat-admin.html chỉ nhúng được trong cùng domain.
- Admin gộp CRM Here VT: /admin.html là lịch phòng, đơn, khách, yêu cầu, phòng & giá, báo cáo, nhật ký (giao diện CRM); Hội thoại và cài đặt AI chuyển sang /chat-admin.html. Một domain, một mật khẩu.
- Yêu cầu đặt phòng từ chat tự vào CRM (đơn "Chờ xác nhận" trên lịch; nếu phòng đã kín, thiếu phòng hoặc không tạo được thì thành "Yêu cầu của khách"). Liên hệ là email thì chỉ nằm ở danh sách chat.
- /mcp/<MCP_TOKEN> của CRM cũng chạy trên domain chat. Dữ liệu CRM nằm ở crm-db.json cạnh file SQLite.

## 0.2.0 (2026-12-31)
- Chat nhanh hơn trên model chạy CPU: chỉ đưa cho AI vài đoạn dữ liệu liên quan tới câu hỏi (tìm từ khóa ngay tại máy khi chưa có gói knowledge base hoặc platform chậm/lỗi). Prompt giảm từ khoảng 1.240 xuống khoảng 600–750 token.
- Tìm kết hợp: vector (hiểu ý) + từ khóa tại máy (khớp đúng tên phòng, con số), trộn bằng reciprocal rank fusion; vector lỗi thì vẫn còn từ khóa.
- System prompt xếp "phần cố định trước, phần đổi theo câu hỏi sau" để Ollama dùng lại phần đã đọc (lần "ấm" nhanh gấp hàng chục lần).
- Admin: tab Knowledge base xem được dữ liệu sẽ nạp, các đoạn đã nạp, cảnh báo cần nạp lại.
- Admin: sửa tab Hội thoại không cuộn được tin nhắn.
- Báo lỗi rõ khi khách nhập số điện thoại thiếu số (thay vì "sự cố kỹ thuật").
- Hiện số phiên bản ở admin (chân thanh bên) và trong /api/health.

## 0.1.0
- Bản đầu: chat, widget, đặt phòng, admin, lịch sử chat và phân tích kết quả.
