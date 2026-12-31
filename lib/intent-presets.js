// Bộ ý định mẫu theo ngành. Admin chọn một bộ cho API key rồi sửa câu mẫu ở /platform → tab "Ý định".
// filler: câu đệm khi AI trả lời lâu. Chỉ nói đang xử lý, KHÔNG hứa hẹn gì (giảm giá, giữ phòng...).
// Câu mẫu viết như khách thật nhắn: có dấu, không dấu, viết tắt đều được (vector hóa hiểu cả).
export const PRESETS = {
  homestay: {
    label: 'Homestay / khách sạn nhỏ',
    thresholds: { high: 0.72, mid: 0.6 },
    defaultFiller: 'Dạ anh/chị đợi em một chút nhé, em đang xem ạ.',
    intents: [
      { id: 'tra_don', label: 'Tra đơn đã đặt', filler: 'Dạ em vẫn đang tìm đơn, anh/chị đợi em xíu nhen.', examples: [
        'xem lại đơn đặt phòng của mình', 'kiểm tra giúp mình booking', 'mình đặt phòng hôm qua rồi, xem lại giúp',
        'coi giùm cái phòng hôm bữa đặt', 'đơn của em sao rồi', 'check lại booking giùm', 'tra cứu đơn đặt phòng',
        'mình đã đặt phòng bên này chưa', 'xem thông tin phòng đã đặt', 'mã đơn của mình là gì'] },
      { id: 'huy_don', label: 'Hủy đơn đã đặt', filler: 'Dạ em đang tìm đơn của anh/chị, đợi em chút ạ.', examples: [
        'mình muốn hủy phòng đã đặt', 'hủy đơn giúp mình', 'không đi được nữa, bỏ đơn giúp mình', 'cho mình hủy booking',
        'kẹt việc rồi, hủy phòng nhé', 'mình không ở nữa, hủy giúp', 'huy don dat phong'] },
      { id: 'doi_don', label: 'Đổi ngày, đổi phòng đơn đã đặt', filler: 'Dạ em đang xem lại đơn, anh/chị đợi em xíu nhé.', examples: [
        'mình muốn đổi ngày nhận phòng', 'dời lịch sang tuần sau được không', 'đổi qua phòng khác giúp mình',
        'lùi ngày đặt phòng lại', 'đổi đơn sang cuối tuần sau', 'mình muốn thêm người vào đơn đã đặt'] },
      { id: 'hoi_gia', label: 'Hỏi giá', filler: 'Dạ em đang xem bảng giá, anh/chị đợi em chút ạ.', examples: [
        'giá phòng bao nhiêu', 'một đêm bao nhiêu tiền', 'phòng nào rẻ nhất', 'giá cuối tuần thế nào',
        'bao nhiêu một đêm vậy shop', 'gia phong bn', 'ngày lễ giá có tăng không'] },
      { id: 'phong_trong', label: 'Hỏi phòng trống', filler: 'Dạ em đang kiểm tra lịch phòng, anh/chị chờ em xíu nhen.', examples: [
        'cuối tuần này còn phòng không', 'ngày 15 tháng 3 còn phòng trống không', 'tối nay còn phòng không',
        'tuần sau có phòng cho 2 người không', 'còn phòng nào trống không', 'con phong khong'] },
      { id: 'dat_phong', label: 'Muốn đặt phòng', filler: 'Dạ em đang xem phòng cho anh/chị, đợi em chút ạ.', examples: [
        'mình muốn đặt phòng', 'đặt giúp mình một phòng cho 2 người', 'book phòng Bãi Dứa', 'cho mình đặt phòng cuối tuần',
        'chốt phòng này nhé', 'dat phong'] },
      { id: 'hoi_ngay', label: 'Hỏi ngày tháng', filler: 'Dạ anh/chị đợi em xíu nhé.', examples: [
        'cuối tuần này là ngày nào', 'ngày mai là thứ mấy', 'hôm nay ngày bao nhiêu', 'thứ bảy tuần này ngày mấy'] },
      { id: 'tien_nghi', label: 'Hỏi tiện nghi, chính sách', filler: 'Dạ anh/chị đợi em xíu, em xem kỹ rồi tư vấn ngay ạ.', examples: [
        'phòng có bếp không', 'có chỗ đậu ô tô không', 'mấy giờ nhận phòng', 'có cho mang thú cưng không',
        'wifi mạnh không', 'có view biển không', 'đặt cọc bao nhiêu', 'trẻ em có tính tiền không'] },
      { id: 'gap_nguoi', label: 'Muốn gặp người thật', filler: 'Dạ anh/chị đợi em chút ạ.', examples: [
        'cho mình gặp nhân viên', 'nói chuyện với chủ nhà được không', 'mình muốn gặp người thật', 'gọi cho mình được không',
        'cho xin số điện thoại chủ', 'không muốn nói chuyện với bot'] },
      { id: 'khieu_nai', label: 'Khiếu nại', filler: 'Dạ em xin lỗi anh/chị, em đang xem ngay, đợi em chút ạ.', examples: [
        'phòng bẩn quá', 'mình không hài lòng', 'phòng có mùi ẩm khó chịu', 'dịch vụ tệ quá', 'nước nóng không chạy'] },
      { id: 'ngoai_chu_de', label: 'Ngoài chủ đề', filler: 'Dạ anh/chị đợi em xíu nhé.', examples: [
        'hôm nay thời tiết thế nào', 'giá vàng hôm nay', 'làm bài toán giúp mình', 'kể chuyện cười đi', 'bitcoin lên chưa'] },
    ],
  },
};

export const presetList = () => Object.entries(PRESETS).map(([id, p]) => ({ id, label: p.label, intents: p.intents.length }));
