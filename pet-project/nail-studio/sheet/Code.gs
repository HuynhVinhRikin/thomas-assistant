// Dán vào Google Sheet: Tiện ích mở rộng → Apps Script. Đổi SECRET, chạy hàm setup một lần,
// rồi Triển khai → Ứng dụng web (Thực thi: Tôi, Quyền truy cập: Bất kỳ ai).
const SECRET = 'DOI-CHUOI-NAY';
const SHEET = 'LichHen';
const KEYS = ['id', 'createdAt', 'date', 'time', 'end', 'services', 'minutes', 'price', 'name', 'phone', 'status', 'source', 'note', 'staff'];
const TITLES = ['Mã lịch', 'Tạo lúc', 'Ngày', 'Giờ', 'Kết thúc', 'Dịch vụ', 'Số phút', 'Tạm tính (đ)', 'Tên khách', 'SĐT', 'Trạng thái', 'Nguồn', 'Ghi chú', 'Thợ'];

function setup() {
  const book = SpreadsheetApp.getActive();
  const first = book.getSheets()[0];
  // file mới chỉ có dòng tiêu đề thì dùng luôn tab đầu
  const sh = book.getSheetByName(SHEET) || (first.getLastRow() <= 1 ? first.setName(SHEET) : book.insertSheet(SHEET));
  // để dạng chữ: SĐT không mất số 0, ngày giờ không bị đổi kiểu
  sh.getRange(1, 1, sh.getMaxRows(), KEYS.length).setNumberFormat('@');
  sh.getRange(1, 1, 1, KEYS.length).setValues([TITLES]).setFontWeight('bold').setBackground('#f6e1e4');
  sh.setFrozenRows(1);
  const rule = SpreadsheetApp.newDataValidation().requireValueInList(['Đã đặt', 'Đã đến', 'Vắng', 'Đã hủy'], true).setAllowInvalid(false).build();
  sh.getRange(2, KEYS.indexOf('status') + 1, sh.getMaxRows() - 1, 1).setDataValidation(rule);
}

function doPost(e) {
  const out = (o) => ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
  const lock = LockService.getScriptLock();
  try {
    const body = JSON.parse(e.postData.contents);
    if (body.secret !== SECRET || SECRET === 'DOI-CHUOI-NAY') return out({ ok: false, error: 'sai secret' });
    lock.waitLock(10000);
    const sh = SpreadsheetApp.getActive().getSheetByName(SHEET);
    const data = sh.getDataRange().getDisplayValues().slice(1);
    if (body.action === 'list') {
      return out({ ok: true, rows: data.filter((r) => r[2]).map((r) => Object.fromEntries(KEYS.map((k, i) => [k, r[i]]))) });
    }
    if (body.action === 'upsert') {
      // chặn công thức do khách gõ vào tên
      const row = KEYS.map((k) => String(body.row[k] == null ? '' : body.row[k]).replace(/^([=+\-@])/, "'$1"));
      const i = data.findIndex((r) => r[0] === body.row.id);
      const n = i >= 0 ? i + 2 : sh.getLastRow() + 1;
      sh.getRange(n, 1, 1, KEYS.length).setNumberFormat('@').setValues([row]);
      return out({ ok: true });
    }
    return out({ ok: false, error: 'action lạ' });
  } catch (err) {
    return out({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}
